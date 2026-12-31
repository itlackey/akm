// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The workspace reads Desktop's visualizations draw from, against a real sandbox stash: the whole library as a graph,
 * every task run of a window, workflow runs and one run's trace, and the event stream. Each is read-only.
 */

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stateBundleId } from "../../../src/core/bundle-at-dir";
import { resetConfigCache } from "../../../src/core/config/config";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex } from "../../../src/indexer/indexer";
import { recordImproveRun } from "../../../src/storage/repositories/improve-runs-repository";
import { openExistingDatabase } from "../../../src/storage/repositories/index-connection";
import { deleteEntriesByIds } from "../../../src/storage/repositories/index-entries-repository";
import { storeLayout } from "../../../src/storage/repositories/index-layout-repository";
import { upsertEmbedding } from "../../../src/storage/repositories/index-vec-repository";
import { upsertTaskHistory } from "../../../src/storage/repositories/task-history-repository";
import { withWorkflowRunsRepo } from "../../../src/storage/repositories/workflow-runs-repository";
import { getStateDbPath, openStateDatabase } from "../../../src/storage/state-db";
import { activity, assets } from "../../../src/workspace";
import { makeConfig } from "../../_helpers/factories";
import { writeSandboxConfig } from "../../_helpers/sandbox";
import { ctx, dbSnapshot, expectAkmError, expectUsage, out, seed, useSandbox } from "./workspace-behaviour-helpers";

useSandbox();

describe("visualization reads", () => {
  test("graph: use and feedback are null, not zeros, when the state store cannot be read", async () => {
    await seed();
    resetConfigCache();
    await akmIndex({ stashDir: ctx.storage.stashDir });
    const read = await out(assets.graph());
    expect(read.use).toMatchObject({ source: "user" });
    expect(read.feedback).toMatchObject({ source: "user" });
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${getStateDbPath()}${suffix}`, { force: true });
    const unread = await out(assets.graph());
    expect(unread.available).toBe(true);
    expect(unread.use).toBeNull();
    expect(unread.feedback).toBeNull();
  });

  test("graph: every asset of the enabled bundles, its declared links by index, and no protected asset", async () => {
    await seed();
    const stash = ctx.storage.stashDir;
    fs.writeFileSync(
      path.join(stash, "knowledge", "index-page.md"),
      "---\ndescription: A page of links\ntags: [Deploy, rollout, deploy]\nxrefs:\n  - knowledge/guide\n  - knowledge/not-written\n---\n# Index page\n",
    );
    resetConfigCache();
    await akmIndex({ stashDir: stash });
    const before = dbSnapshot(getDbPath());
    const graph = await out(assets.graph());
    expect(graph.available).toBe(true);
    const refs: string[] = graph.nodes.ref;
    const at = (suffix: string) => refs.findIndex((ref) => ref.endsWith(suffix));
    expect(at("knowledge/guide")).toBeGreaterThanOrEqual(0);
    expect(refs.some((ref) => ref.includes("env/") || ref.includes("secrets/"))).toBe(false);
    // The title it gives itself: here its heading.
    expect(graph.nodes.title[at("knowledge/index-page")]).toBe("Index page");
    for (const column of [
      "title",
      "type",
      "bundle",
      "belief",
      "shows",
      "lastShownAt",
      "modifiedAt",
      "positive",
      "negative",
      "tags",
    ])
      expect(graph.nodes[column]).toHaveLength(refs.length);
    expect(graph.types[graph.nodes.type[at("knowledge/guide")]]).toBe("knowledge");
    // Its own tags, lower case and once each, by index into the payload's tag list.
    expect(graph.nodes.tags[at("knowledge/index-page")].map((t: number) => graph.tags[t])).toEqual([
      "deploy",
      "rollout",
    ]);
    // The resolved links, a declared one and one in the text; the link to a page nobody wrote is left out.
    expect(
      graph.links.from.map((from: number, i: number) => [
        refs[from],
        refs[graph.links.to[i]],
        graph.kinds[graph.links.kind[i]],
      ]),
    ).toEqual([
      [refs[at("knowledge/guide")], refs[at("knowledge/notes")], "links_to"],
      [refs[at("knowledge/index-page")], refs[at("knowledge/guide")], "xref"],
    ]);
    const without = await out(assets.graph({ links: false }));
    expect(without.links).toEqual({ from: [], to: [], kind: [] });
    expect(without.nodes.title).toEqual(graph.nodes.title);
    // No embeddings in this sandbox: no duplicates.
    expect(graph.duplicates).toBeNull();
    // The file's modification time, as the index recorded it.
    expect(graph.nodes.modifiedAt[at("knowledge/index-page")]).toBe(
      fs.statSync(path.join(stash, "knowledge", "index-page.md")).mtime.toISOString(),
    );
    expect(dbSnapshot(getDbPath())).toBe(before);
  });

  test("graph: bundles by size, empty and disabled bundles, dropped links, proposed entries, belief states, live use", async () => {
    await seed();
    const stash = ctx.storage.stashDir;
    const dir = (name: string, files: Record<string, string>) => {
      const root = path.join(ctx.storage.stashDir, "..", `bundle-${name}`);
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), text);
      }
      fs.mkdirSync(root, { recursive: true });
      return root;
    };
    const small = dir("small", { "knowledge/solo.md": "# Solo\n" });
    const off = dir("off", { "knowledge/hidden.md": "# Hidden\n" });
    const blank = dir("blank", {});
    fs.writeFileSync(
      path.join(stash, "knowledge", "linker.md"),
      "---\ndescription: Links out\nxrefs:\n  - knowledge/guide\n  - knowledge/missing\n  - knowledge/linker\n  - off//knowledge/hidden\n  - env/prod\n---\n# Linker\n",
    );
    fs.writeFileSync(
      path.join(stash, "knowledge", "old.md"),
      "---\ndescription: Old\nbeliefState: superseded\n---\n# Old\n",
    );
    fs.writeFileSync(
      path.join(stash, "knowledge", "doubt.md"),
      "---\ndescription: Doubt\nbeliefState: contradicted\n---\n# Doubt\n",
    );
    fs.writeFileSync(
      path.join(stash, "knowledge", "draft.md"),
      "---\ndescription: Draft\nquality: proposed\n---\n# Draft\n",
    );
    writeSandboxConfig({
      ...makeConfig(stash),
      bundles: {
        small: { path: small },
        stash: { path: stash, writable: true },
        off: { path: off },
        blank: { path: blank },
      },
      semanticSearchMode: "off",
    } as never);
    resetConfigCache();
    await akmIndex({ stashDir: stash, full: true });
    // Disable `off` after indexing: its assets stay in the index but must not be drawn or linked.
    writeSandboxConfig({
      ...makeConfig(stash),
      bundles: {
        small: { path: small },
        stash: { path: stash, writable: true },
        off: { path: off, enabled: false },
        blank: { path: blank },
      },
      semanticSearchMode: "off",
    } as never);
    resetConfigCache();

    const graph = await out(assets.graph());
    // Nothing changed, so nothing in the answer does: a page that reads it again has nothing to draw again.
    expect(await out(assets.graph())).toEqual(graph);
    const refs: string[] = graph.nodes.ref;
    const at = (ref: string) => refs.indexOf(ref);
    // Largest bundle first, and the node column follows it.
    expect(graph.bundles).toEqual(["stash", "small"]);
    expect(graph.nodes.bundle[at("small//knowledge/solo")]).toBe(1);
    expect(graph.nodes.bundle[at("stash//knowledge/guide")]).toBe(0);
    expect(refs.some((ref) => ref.startsWith("off//"))).toBe(false);
    expect(refs.some((ref) => ref.includes("draft"))).toBe(false);
    const kinds = (ref: string) => graph.beliefs[graph.nodes.belief[at(ref)]];
    expect(kinds("stash//knowledge/old")).toBe("superseded");
    expect(kinds("stash//knowledge/doubt")).toBe("contradicted");
    expect(graph.nodes.belief[at("stash//knowledge/guide")]).toBe(-1);

    // Use is read live: an event recorded after indexing counts without re-indexing; a non-user source does not.
    const guide = at("stash//knowledge/guide");
    const before = graph.nodes.shows[guide];
    expect(graph.use.source).toBe("user");
    expect(Date.parse(graph.use.since)).toBeLessThan(Date.now());
    const state = openStateDatabase();
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    try {
      const insert = state.prepare(
        "INSERT INTO usage_events (event_type, query, entry_ref, signal, metadata, source, created_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)",
      );
      insert.run("show", null, "stash//knowledge/guide", "user", now);
      insert.run("show", null, "stash//knowledge/guide", "improve", now);
      insert.run("search", "deploy", "stash//knowledge/guide", "user", now);
      insert.run("show", null, "stash//knowledge/guide", "user", "2000-01-01 00:00:00");
      state
        .prepare(
          "INSERT INTO usage_events (event_type, entry_ref, signal, source, created_at) VALUES ('feedback', ?, ?, ?, ?)",
        )
        .run("stash//knowledge/guide", "negative", "user", now);
      state
        .prepare(
          "INSERT INTO usage_events (event_type, entry_ref, signal, source, created_at) VALUES ('feedback', ?, ?, ?, ?)",
        )
        .run("stash//knowledge/guide", "positive", "improve", now);
    } finally {
      state.close();
    }
    const live = await out(assets.graph());
    expect(live.nodes.shows[at("stash//knowledge/guide")]).toBe(before + 1);
    // The latest user show inside retention, in UTC; feedback from people only.
    expect(live.nodes.lastShownAt[guide]).toBe(`${now.replace(" ", "T")}Z`);
    expect(live.nodes.negative[guide]).toBe(graph.nodes.negative[guide] + 1);
    expect(live.nodes.positive[guide]).toBe(graph.nodes.positive[guide]);
  });

  test("graph: without state.db the use counts are zero and the note says so", async () => {
    await seed();
    fs.rmSync(getStateDbPath(), { force: true });
    fs.rmSync(`${getStateDbPath()}-wal`, { force: true });
    fs.rmSync(`${getStateDbPath()}-shm`, { force: true });
    const graph = await out(assets.graph());
    expect(graph.nodes.shows.every((n: number) => n === 0)).toBe(true);
    expect(graph.note).toContain("Use counts are zero");
  });

  test("graph: an empty library, a one-asset library, an index with only its meta table and a damaged index all answer without a raw SQLite error", async () => {
    await seed();
    const stash = ctx.storage.stashDir;
    // One asset: no duplicates.
    for (const entry of fs.readdirSync(stash))
      if (entry !== "knowledge") fs.rmSync(path.join(stash, entry), { recursive: true, force: true });
    const keep = fs.readdirSync(path.join(stash, "knowledge"))[0]!;
    for (const file of fs.readdirSync(path.join(stash, "knowledge")))
      if (file !== keep) fs.rmSync(path.join(stash, "knowledge", file), { recursive: true, force: true });
    resetConfigCache();
    await akmIndex({ stashDir: stash, full: true });
    const one = await out(assets.graph());
    expect(one.nodes.ref).toHaveLength(1);
    expect(one.duplicates).toBeNull();
    // Empty library.
    fs.rmSync(path.join(stash, "knowledge", keep), { recursive: true, force: true });
    await akmIndex({ stashDir: stash, full: true });
    const none = await out(assets.graph());
    expect(none.nodes.ref).toEqual([]);
    expect(none.duplicates).toBeNull();
    // An index being built for the first time: only its meta table exists.
    const file = getDbPath();
    fs.rmSync(file, { force: true });
    fs.rmSync(`${file}-wal`, { force: true });
    fs.rmSync(`${file}-shm`, { force: true });
    const partial = new Database(file);
    partial.exec("CREATE TABLE index_meta (key TEXT PRIMARY KEY, value TEXT)");
    partial.close();
    const building = await out(assets.graph());
    expect(building.available).toBe(false);
    expect(building.nodes.ref).toEqual([]);
    // A file that is not a database.
    fs.writeFileSync(file, "this is not a sqlite database".repeat(100));
    const damaged = await out(assets.graph());
    expect(damaged.available).toBe(false);
    expect(damaged.note).toContain("could not be read");
    expect(damaged.nodes.ref).toEqual([]);
  });

  test("graph: groups and duplicates are stored at index time and follow the enabled bundles", async () => {
    await seed();
    const stash = ctx.storage.stashDir;
    const word = { x: "xenon", y: "yankee", z: "zulu" } as const;
    const roots: Record<string, string> = {};
    for (const [name, term] of Object.entries(word)) {
      roots[name] = path.join(stash, "..", `bundle-${name}`);
      fs.mkdirSync(path.join(roots[name]!, "knowledge"), { recursive: true });
      for (let i = 0; i < 10; i++)
        fs.writeFileSync(path.join(roots[name]!, "knowledge", `${term}-${i}.md`), `# ${term} page ${i}\n`);
    }
    const configure = (enabled: string[]) => {
      writeSandboxConfig({
        ...makeConfig(stash),
        bundles: {
          stash: { path: stash, writable: true },
          ...Object.fromEntries(
            Object.keys(word).map((name) => [name, { path: roots[name]!, enabled: enabled.includes(name) }]),
          ),
        },
        semanticSearchMode: "off",
      } as never);
      resetConfigCache();
    };
    configure(["x", "y", "z"]);
    await akmIndex({ stashDir: stash, full: true });
    // Stored vectors: one direction per bundle, so assets of one bundle are near-duplicates.
    const db = openExistingDatabase();
    try {
      const rows = db.prepare("SELECT id, bundle_id FROM entries WHERE bundle_id != 'stash'").all() as Array<{
        id: number;
        bundle_id: string;
      }>;
      const axis = { x: 0, y: 1, z: 2 } as Record<string, number>;
      rows.forEach((row, i) => {
        const vector = new Array(8).fill(0);
        vector[axis[row.bundle_id]!] = 1;
        vector[3 + (i % 4)] = 0.05;
        upsertEmbedding(db, row.id, vector);
      });
      // What the end of an index build does with changed vectors; with none changed it does nothing.
      expect(await storeLayout(db)).toBe(true);
      expect(await storeLayout(db)).toBe(false);
    } finally {
      db.close();
    }
    configure(["x", "y"]);
    const first = await out(assets.graph());
    expect(first.nodes.ref.filter((ref: string) => !ref.startsWith("stash//"))).toHaveLength(20);
    const pairRefs = (payload: unknown): string[] => {
      const graph = payload as { nodes: { ref: string[] }; duplicates: { a: number[]; b: number[] } };
      return [...graph.duplicates.a, ...graph.duplicates.b].map((i) => graph.nodes.ref[i]!);
    };
    expect(pairRefs(first).some((ref) => ref.includes("yankee"))).toBe(true);
    // Every embedded asset has its group and place; the stash's own assets have no vector, so no group.
    const placed = first.nodes.ref.filter((_: string, i: number) => first.groups.group[i] >= 0);
    expect(placed).toHaveLength(20);
    expect(placed.every((ref: string) => !ref.startsWith("stash//"))).toBe(true);
    // Same index build, same number of assets, different bundles: the duplicates are the new library's.
    configure(["x", "z"]);
    const second = await out(assets.graph());
    expect(second.nodes.ref.filter((ref: string) => !ref.startsWith("stash//"))).toHaveLength(20);
    expect(pairRefs(second).some((ref) => ref.includes("zulu"))).toBe(true);
    expect(pairRefs(second).some((ref) => ref.includes("yankee"))).toBe(false);
  });

  test("graph: a layout computed while another build changed the entries is not stored", async () => {
    await seed();
    const stash = ctx.storage.stashDir;
    const root = path.join(stash, "..", "bundle-race");
    fs.mkdirSync(path.join(root, "knowledge"), { recursive: true });
    for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(root, "knowledge", `race-${i}.md`), `# race page ${i}\n`);
    writeSandboxConfig({
      ...makeConfig(stash),
      bundles: { stash: { path: stash, writable: true }, race: { path: root } },
      semanticSearchMode: "off",
    } as never);
    resetConfigCache();
    await akmIndex({ stashDir: stash, full: true });
    const db = openExistingDatabase();
    const other = openExistingDatabase();
    try {
      const ids = (db.prepare("SELECT id FROM entries WHERE bundle_id = 'race'").all() as Array<{ id: number }>).map(
        (row) => row.id,
      );
      for (const [i, id] of ids.entries()) upsertEmbedding(db, id, [1, 0.05 * (i % 4), 0, 0]);
      // The vectors are read, then another connection deletes an entry before the layout is written.
      const running = storeLayout(db);
      deleteEntriesByIds(other, [ids[0]!]);
      expect(await running).toBe(false);
      expect(await storeLayout(db)).toBe(true);
      expect(db.prepare("SELECT COUNT(*) AS n FROM entry_layout").get()).toEqual({ n: ids.length - 1 });
    } finally {
      other.close();
      db.close();
    }
  });

  test("taskRuns: every task's runs of the window, newest first, with what started each", async () => {
    await seed();
    const db = openStateDatabase();
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const row = (task: string, startedAt: string, status: string, metadata: object) => ({
      task_id: task,
      status,
      started_at: startedAt,
      completed_at: status === "failed" ? null : startedAt,
      failed_at: status === "failed" ? startedAt : null,
      log_path: null,
      target_kind: "workflow",
      target_ref: "workflows/nightly",
      metadata_json: JSON.stringify(metadata),
    });
    try {
      upsertTaskHistory(
        db,
        row("tasks/a", ago(10), "completed", {
          metadataVersion: 2,
          durationMs: 5,
          trigger: "schedule",
          bundle: "stash",
        }),
      );
      upsertTaskHistory(
        db,
        row("tasks/b", ago(5), "failed", {
          metadataVersion: 2,
          durationMs: 7,
          trigger: "manual",
          detail: { reason: "non_zero_exit", exitCode: 3 },
        }),
      );
      upsertTaskHistory(db, row("tasks/a", ago(60 * 24 * 40), "completed", { durationMs: 1 }));
      upsertTaskHistory(db, row("tasks/c", ago(2), "completed", { durationMs: 1, trigger: "cron?" }));
    } finally {
      db.close();
    }
    const before = dbSnapshot(getStateDbPath());
    const result = await out(activity.taskRuns({ since: "30d" }));
    expect(result).toMatchObject({ available: true, truncated: false });
    expect(result.runs.map((run: { taskId: string; trigger: string | null }) => [run.taskId, run.trigger])).toEqual([
      ["tasks/c", null],
      ["tasks/b", "manual"],
      ["tasks/a", "schedule"],
    ]);
    expect(result.runs[1]).toMatchObject({
      status: "failed",
      durationMs: 7,
      targetKind: "workflow",
      targetRef: "workflows/nightly",
      detail: { reason: "non_zero_exit", exitCode: 3 },
    });
    expect(result.runs[0].detail).toBeNull();
    expect((await out(activity.taskHistory({ taskId: "tasks/a" }))).runs[0]).toMatchObject({
      trigger: "schedule",
      bundle: "stash",
    });
    expect((await out(activity.taskHistory({ taskId: "tasks/b" }))).runs[0].bundle).toBeNull();
    // A run's own start as both ends of the window reads that run, however many started after it.
    const [first, last] = (await out(activity.taskHistory({ taskId: "tasks/a", since: "90d" }))).runs;
    expect(last.startedAt < first.startedAt).toBe(true);
    const one = await out(activity.taskHistory({ taskId: "tasks/a", since: last.startedAt, until: last.startedAt }));
    expect(one.runs.map((run: { startedAt: string }) => run.startedAt)).toEqual([last.startedAt]);
    await expectUsage(() => activity.taskHistory({ taskId: "tasks/a", since: "1d", until: "2d" }));
    await expectUsage(() => activity.taskRuns({ since: "not-a-date" }));
    expect(dbSnapshot(getStateDbPath())).toBe(before);
  });

  test("taskRuns and taskHistory: an active run whose process is gone is interrupted, as akm task history says", async () => {
    await seed();
    const db = openStateDatabase();
    const startedAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
    try {
      upsertTaskHistory(db, {
        task_id: "tasks/gone",
        status: "active",
        started_at: startedAt,
        completed_at: null,
        failed_at: null,
        log_path: null,
        target_kind: "command",
        target_ref: null,
        metadata_json: JSON.stringify({
          metadataVersion: 2,
          durationMs: 0,
          owner: { pid: 2 ** 22 + 1, host: os.hostname() },
        }),
      });
    } finally {
      db.close();
    }
    expect((await out(activity.taskRuns())).runs[0]).toMatchObject({ taskId: "tasks/gone", status: "interrupted" });
    expect((await out(activity.taskHistory({ taskId: "tasks/gone" }))).runs[0].status).toBe("interrupted");
  });

  test("improveRuns: every run of the window, newest first, with the reason of one that did not succeed", async () => {
    await seed();
    const db = openStateDatabase();
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const add = (id: string, minutes: number, ok: boolean, result: object) =>
      recordImproveRun(db, {
        id,
        startedAt: ago(minutes),
        completedAt: ago(minutes - 1),
        bundleId: stateBundleId(ctx.storage.stashDir),
        dryRun: false,
        strategy: "default",
        scopeMode: "all",
        scopeValue: null,
        guidance: null,
        ok,
        result: { schemaVersion: 2, ok, dryRun: false, plannedRefs: [], ...result } as never,
      });
    const wrote = { ref: "memory:a", mode: "reflect", result: { ok: true } };
    try {
      for (let i = 0; i < 12; i++) add(`many-${i}`, 100 + i, true, { actions: i ? [] : [wrote, wrote] });
      add("stopped", 60, false, { terminated: { reason: "SIGTERM", at: ago(59), errorMessage: "stopped" } });
      add("refused", 50, false, {
        actions: [{ ref: "memory:a", mode: "reflect-failed", result: { ok: false, error: "model timed out" } }],
      });
      add("old", 60 * 24 * 40, true, {});
    } finally {
      db.close();
    }
    const before = dbSnapshot(getStateDbPath());
    const { runs } = await out(activity.improveRuns({ since: "2h" }));
    const mine = runs.filter((run: { id: string }) => run.id !== "run-1");
    expect(mine).toHaveLength(14);
    expect(mine[0]).toMatchObject({ id: "refused", ok: false, terminated: false, error: "model timed out" });
    expect(mine[1]).toMatchObject({ id: "stopped", ok: false, terminated: true, error: "stopped" });
    expect(mine[2]).toMatchObject({ id: "many-0", ok: true, durationMs: 60_000, terminated: false, error: null });
    expect(mine.slice(2, 4).map((run: { changes: number }) => run.changes)).toEqual([2, 0]);
    await expectUsage(() => activity.improveRuns({ since: "not-a-date" }));
    expect(dbSnapshot(getStateDbPath())).toBe(before);
  });

  test("events: the window's rows from every source, oldest first, with the agent when recorded", async () => {
    await seed();
    const db = openStateDatabase();
    const at = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000).toISOString().slice(0, 19).replace("T", " ");
    try {
      const insert = db.prepare(
        "INSERT INTO usage_events (event_type, query, entry_ref, signal, metadata, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      insert.run(
        "show",
        null,
        "stash//knowledge/guide",
        null,
        JSON.stringify({ agent: { harness: "claude", session: "s-1" } }),
        "user",
        at(3),
      );
      insert.run("search", "deploy", null, null, JSON.stringify({ resultCount: 0 }), "improve", at(2));
    } finally {
      db.close();
    }
    const result = await out(activity.events({ since: "1h" }));
    // Oldest first: the two rows above come before the ones the seed wrote just now.
    const mine = result.events.slice(0, 2);
    expect(mine).toEqual([
      expect.objectContaining({
        eventType: "show",
        ref: "stash//knowledge/guide",
        source: "user",
        byPerson: true,
        agent: { harness: "claude", session: "s-1" },
      }),
      expect.objectContaining({
        eventType: "search",
        query: "deploy",
        source: "improve",
        byPerson: false,
        resultCount: 0,
      }),
    ]);
    expect(mine[1].agent).toBeUndefined();
    await expectUsage(() => activity.events({ since: "1h", until: "2000-01-01T00:00:00Z" }));
  });

  test("events and taskRuns keep the newest rows past the 20,000 cap and say they were cut", async () => {
    await seed();
    const db = openStateDatabase();
    const total = 20_005;
    try {
      const insert = db.prepare(
        "INSERT INTO usage_events (event_type, query, entry_ref, signal, metadata, source, created_at) VALUES ('search', ?, NULL, NULL, '{}', 'user', ?)",
      );
      const task = db.prepare(
        "INSERT INTO task_history (task_id, status, started_at, completed_at, target_kind, target_ref, metadata_json) VALUES ('tasks/x', 'completed', ?, ?, NULL, NULL, '{}')",
      );
      db.transaction(() => {
        for (let i = 0; i < total; i++) {
          // Second-resolution, one row per second ending a minute ago; query numbers them oldest = 0.
          const at = new Date(Date.now() - 60_000 - (total - i) * 1000).toISOString();
          insert.run(`q${i}`, at.slice(0, 19).replace("T", " "));
          task.run(at, at);
        }
      })();
    } finally {
      db.close();
    }
    const events = await out(activity.events({ since: "30d" }));
    expect(events.truncated).toBe(true);
    expect(events.events).toHaveLength(20_000);
    const queries = events.events
      .map((e: { query?: string }) => e.query)
      .filter((q: string | undefined) => q?.startsWith("q"));
    expect(queries).toContain(`q${total - 1}`);
    expect(queries).not.toContain("q0");
    const runs = await out(activity.taskRuns({ since: "30d" }));
    expect(runs.truncated).toBe(true);
    expect(runs.runs).toHaveLength(20_000);
    expect(runs.runs[0].startedAt > runs.runs[19_999].startedAt).toBe(true);
  }, 60_000);

  test("workflowRuns and workflowRun: the run list, and one run's steps, units and attempts", async () => {
    await seed();
    const runId = "55555555-5555-4555-8555-555555555555";
    const now = new Date().toISOString();
    const db = openStateDatabase();
    try {
      db.prepare(
        `INSERT INTO workflow_runs (id, workflow_ref, scope_key, workflow_entry_id, workflow_title, status, params_json,
           current_step_id, created_at, updated_at, agent_harness, agent_session_id)
         VALUES (?, 'workflows/demo', 'dir:v1:demo', NULL, 'Demo', 'active', '{"token":"x"}', 'work', ?, ?, 'claude', 's-9')`,
      ).run(runId, now, now);
    } finally {
      db.close();
    }
    await withWorkflowRunsRepo((repo) => {
      const reserve = () =>
        repo.reserveUnitAttempt({
          runId,
          unitId: "work:one",
          stepId: "work",
          nodeId: "work.unit",
          parentUnitId: null,
          phase: "unit",
          runner: "agent",
          engine: null,
          model: "deep",
          inputHash: "hash",
          now,
        }).attempt;
      const first = reserve();
      repo.finishUnitAttempt({
        runId,
        unitId: first.unit_id,
        attempt: first.attempt,
        dispatchId: first.dispatch_id,
        status: "failed",
        resultJson: JSON.stringify("timed out"),
        tokens: 3,
        failureReason: "timeout",
        sessionId: null,
        finishedAt: now,
      });
    });
    const list = await out(activity.workflowRuns({ since: "7d" }));
    expect(list.runs).toEqual([
      expect.objectContaining({
        id: runId,
        workflowRef: "workflows/demo",
        title: "Demo",
        status: "active",
        failureReason: null,
        harness: "claude",
        session: "s-9",
      }),
    ]);
    // Once the run has failed, the list says why, as its page does.
    const failed = openStateDatabase();
    failed.prepare("UPDATE workflow_runs SET status = 'failed' WHERE id = ?").run(runId);
    failed.close();
    expect((await out(activity.workflowRuns({ since: "7d" }))).runs[0]).toMatchObject({
      status: "failed",
      failureReason: "timeout",
    });
    const trace = await out(activity.workflowRun({ id: runId }));
    expect(trace.run.id).toBe(runId);
    expect(trace.run.params).toBeUndefined();
    expect(trace.units).toEqual([
      expect.objectContaining({
        unitId: "work:one",
        stepId: "work",
        status: "failed",
        failureReason: "timeout",
        attempts: [expect.objectContaining({ attempt: 1, status: "failed", tokens: 3, failureReason: "timeout" })],
      }),
    ]);
    await expectUsage(() => activity.workflowRun({ id: " " }));
  });

  test("workflow reads never create or migrate state.db: absent is empty, behind on migrations is untouched", async () => {
    const file = getStateDbPath();
    fs.rmSync(file, { force: true });
    expect(await out(activity.workflowRuns())).toMatchObject({ available: true, runs: [] });
    expect(await out(activity.taskRuns())).toMatchObject({ available: true, runs: [] });
    expect(await out(activity.improveRuns())).toMatchObject({ available: true, runs: [] });
    await expectAkmError(() => activity.workflowRun({ id: "any" }), { kind: "not-found", code: "WORKFLOW_NOT_FOUND" });
    expect(fs.existsSync(file)).toBe(false);
    // A database no migration has run on yet: read as unavailable, left exactly as it was.
    fs.mkdirSync(path.dirname(file), { recursive: true });
    new Database(file).close();
    const before = fs.readFileSync(file);
    expect(await out(activity.workflowRuns())).toMatchObject({ available: false, reason: "needs-migration", runs: [] });
    expect(await out(activity.taskRuns())).toMatchObject({ available: false, reason: "needs-migration", runs: [] });
    await expectAkmError(() => activity.workflowRun({ id: "any" }), { kind: "not-found" });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });
});
