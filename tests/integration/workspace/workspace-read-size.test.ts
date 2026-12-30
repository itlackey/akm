// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A page's numbers cost the rows that make them, not the whole history: each workspace read selects in SQL what it
 * shows. The figures themselves are checked in `workspace-behaviour-reads.test.ts`; here only how much was read.
 */

import { describe, expect, test } from "bun:test";
import { computeAcceptRateBySource } from "../../../src/commands/health/accept-rate";
import { stateBundleId } from "../../../src/core/bundle-at-dir";
import { recordImproveRun } from "../../../src/storage/repositories/improve-runs-repository";
import { getStateDbPath, openStateDatabase } from "../../../src/storage/state-db";
import { activity, assets } from "../../../src/workspace";
import { readsOf, recordSql } from "../../_helpers/db-reads";
import { ctx, seed, useSandbox } from "./workspace-behaviour-helpers";

useSandbox();

const HITS = 200;
const BODY = "Proposed text. ".repeat(400);
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

/** 3 searches and 1 thumbs down among 200 rows of what searches returned; 40 proposals; 10 runs, 1 of them failed. */
async function seedHistory(): Promise<void> {
  await seed();
  const db = openStateDatabase(getStateDbPath());
  try {
    db.exec("DELETE FROM usage_events; DELETE FROM improve_runs");
    const usage = db.prepare(
      "INSERT INTO usage_events (event_type, query, entry_ref, signal, metadata, source, created_at) VALUES (?, ?, ?, ?, ?, 'user', datetime('now', '-1 day'))",
    );
    for (let i = 0; i < HITS; i++) usage.run("search", "deploy", `stash//knowledge/hit-${i}`, null, null);
    for (let i = 0; i < 3; i++)
      usage.run("search", "deploy", null, null, JSON.stringify({ resultCount: i, totalMs: 5 }));
    usage.run("feedback", null, "stash//knowledge/hit-1", "negative", null);
    const proposal = db.prepare(
      `INSERT INTO proposals (id, bundle_id, ref, status, source, created_at, updated_at, content, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (let i = 0; i < 40; i++) {
      const status = i < 10 ? "pending" : i < 30 ? "accepted" : "rejected";
      const meta: Record<string, unknown> = {
        changes: [{ ref: `stash//knowledge/hit-${i % 2}`, op: "update" }],
        proposedTarget: { source: "stash" },
        ...(status === "pending" ? {} : { review: { outcome: status, decidedAt: daysAgo(2) } }),
        ...(i === 39
          ? { gateDecision: { outcome: "auto-rejected", reason: "stale-target", decidedAt: daysAgo(2) } }
          : {}),
        ...(i === 38 ? { review: { outcome: "rejected", reason: "expired: 30 days", decidedAt: daysAgo(2) } } : {}),
      };
      proposal.run(
        `p-${i}`,
        stateBundleId(ctx.storage.stashDir),
        `stash//knowledge/hit-${i % 2}`,
        status,
        i % 4 === 0 ? "distill" : "reflect",
        daysAgo(3),
        daysAgo(2),
        BODY,
        JSON.stringify(meta),
      );
    }
    for (let i = 0; i < 10; i++)
      recordImproveRun(db, {
        id: `run-${i}`,
        startedAt: daysAgo(1),
        completedAt: daysAgo(1),
        bundleId: stateBundleId(ctx.storage.stashDir),
        dryRun: false,
        strategy: "default",
        scopeMode: "all",
        scopeValue: null,
        guidance: null,
        ok: i !== 0,
        result: { plannedRefs: [], actions: [], note: BODY, terminated: { reason: "signal", errorMessage: "stopped" } },
      });
  } finally {
    db.close();
  }
}

describe("a workspace read reads only what it shows", () => {
  test("the search trend and the misses read one row per search, not one per result", async () => {
    await seedHistory();
    const trend = await recordSql(() => activity.retrievalTrend());
    expect(trend.result).toMatchObject({
      available: true,
      daily: expect.arrayContaining([expect.objectContaining({ searches: 3 })]),
    });
    expect(readsOf(trend.calls, "usage_events").rows).toBe(3);

    const misses = await recordSql(() => assets.searchMisses());
    expect(misses.result).toMatchObject({ searches: 3, foundNothing: 1 });
    expect(readsOf(misses.calls, "usage_events").rows).toBe(3);
  });

  test("the week's pulse reads the searches, the feedback and no successful run's result", async () => {
    await seedHistory();
    const { result, calls } = await recordSql(() => activity.pulse());
    expect(result).toMatchObject({
      tiles: { foundNothing: { x: 1, n: 3 }, negativeFeedback: { count: 1 }, runs: { improve: { ok: 9, total: 10 } } },
    });
    expect(readsOf(calls, "usage_events").rows).toBe(4);
    expect(readsOf(calls, "improve_runs").bytes).toBeLessThan(2 * BODY.length);
  });

  test("the improve runs come without the stored result of those that succeeded", async () => {
    await seedHistory();
    const { result, calls } = await recordSql(() => activity.improveRuns());
    expect(result.runs).toHaveLength(10);
    expect(result.runs.find((run) => run.id === "run-0")).toMatchObject({ ok: false, error: "stopped" });
    expect(readsOf(calls, "improve_runs").bytes).toBeLessThan(2 * BODY.length);
  });

  test("the impact page reads the feedback and the use of the assets improve changed", async () => {
    await seedHistory();
    const { result, calls } = await recordSql(() => activity.improveImpact());
    expect(result).toMatchObject({ available: true, summary: { flags: 10 } });
    // The one thumbs down, then the search hits of the two changed assets and that thumbs down again.
    expect(readsOf(calls, "usage_events").rows).toBe(1 + 3);
  });

  test("the accept rate counts proposals without reading one", async () => {
    await seedHistory();
    const { result, calls } = await recordSql(() => computeAcceptRateBySource(ctx.storage.stashDir));
    // Of the ten rejections two are procedural: nobody judged their content.
    expect(result).toEqual([
      { source: "reflect", total: 28, accepted: 15, rejected: 6, pending: 7, acceptRate: 15 / 21 },
      { source: "distill", total: 10, accepted: 5, rejected: 2, pending: 3, acceptRate: 5 / 7 },
    ]);
    expect(calls.filter(({ sql }) => /\bcontent\b/.test(sql) && /\bFROM proposals\b/.test(sql))).toEqual([]);
    const counted = calls.find(({ sql }) => /COUNT\(\*\).*FROM proposals\b/.test(sql));
    expect(counted?.rows).toBeLessThanOrEqual(8);
    expect(counted?.bytes).toBeLessThan(BODY.length);
  });
});
