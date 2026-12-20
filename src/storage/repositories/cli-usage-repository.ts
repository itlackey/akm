// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "../../core/paths";
import { type Database, openDatabase } from "../database";
import { withManagedDb } from "../managed-db";
import { applyStandardPragmas } from "../sqlite-pragmas";

const RETENTION_MS = 30 * 86400_000;
export function usagePath(): string {
  return path.join(getDataDir(), "metrics.db");
}
// The CLI usage tables share metrics.db with 0.11's rollup tables and its
// `schema_migrations` ledger, so they use their own `cli_usage_` names and a
// version in `cli_usage_meta` (never PRAGMA user_version or schema_migrations).
const USAGE_SCHEMA = 1;
export function openUsage(filename: string = usagePath()): Database {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = openDatabase(filename);
  try {
    // akm's journal mode (WAL), so concurrent invocations' commits do not wait on each other's reads; then
    // capture's own short wait, so a contended store never stalls a command.
    applyStandardPragmas(db, { dataDir: path.dirname(filename) });
    db.exec("PRAGMA busy_timeout=250;");
    db.exec(`
    CREATE TABLE IF NOT EXISTS cli_usage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cli_usage_invocations (id TEXT PRIMARY KEY, ts TEXT NOT NULL, aggregate_key TEXT NOT NULL, data TEXT NOT NULL, duration_ms INTEGER, exit_code INTEGER, category TEXT, asset_type TEXT, signal TEXT);
    CREATE INDEX IF NOT EXISTS cli_usage_invocations_ts ON cli_usage_invocations(ts);
    CREATE TABLE IF NOT EXISTS cli_usage_aggregates (key TEXT PRIMARY KEY, dimensions TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, cancelled INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0, max_duration_ms INTEGER NOT NULL DEFAULT 0, outcomes TEXT NOT NULL DEFAULT '{}');`);
    db.prepare("INSERT OR IGNORE INTO cli_usage_meta VALUES ('schema', ?)").run(String(USAGE_SCHEMA));
    const schema = Number(
      (db.prepare("SELECT value FROM cli_usage_meta WHERE key='schema'").get() as { value: string }).value,
    );
    if (schema > USAGE_SCHEMA) throw new Error("Newer usage schema");
    db.prepare("INSERT OR IGNORE INTO cli_usage_meta VALUES ('instance', ?)").run(randomUUID());
    db.prepare("INSERT OR IGNORE INTO cli_usage_meta VALUES ('collectionStart', ?)").run(new Date().toISOString());
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function readUsageMeta(db: Database, key: string): string | undefined {
  return (db.prepare("SELECT value FROM cli_usage_meta WHERE key=?").get(key) as { value: string } | undefined)?.value;
}

/** Record the redacted invocation and its aggregate together. */
export function recordUsageAttempt(
  filename: string,
  describe: (instance: string) => {
    id: string;
    ts: string;
    dimensions: Record<string, unknown>;
    data: Record<string, unknown>;
  },
): { key: string; dimensions: Record<string, unknown>; data: Record<string, unknown> } {
  return withManagedDb(
    () => openUsage(filename),
    (db) => {
      const instance = (db.prepare("SELECT value FROM cli_usage_meta WHERE key='instance'").get() as { value: string })
        .value;
      const { id, ts, dimensions, data } = describe(instance);
      const key = JSON.stringify(dimensions);
      db.transaction(() => {
        db.prepare("INSERT INTO cli_usage_invocations(id,ts,aggregate_key,data) VALUES (?,?,?,?)").run(
          id,
          ts,
          key,
          JSON.stringify(data),
        );
        incrementAttempts(db, key);
        db.prepare("DELETE FROM cli_usage_invocations WHERE ts < ?").run(
          new Date(Date.parse(ts) - RETENTION_MS).toISOString(),
        );
      })();
      return { key, dimensions, data };
    },
  );
}

function incrementAttempts(db: Database, key: string): void {
  db.prepare(
    "INSERT INTO cli_usage_aggregates(key,dimensions,attempts) VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1",
  ).run(key, key);
}

interface UsageCheckpoint {
  nextKey: string;
  data: string;
  assetType: string;
}

function applyUsageCheckpoint(db: Database, id: string, key: string, checkpoint: UsageCheckpoint): string {
  const updated = db
    .prepare("UPDATE cli_usage_invocations SET aggregate_key=?,data=?,asset_type=? WHERE id=? AND category IS NULL")
    .run(checkpoint.nextKey, checkpoint.data, checkpoint.assetType, id);
  if (updated.changes && checkpoint.nextKey !== key) {
    db.prepare("UPDATE cli_usage_aggregates SET attempts=attempts-1 WHERE key=?").run(key);
    db.prepare("DELETE FROM cli_usage_aggregates WHERE key=? AND attempts=0 AND completed=0").run(key);
    incrementAttempts(db, checkpoint.nextKey);
  }
  return checkpoint.nextKey;
}

/** Move the pending invocation and its aggregate count together. */
export function checkpointUsage(filename: string, id: string, key: string, checkpoint: UsageCheckpoint): string {
  return withManagedDb(
    () => openUsage(filename),
    (db) => db.transaction(() => applyUsageCheckpoint(db, id, key, checkpoint))(),
  );
}

/** Retry the checkpoint and record the invocation's final outcome in one transaction. */
export function completeUsage(
  filename: string,
  row: {
    id: string;
    key: string;
    duration: number;
    exitCode: number;
    category: string;
    assetType: string | null;
    signal: string | null;
    errorPatch: string;
    failed: number;
    outcome: string;
  },
  checkpoint: UsageCheckpoint | undefined,
): void {
  withManagedDb(
    () => openUsage(filename),
    (db) => {
      db.transaction(() => {
        const key = checkpoint ? applyUsageCheckpoint(db, row.id, row.key, checkpoint) : row.key;
        const updated = db
          .prepare(
            "UPDATE cli_usage_invocations SET duration_ms=?,exit_code=?,category=?,asset_type=?,signal=?,data=json_patch(data,?) WHERE id=? AND category IS NULL",
          )
          .run(row.duration, row.exitCode, row.category, row.assetType, row.signal, row.errorPatch, row.id);
        if (!updated.changes) return;
        const aggregate = db.prepare("SELECT outcomes FROM cli_usage_aggregates WHERE key=?").get(key) as {
          outcomes: string;
        };
        const outcomes = JSON.parse(aggregate.outcomes) as Record<string, number>;
        outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + 1;
        db.prepare(
          "UPDATE cli_usage_aggregates SET completed=completed+1, failures=failures+?,cancelled=cancelled+?,duration_ms=duration_ms+?,max_duration_ms=MAX(max_duration_ms,?),outcomes=? WHERE key=?",
        ).run(row.failed, row.signal ? 1 : 0, row.duration, row.duration, JSON.stringify(outcomes), key);
      })();
    },
  );
}

/**
 * Why the usage store cannot be read, or `undefined` when it is absent or readable. A store that cannot be opened
 * stops collection silently (capture is fail-open), so `akm doctor` reports it.
 */
export function usageStoreProblem(): string | undefined {
  // asset-io: state usage log
  if (!fs.existsSync(usagePath())) return undefined;
  let db: Database | undefined;
  try {
    db = openDatabase(usagePath(), { readonly: true, create: false });
    db.exec("PRAGMA busy_timeout=250; PRAGMA query_only=ON;");
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cli_usage_meta'").get()) return undefined;
    for (const table of ["cli_usage_meta", "cli_usage_invocations", "cli_usage_aggregates"]) {
      db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get();
    }
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    db?.close();
  }
}

export interface UsageFilter {
  since?: string;
  until?: string;
  version?: string;
  source?: string;
  /** Skip the retained per-invocation rows and read the durable aggregates only. */
  aggregatesOnly?: boolean;
}
export function readUsage(filter: UsageFilter = {}) {
  const gaps = [
    "Before collectionStart is unmeasured; direct SDK calls and failures before the CLI module loads are not observed.",
    "SIGKILL, runtime crashes and power loss cannot be finalized; pending attempts are not successes.",
    "Unavailable storage can prevent recording an attempt; the number of completely unrecorded attempts is unknown.",
    "Aggregates use UTC days; window filters select whole days. Details expire after 30 days; aggregates are retained.",
  ];
  const empty = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    kind: "cli-usage",
    collectionStart: null as string | null,
    filters: filter,
    retentionDays: 30,
    gaps,
    aggregates: [] as Record<string, unknown>[],
    details: [] as Record<string, unknown>[],
    /**
     * The daily usage report's own rows (src/cli/usage-report.ts), per surface: `last_day` (the day it last tried),
     * `through` (the last day whose counts the server accepted), `last_outcome` and `last_detail`.
     */
    report: {} as Record<string, Record<string, string>>,
  };
  // asset-io: state usage log
  if (!fs.existsSync(usagePath())) {
    gaps.push("Usage storage is absent: this is unmeasured, not zero usage.");
    return empty;
  }
  let db: Database | undefined;
  try {
    db = openDatabase(usagePath(), { readonly: true, create: false });
    db.exec("PRAGMA busy_timeout=250; PRAGMA query_only=ON;");
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cli_usage_meta'").get()) {
      // A metrics.db written by 0.11 before any CLI usage was captured.
      gaps.push("Usage storage is absent: this is unmeasured, not zero usage.");
      return empty;
    }
    const schema = Number(
      (db.prepare("SELECT value FROM cli_usage_meta WHERE key='schema'").get() as { value: string } | undefined)
        ?.value ?? 1,
    );
    if (schema > USAGE_SCHEMA) {
      gaps.push("Usage storage was written by a newer release; upgrade akm to read it.");
      return empty;
    }
    empty.collectionStart =
      (
        db.prepare("SELECT value FROM cli_usage_meta WHERE key='collectionStart'").get() as
          | { value: string }
          | undefined
      )?.value ?? null;
    for (const { key, value } of db
      .prepare("SELECT key,value FROM cli_usage_meta WHERE key LIKE 'report.%' ORDER BY key")
      .all() as Array<{ key: string; value: string }>) {
      const [, surface, field] = key.split(".");
      if (!surface || !field) continue;
      empty.report[surface] ??= {};
      empty.report[surface][field] = value;
    }
    const selected = (dimensions: Record<string, unknown>) =>
      (!filter.since || String(dimensions.day) >= filter.since.slice(0, 10)) &&
      (!filter.until || String(dimensions.day) <= filter.until.slice(0, 10)) &&
      (!filter.version || dimensions.version === filter.version) &&
      (!filter.source || dimensions.source === filter.source);
    // The instance id leaves this store only as the daily usage report's install id (src/cli/usage-report.ts): no
    // command prints it, so what is read here carries it nowhere: not in a row, and not in an aggregate's key.
    for (const row of db.prepare("SELECT * FROM cli_usage_aggregates ORDER BY key").all() as Array<
      Record<string, unknown>
    >) {
      const { instance: _instance, ...dimensions } = JSON.parse(String(row.dimensions)) as Record<string, unknown>;
      if (selected(dimensions))
        empty.aggregates.push({
          ...row,
          key: JSON.stringify(dimensions),
          dimensions,
          outcomes: JSON.parse(String(row.outcomes)),
          unfinished: Number(row.attempts) - Number(row.completed),
        });
    }
    const detailRows = filter.aggregatesOnly
      ? []
      : db.prepare("SELECT * FROM cli_usage_invocations ORDER BY ts,id").all();
    for (const row of detailRows as Array<Record<string, unknown>>) {
      const { instance: _instance, ...data } = JSON.parse(String(row.data)) as Record<string, unknown>;
      if (selected({ ...data, day: String(data.ts).slice(0, 10) }))
        empty.details.push({
          ...data,
          durationMs: row.duration_ms,
          exitCode: row.exit_code,
          category: row.category ?? "unfinished",
          assetType: row.asset_type,
          signal: row.signal,
        });
    }
  } catch {
    gaps.push("Usage storage could not be read; counts are unavailable.");
  } finally {
    db?.close();
  }
  return empty;
}

export type ReportSurface = "cli" | "desktop";

/** Set a meta row only forward: a day that is not later than the stored one changes nothing. */
const SET_LATER =
  "INSERT INTO cli_usage_meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE cli_usage_meta.value < excluded.value";

/**
 * Take today's attempt for `surface` (`report.<surface>.last_day`): true for exactly one caller per UTC day, across
 * concurrent processes (one atomic upsert). A store created today claims nothing, so a fresh install or sandbox
 * reports from its next UTC day. Returns the last day whose counts the server accepted (`report.<surface>.through`;
 * undefined before the first accepted report), the day collection started, and the install id: the store's
 * `instance`, a random UUID made with the store and derived from nothing on the machine.
 */
export function claimUsageReportDay(
  surface: ReportSurface,
  today: string,
): { through: string | undefined; started: string; install: string } | undefined {
  const db = openUsage();
  try {
    const meta = (key: string) => readUsageMeta(db, key);
    const started = meta("collectionStart");
    if (started === undefined || started.slice(0, 10) >= today) return undefined;
    const key = `report.${surface}.last_day`;
    const last = meta(key);
    // Already tried today (every command after the first): a read only, no write lock on the shared store.
    if (last !== undefined && last >= today) return undefined;
    if (!db.prepare(SET_LATER).run(key, today).changes) return undefined;
    return {
      through: meta(`report.${surface}.through`),
      started: started.slice(0, 10),
      install: meta("instance") as string,
    };
  } finally {
    db.close();
  }
}

export type SendOutcome = { outcome: "sent" | "rejected" | "failed"; detail: string };

/**
 * Keep what this attempt came to, for `akm doctor metrics usage`, and on an accepted report the last day its counts
 * reach, so the next report starts after it. A failed send leaves that day where it was: the next day's
 * report counts the days this one missed.
 */
export function recordUsageReport(surface: ReportSurface, outcome: SendOutcome, through: string | undefined) {
  const db = openUsage();
  try {
    const set = db.prepare(
      "INSERT INTO cli_usage_meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    );
    set.run(`report.${surface}.last_outcome`, outcome.outcome);
    set.run(`report.${surface}.last_detail`, outcome.detail);
    if (through !== undefined) db.prepare(SET_LATER).run(`report.${surface}.through`, through);
  } finally {
    db.close();
  }
}
