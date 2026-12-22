import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { renderReflectPromptPreview } from "../../src/commands/improve/reflect";
import { loadConfig, saveConfig } from "../../src/core/config/config";
import { getDbPath } from "../../src/core/paths";
import { _resetWarnOnceForTests } from "../../src/core/warn";
import { akmIndex, recomputeUtilityScores } from "../../src/indexer/indexer";
import { resolveSourceEntries } from "../../src/indexer/search/search-source";
import { readEvents } from "../../src/storage/events";
import { closeDatabase, openIndexDatabase } from "../../src/storage/repositories/index-connection";
import { getUtilityScore, upsertUtilityScore } from "../../src/storage/repositories/index-utility-repository";
import { getStateDbPath, openStateDatabase } from "../../src/storage/state-db";
import { runCliCapture } from "../_helpers/cli";
import { withTestImproveLlm } from "../_helpers/improve-config";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage } from "../_helpers/sandbox";

// Migrated from spawnSync("bun", [CLI, ...]) to the shared in-process harness
// (tests/_helpers/cli.ts). beforeEach already sandboxes AKM_BUNDLE_DIR and the
// XDG dirs on process.env via the allowlisted sandbox helpers; the harness
// re-reads config from that env per call, so feedback events land in the same
// sandboxed stash/DB the test then asserts on. `feedback` is not
// process.cwd()-dependent.

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

async function runCli(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const { stdout, stderr, code } = await runCliCapture(args);
  return { status: code, stdout, stderr };
}

function parseJsonOutput(result: { stdout: string; stderr: string }): Record<string, unknown> {
  const payload = result.stdout.trim() || result.stderr.trim();
  return JSON.parse(payload) as Record<string, unknown>;
}

// Full composite isolation (incl. XDG_DATA_HOME): this file asserts EXACT
// usage_events row counts against getDbPath(), so it must own its index.db.
// The previous 3-helper chain left the data dir on the process-shared suite
// sandbox, where any shard-mate's feedback events leaked into the assertions
// (the leak surfaced whenever adding a test file reshuffled bun's shards).
let storage: IsolatedAkmStorage;
let stashDir = "";

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  stashDir = storage.stashDir;
});

afterEach(() => {
  storage.cleanup();
  stashDir = "";
});

async function buildIndex(): Promise<void> {
  saveConfig({
    semanticSearchMode: "off",
    bundles: { stash: { path: stashDir, writable: true } },
    defaultBundle: "stash",
    defaultWriteTarget: "stash",
  });
  await akmIndex({ stashDir, full: true });
}

describe("akm feedback", () => {
  test("accepts indexed memory and env refs without surfacing env values", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    writeFile(path.join(stashDir, "env", "prod.env"), "API_KEY=super-secret-value\nREGION=us-east-1\n");

    await buildIndex();

    const memoryResult = await runCli(["feedback", "memories/deployment-notes", "--positive", "--format=json"]);
    expect(memoryResult.status).toBe(0);
    expect(parseJsonOutput(memoryResult)).toMatchObject({
      ok: true,
      ref: "memories/deployment-notes",
      signal: "positive",
    });

    const envResult = await runCli(["feedback", "env/prod", "--positive", "--format=json"]);
    expect(envResult.status).toBe(0);
    expect(parseJsonOutput(envResult)).toMatchObject({
      ok: true,
      ref: "env/prod",
      signal: "positive",
    });
    expect(envResult.stdout).not.toContain("super-secret-value");

    const db = openStateDatabase(); // usage_events lives in state.db (WI-8.3)
    try {
      const events = db
        .prepare(
          "SELECT entry_ref, entry_id, signal FROM usage_events WHERE event_type = 'feedback' ORDER BY entry_ref ASC",
        )
        .all() as Array<{ entry_ref: string; entry_id: number | null; signal: string }>;
      expect(events).toHaveLength(2);
      // F4c: usage_events.entry_ref is now the resolved entry's fully-qualified
      // item_ref (`<bundle>//<conceptId>`), not the legacy `origin//type:name`.
      expect(events[0]?.entry_ref).toBe("stash//env/prod");
      expect(events[0]?.entry_id).toEqual(expect.any(Number));
      expect(events[0]?.signal).toBe("positive");
      expect(events[1]?.entry_ref).toBe("stash//memories/deployment-notes");
      expect(events[1]?.entry_id).toEqual(expect.any(Number));
      expect(events[1]?.signal).toBe("positive");
    } finally {
      db.close();
    }
  });

  test("--applied-to credits a canonical lessons/<name> ref into lessonStrength[]", async () => {
    writeFile(
      path.join(stashDir, "memories", "deploy-note.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    writeFile(
      path.join(stashDir, "lessons", "deploy-lesson.md"),
      "---\ndescription: a deploy lesson\nwhen_to_use: when deploying\n---\nCheck the VPN first.\n",
    );
    await buildIndex();

    // Feedback on the memory, crediting the lesson via its canonical conceptId.
    const result = await runCli([
      "feedback",
      "memories/deploy-note",
      "--positive",
      "--applied-to",
      "lessons/deploy-lesson",
      "--format=json",
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");

    // appendLessonStrength must have LOCATED the lesson in the index (the D-R3
    // lookup uses the new grammar) and appended the feedback ref.
    const { parseFrontmatter } = await import("../../src/core/asset/frontmatter");
    const raw = fs.readFileSync(path.join(stashDir, "lessons", "deploy-lesson.md"), "utf8");
    const strength = parseFrontmatter(raw).data.lessonStrength;
    expect(Array.isArray(strength) ? strength : []).toContain("stash//memories/deploy-note");
  });

  test("a ref in the old type-folder spelling is recorded under the new ref, with one warning (#1439)", async () => {
    _resetWarnOnceForTests();
    writeFile(path.join(stashDir, "WORK", "plan.md"), "---\ndescription: plan\n---\nThe plan.\n");
    await buildIndex();

    const result = await runCli(["feedback", "knowledge/WORK/plan", "--positive", "--format=json"]);
    expect(result.status).toBe(0);
    expect(result.stderr.match(/"knowledge\/WORK\/plan" is outdated.*"WORK\/plan"/g)).toHaveLength(1);
    const db = openStateDatabase();
    try {
      const rows = db.prepare("SELECT entry_ref FROM usage_events WHERE event_type = 'feedback'").all() as Array<{
        entry_ref: string;
      }>;
      expect(rows.map((row) => row.entry_ref)).toEqual(["stash//WORK/plan"]);
    } finally {
      db.close();
    }
  });

  test("--applied-to resolves the old type-folder spelling too (#1439)", async () => {
    writeFile(
      path.join(stashDir, "memories", "deploy-note.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    writeFile(path.join(stashDir, "WORK", "plan.md"), "---\ndescription: plan\n---\nThe plan.\n");
    await buildIndex();

    const result = await runCli([
      "feedback",
      "memories/deploy-note",
      "--positive",
      "--applied-to",
      "knowledge/WORK/plan",
      "--format=json",
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('--applied-to WORK/plan was ignored: it resolves to a "knowledge" asset');
  });

  test("--applied-to looks a bundle-root ref up by its path ref, like any other (#1432)", async () => {
    writeFile(
      path.join(stashDir, "memories", "deploy-note.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    writeFile(path.join(stashDir, "deploy-notes.md"), "---\ndescription: deploy notes\n---\nCheck the VPN first.\n");
    await buildIndex();

    const result = await runCli([
      "feedback",
      "memories/deploy-note",
      "--positive",
      "--applied-to",
      "deploy-notes",
      "--format=json",
    ]);
    expect(result.status).toBe(0);
    // Found in the index and typed by its entry; it used to fail to parse as a ref.
    expect(result.stderr).toContain('--applied-to deploy-notes was ignored: it resolves to a "knowledge" asset');
  });

  test("--applied-to preserves a qualified lesson bundle and never falls back", async () => {
    const teamDir = path.join(storage.root, "team-stash");
    const primaryLesson = path.join(stashDir, "lessons", "shared.md");
    const teamLesson = path.join(teamDir, "lessons", "shared.md");
    writeFile(path.join(stashDir, "memories", "note.md"), "---\ndescription: note\n---\nPrimary note.\n");
    writeFile(primaryLesson, "---\ndescription: primary lesson\n---\nPrimary.\n");
    writeFile(teamLesson, "---\ndescription: team lesson\n---\nTeam.\n");
    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        stash: { path: stashDir, writable: true },
        team: { path: teamDir, writable: true },
      },
      defaultBundle: "stash",
      defaultWriteTarget: "stash",
    });
    await akmIndex({ stashDir, full: true });

    const qualified = await runCli([
      "feedback",
      "stash//memories/note",
      "--positive",
      "--applied-to",
      "team//lessons/shared",
      "--format=json",
    ]);
    expect(qualified.status).toBe(0);

    const { parseFrontmatter } = await import("../../src/core/asset/frontmatter");
    expect(parseFrontmatter(fs.readFileSync(primaryLesson, "utf8")).data.lessonStrength).toBeUndefined();
    expect(parseFrontmatter(fs.readFileSync(teamLesson, "utf8")).data.lessonStrength).toEqual(["stash//memories/note"]);

    const absent = await runCli([
      "feedback",
      "stash//memories/note",
      "--positive",
      "--applied-to",
      "local//lessons/shared",
      "--format=json",
    ]);
    expect(absent.status).toBe(0);
    expect(parseFrontmatter(fs.readFileSync(primaryLesson, "utf8")).data.lessonStrength).toBeUndefined();
  });

  test("accepts markdown command refs without requiring the .md suffix", async () => {
    writeFile(
      path.join(stashDir, "commands", "complete-github-issue.md"),
      "---\ndescription: command asset\n---\nDispatch the workflow.\n",
    );

    await buildIndex();

    const result = await runCli(["feedback", "commands/complete-github-issue", "--positive", "--format=json"]);
    expect(result).toMatchObject({ status: 0 });
    expect(parseJsonOutput(result)).toMatchObject({
      ok: true,
      ref: "commands/complete-github-issue",
      signal: "positive",
    });
  });

  test("rejects refs that are validly formatted but not in the current index", async () => {
    writeFile(path.join(stashDir, "memories", "known.md"), "---\ndescription: known memory\n---\nKnown.\n");
    await buildIndex();

    const result = await runCli(["feedback", "memories/missing", "--positive", "--format=json"]);
    // NotFoundError (ref not in index) -> exit 1 / ASSET_NOT_FOUND.
    // Ground-truthed by probing the actual CLI output before pinning.
    expect(result.status).toBe(1);
    const output = parseJsonOutput(result);
    expect(output.ok).toBe(false);
    expect(output.code).toBe("ASSET_NOT_FOUND");
    expect(output.error).toContain("memories/missing");
    expect(output.error).toContain("not in the index");
  });

  // ── #284 GAP-HIGH 8: feedback --reason metadata round-trip ──────────────
  test("feedback --reason threads metadata into events.jsonl", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();

    const result = await runCli([
      "feedback",
      "memories/deployment-notes",
      "--positive",
      "--reason",
      "saved me 30 minutes",
      "--format=json",
    ]);
    expect(result.status).toBe(0);
    const parsed = parseJsonOutput(result);
    expect(parsed).toMatchObject({
      ok: true,
      ref: "memories/deployment-notes",
      signal: "positive",
      reason: "saved me 30 minutes",
    });

    // Read events.jsonl directly and verify the note was persisted in metadata.
    // WI-8.5b: the feedback event keys on the resolved entry's item_ref.
    const { readEvents } = await import("../../src/storage/events");
    const { events } = readEvents({ type: "feedback", ref: "stash//memories/deployment-notes" });
    expect(events.length).toBeGreaterThan(0);
    const md = (events.at(-1)?.metadata ?? {}) as Record<string, unknown>;
    expect(md.reason).toBe("saved me 30 minutes");
    expect(md.signal).toBe("positive");
  });

  test("origin-qualified feedback binds duplicate refs to the selected source row", async () => {
    const teamDir = path.join(storage.root, "team-stash");
    writeFile(path.join(stashDir, "memories", "shared.md"), "---\ndescription: primary copy\n---\nPrimary.\n");
    writeFile(path.join(teamDir, "memories", "shared.md"), "---\ndescription: team copy\n---\nTeam.\n");
    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        stash: { path: stashDir, writable: true },
        team: { path: teamDir, writable: true },
      },
      defaultBundle: "stash",
      defaultWriteTarget: "stash",
    });
    expect(resolveSourceEntries(undefined, loadConfig()).map((source) => source.path)).toContain(teamDir);
    await akmIndex({ stashDir, full: true });
    expect(await runCli(["feedback", "stash//memories/shared", "--positive", "--format=json"])).toMatchObject({
      status: 0,
    });
    // Re-prioritize the second source. The index intentionally keeps one winner
    // for a duplicate bare ref, while durable feedback must retain both origins.
    await akmIndex({ stashDir: teamDir, full: true });
    expect(await runCli(["feedback", "team//memories/shared", "--positive", "--format=json"])).toMatchObject({
      status: 0,
    });

    const db = openStateDatabase(); // usage_events lives in state.db (WI-8.3)
    try {
      const refs = db
        .prepare("SELECT entry_ref FROM usage_events WHERE event_type = 'feedback' ORDER BY entry_ref")
        .all() as Array<{ entry_ref: string }>;
      // F4c: durable feedback keys are the resolved entries' item_refs, one per
      // origin — the cross-origin distinction is preserved, never collapsed.
      expect(refs.map((row) => row.entry_ref)).toEqual(["stash//memories/shared", "team//memories/shared"]);
    } finally {
      db.close();
    }
  });

  test("feedback on an unindexed asset fails fast with a clear error instead of triggering a slow reindex", async () => {
    writeFile(path.join(stashDir, "memories", "alpha.md"), "---\ndescription: alpha memory\n---\nAlpha body.\n");
    await buildIndex();

    // beta.md exists on disk but was NOT indexed — feedback must fail quickly
    // rather than triggering a blocking inline reindex (which was causing 3+ min
    // runtimes). The user should run `akm index` to pick up new assets first.
    writeFile(path.join(stashDir, "memories", "beta.md"), "---\ndescription: beta memory\n---\nBeta body.\n");

    const result = await runCli(["feedback", "memories/beta", "--positive", "--format=json"]);
    // Exit 1 (not found), not 2 (usage): the flags parsed fine, the asset just
    // isn't indexed. The documented exit-code table reserves 1 for a missing
    // resource and scripts branch on it.
    expect(result.status).toBe(1);
    const parsed = parseJsonOutput(result);
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("ASSET_NOT_FOUND");
    expect(parsed.error ?? parsed.message ?? "").toMatch(/not in the index/i);
  });

  // ── R-033a: the `--` separator must end flag parsing for repeatable flags ──
  test("--tag values placed AFTER a `--` separator are NOT collected (R-033a)", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();

    // Everything after `--` is passthrough/positional, never a flag akm should
    // interpret. Before the fix, `parseAllFlagValues`/`getAllFlagValues` scanned
    // straight through a literal `--` and still picked up `--tag leaked:yes`.
    // As positionals they are more than `feedback` takes, so it refuses them.
    const result = await runCli([
      "feedback",
      "memories/deployment-notes",
      "--positive",
      "--",
      "--tag",
      "leaked:yes",
      "--format=json",
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      'takes 1 positional argument, but got 4: "memories/deployment-notes" "--tag" "leaked:yes" "--format=json"',
    );
  });

  test("--tag values BEFORE `--` are still collected normally (R-033a control)", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();

    const result = await runCli([
      "feedback",
      "memories/deployment-notes",
      "--positive",
      "--tag",
      "slice:train",
      "--format=json",
    ]);
    expect(result.status).toBe(0);
    const parsed = parseJsonOutput(result);
    expect(parsed.tags).toEqual(["slice:train"]);
  });

  // ── R-033b: --applied-to on a non-lesson target must warn loudly, not
  // silently no-op ────────────────────────────────────────────────────────────
  test("--applied-to on a non-lesson ref warns loudly instead of silently no-opping (R-033b)", async () => {
    writeFile(
      path.join(stashDir, "memories", "deploy-note.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();

    const result = await runCli([
      "feedback",
      "memories/deploy-note",
      "--positive",
      "--applied-to",
      "memories/deploy-note",
      "--format=json",
    ]);
    expect(result.status).toBe(0);
    const parsed = parseJsonOutput(result);
    expect(parsed.ok).toBe(true);
    expect(parsed.appliedTo).toBeUndefined();
    expect(result.stderr).toMatch(/--applied-to memories\/deploy-note was ignored/);
    expect(result.stderr).toMatch(/not a lesson/);
  });

  // ── R-034: the response envelope must state whether the ranking update was
  // applied, and why not when it was skipped ─────────────────────────────────
  test("rankingUpdate.applied is true for default (user) feedback source (R-034)", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();

    const result = await runCli(["feedback", "memories/deployment-notes", "--positive", "--format=json"]);
    expect(result.status).toBe(0);
    const parsed = parseJsonOutput(result);
    expect(parsed.rankingUpdate).toEqual({ applied: true });
  });

  test("rankingUpdate.applied is false with a reason for a non-user event source (R-034)", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();

    // AKM_EVENT_SOURCE=agent is not a recognized UsageEventSource, so
    // resolveUsageEventSource() coerces it to "unknown" — still a non-"user"
    // source, so the anti-self-reinforcement guard must skip the ranking
    // update. Before the fix this was indistinguishable from the "applied"
    // case: both envelopes were byte-identical.
    const result = await withEnv({ AKM_EVENT_SOURCE: "agent" }, () =>
      runCli(["feedback", "memories/deployment-notes", "--positive", "--format=json"]),
    );
    expect(result.status).toBe(0);
    const parsed = parseJsonOutput(result);
    expect(parsed.rankingUpdate).toMatchObject({ applied: false });
    const rankingUpdate = parsed.rankingUpdate as { applied: boolean; reason: string };
    expect(rankingUpdate.reason).toMatch(/not "user"/);
    expect(rankingUpdate.reason).toMatch(/anti-self-reinforcement/);
  });

  test("rankingUpdate follows the recorded event's attribution, not the utility update (improve source)", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();

    const result = await withEnv({ AKM_EVENT_SOURCE: "improve" }, () =>
      runCli(["feedback", "memories/deployment-notes", "--positive", "--format=json"]),
    );
    expect(result.status).toBe(0);
    const rankingUpdate = parseJsonOutput(result).rankingUpdate as { applied: boolean; reason: string };
    expect(rankingUpdate.applied).toBe(false);
    expect(rankingUpdate.reason).toMatch(/"improve", not "user"/);
    expect(rankingUpdate.reason).toMatch(/does not count toward search ranking/);
  });

  test("rankingUpdate.applied stays true for a user event when the utility update cannot run", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();

    // Search ranking counts the recorded events, not utility_scores, so breaking the utility
    // table must not change what the output says about ranking.
    const db = openIndexDatabase(getDbPath());
    try {
      db.exec("DROP TABLE utility_scores");
    } finally {
      closeDatabase(db);
    }

    const result = await runCli(["feedback", "memories/deployment-notes", "--positive", "--format=json"]);
    expect(result.status).toBe(0);
    expect(parseJsonOutput(result).rankingUpdate).toEqual({ applied: true });
  });

  // ── One utility formula: `akm feedback` stores what `akm index` would compute ─
  for (const signal of ["positive", "negative"] as const) {
    test(`a ${signal} feedback stores the utility the index finalize pass would compute`, async () => {
      writeFile(
        path.join(stashDir, "memories", "deployment-notes.md"),
        "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
      );
      await buildIndex();

      const db = openIndexDatabase(getDbPath());
      const stateDb = openStateDatabase();
      try {
        const entryId = (db.prepare("SELECT id FROM entries LIMIT 1").get() as { id: number }).id;
        // A score last written a day ago, so the recompute decays it by one day (EMA weight 0.3 on the new rate).
        const seed = (): void => {
          upsertUtilityScore(db, entryId, { utility: 0.6, showCount: 0, searchCount: 0, selectRate: 0 });
          db.prepare("UPDATE utility_scores SET updated_at = datetime('now', '-1 day') WHERE entry_id = ?").run(
            entryId,
          );
        };
        seed();

        const result = await runCli([
          "feedback",
          "memories/deployment-notes",
          `--${signal}`,
          ...(signal === "negative" ? ["--reason", "the VPN step is wrong"] : []),
          "--format=json",
        ]);
        expect(result.status).toBe(0);
        const fromFeedback = getUtilityScore(db, entryId)?.utility;

        // Same starting point, but let the indexer's finalize recompute run instead.
        seed();
        recomputeUtilityScores(db, stateDb);
        const fromIndex = getUtilityScore(db, entryId)?.utility;

        expect(fromIndex).toBeDefined();
        // The two recomputes run moments apart, so their elapsed days differ in the last digits.
        expect(fromFeedback).toBeCloseTo(fromIndex as number, 4);
        // Not the retired bounded-step EMA (0.64 / 0.54 from a 0.6 start).
        expect(fromFeedback).toBeCloseTo(signal === "positive" ? 0.72 : 0.42, 2);
      } finally {
        closeDatabase(db);
        stateDb.close();
      }
    });
  }

  // A sandbox that leaves state.db read-only used to get ok:true while the
  // feedback row was silently dropped. chmod does not restrict root or Windows.
  const canMakeReadOnly = process.platform !== "win32" && process.getuid?.() !== 0;
  test.skipIf(!canMakeReadOnly)("fails with DATA_DIR_NOT_WRITABLE when state.db is read-only", async () => {
    writeFile(
      path.join(stashDir, "memories", "deployment-notes.md"),
      "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n",
    );
    await buildIndex();
    const first = await runCli(["feedback", "memories/deployment-notes", "--positive", "--format=json"]);
    expect(first.status).toBe(0);

    const statePath = getStateDbPath();
    const countRows = () => {
      const db = openStateDatabase();
      try {
        return (
          db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE event_type = 'feedback'").get() as { n: number }
        ).n;
      } finally {
        db.close();
      }
    };
    expect(countRows()).toBe(1);

    fs.chmodSync(statePath, 0o444);
    try {
      const result = await runCli(["feedback", "memories/deployment-notes", "--positive", "--format=json"]);
      expect(result.status).toBe(78);
      expect(parseJsonOutput(result)).toMatchObject({ ok: false, code: "DATA_DIR_NOT_WRITABLE" });
    } finally {
      fs.chmodSync(statePath, 0o644);
    }
    expect(countRows()).toBe(1);
  });

  // ── Which text each feedback judged ──────────────────────────────────────
  const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

  /** `metadata.contentHash` of every feedback event, oldest first, from the usage row and from the event log. */
  function recordedHashes(eventRef: string): { usageRows: unknown[]; events: unknown[] } {
    const db = openStateDatabase();
    try {
      const rows = db
        .prepare("SELECT metadata FROM usage_events WHERE event_type = 'feedback' AND entry_ref = ? ORDER BY id")
        .all(eventRef) as Array<{ metadata: string | null }>;
      return {
        usageRows: rows.map((row) =>
          row.metadata ? (JSON.parse(row.metadata) as { contentHash?: string }).contentHash : undefined,
        ),
        events: readEvents({ type: "feedback", ref: eventRef }).events.map((event) => event.metadata?.contentHash),
      };
    } finally {
      db.close();
    }
  }

  test("records the hash of the body it judged, for positive and negative feedback", async () => {
    const file = path.join(stashDir, "memories", "deployment-notes.md");
    writeFile(file, "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n");
    await buildIndex();
    const feedback = (...args: string[]) => runCli(["feedback", "memories/deployment-notes", ...args, "--format=json"]);

    expect((await feedback("--positive")).status).toBe(0);
    // The hash is of the body: the frontmatter is not the text judged.
    writeFile(file, "---\ndescription: reworded\n---\nRemember the VPN before deploy.\n");
    expect((await feedback("--negative", "--reason", "too short")).status).toBe(0);
    writeFile(file, "---\ndescription: reworded\n---\nRemember the VPN, then the bastion, before deploy.\n");
    expect((await feedback("--negative", "--reason", "still short")).status).toBe(0);

    const before = sha256("Remember the VPN before deploy.");
    const after = sha256("Remember the VPN, then the bastion, before deploy.");
    expect(recordedHashes("stash//memories/deployment-notes")).toEqual({
      usageRows: [before, before, after],
      events: [before, before, after],
    });
  });

  test("leaves the hash out when the file cannot be read, and for env and secret files", async () => {
    const memory = path.join(stashDir, "memories", "deployment-notes.md");
    writeFile(memory, "---\ndescription: deployment memory\n---\nRemember the VPN before deploy.\n");
    writeFile(path.join(stashDir, "env", "prod.env"), "API_KEY=super-secret-value\n");
    writeFile(path.join(stashDir, "secrets", "api-token"), "super-secret-token");
    await buildIndex();
    fs.rmSync(memory);

    for (const ref of ["memories/deployment-notes", "env/prod", "secrets/api-token"]) {
      const result = await runCli(["feedback", ref, "--positive", "--format=json"]);
      expect(result.status, ref).toBe(0);
      expect(recordedHashes(`stash//${ref}`), ref).toEqual({ usageRows: [undefined], events: [undefined] });
    }
  });

  test("reflect marks the feedback as given on an earlier version only once the body it judged has changed", async () => {
    const file = path.join(stashDir, "lessons", "deploy-lesson.md");
    const lesson = (description: string, body: string) =>
      `---\ndescription: ${description}\nwhen_to_use: when deploying\n---\n${body}\n`;
    writeFile(file, lesson("a deploy lesson", "Check the VPN first."));
    await buildIndex();
    const given = await runCli([
      "feedback",
      "lessons/deploy-lesson",
      "--negative",
      "--reason",
      "misses the bastion",
      "--format=json",
    ]);
    expect(given.status).toBe(0);

    const feedbackLine = async (): Promise<string | undefined> => {
      const { prompt } = await renderReflectPromptPreview({
        ref: "lessons/deploy-lesson",
        itemRef: "stash//lessons/deploy-lesson",
        improveProfile: {},
        config: withTestImproveLlm(loadConfig()),
        stashDir,
      });
      return prompt.split("\n").find((line) => line.startsWith("- [negative]"));
    };
    expect(await feedbackLine()).toBe("- [negative] misses the bastion");
    writeFile(file, lesson("a reworded deploy lesson", "Check the VPN first."));
    expect(await feedbackLine()).toBe("- [negative] misses the bastion");
    writeFile(file, lesson("a reworded deploy lesson", "Check the VPN, then the bastion."));
    expect(await feedbackLine()).toBe("- [negative] misses the bastion (given on an earlier version of the text)");
  });
});
