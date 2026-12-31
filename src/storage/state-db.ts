// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * state.db — Durable SQLite database for non-regenerable akm state.
 *
 * This module OWNS the state database's shared infrastructure: path
 * resolution, the open/loan wrappers and schema introspection. The
 * table-specific query helpers live by domain in
 * `src/storage/repositories/*-repository.ts` (events, proposals, task-history,
 * improve-runs, improve-ledger, extract-sessions, embeddings); the
 * migration registry lives in `./state/migrations` and the runner in
 * `storage/sqlite-migrations`. The `BEGIN IMMEDIATE` helpers are
 * re-exported from `storage/sqlite-transaction`.
 *
 * ## Why a separate database from index.db
 *
 * index.db is a derived cache built by an idempotent baseline schema; it is fully
 * regenerable from the stash on disk, so a corrupt index is recovered by deleting
 * it and re-running `akm index`. Events, proposals, task history, workflow runs
 * and improve-pipeline ledgers are NON-REGENERABLE — losing them is data loss.
 * They live in a database whose released migration ledger is append-only.
 *
 * ## Open sequence
 *
 * {@link openStateDatabase} opens ONE connection: mkdir the parent, open, apply
 * the standard pragmas (`busy_timeout` 30 s first, `journal_mode` WAL with the
 * network-filesystem fallback, `foreign_keys` ON — `storage/sqlite-pragmas`),
 * read the `schema_migrations` ledger on that connection, and run every
 * migration not yet applied inside one `BEGIN IMMEDIATE` transaction. A
 * missing, empty or table-less file is simply a fresh database and gets the
 * whole registry (the baseline schema, then the migrations after it). A ledger
 * shorter than the baseline was written by an akm below the migration floor and
 * is refused with the floor's remedy before anything is changed
 * ({@link assertStateLedger}). A ledger carrying ids this akm does not know was
 * written by a newer akm: the open continues with the schema this version knows
 * and warns once ({@link warnNewerStateLedger}): migrations only add tables and
 * columns (`tests/contracts/state-migrations-only-add.test.ts`), so that schema
 * is still there. Before `031-bundle-id-columns`, the one migration that took a
 * column away (akm 0.10.261130 and older cannot read past it), runs against an
 * existing database, the database is copied beside itself to
 * `state.db.pre-031-bundle-id-columns.bak` with `VACUUM INTO` — a plain sibling
 * copy the operator can open, nothing more. A ledger that DIVERGES from this akm's
 * registry is refused (`assertMigrationLedger`). Every open then rewrites a row that
 * still names its bundle by root (rows migration 031 carried over) to the
 * bundle's id, once a config can be read (`convertPathBundleIds`).
 *
 * ## Schema design: indexed columns vs. metadata_json
 *
 * Each table holds only the columns needed for indexed queries as first-class
 * columns. All other fields live in a `metadata_json TEXT` column (a JSON
 * object), so new fields can be appended without touching the DDL.
 *
 * ## WAL mode and writer contention
 *
 * WAL lets readers proceed while a writer is active and replays after a crash;
 * CLI commands are almost always single-writer. Writer contention that
 * outlasts every `BEGIN IMMEDIATE` retry surfaces as
 * `TransientError("STATE_DB_CONTENDED")`, exit 75 (#948) — the one place that
 * mapping lives is `storage/sqlite-transaction`.
 *
 * @module state-db
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigError, rethrowIfTestIsolationError } from "../core/errors";
import { belowFloorRemedy, MIGRATION_FLOOR } from "../core/migration-floor";
import { getDataDir } from "../core/paths";
import { warnOnce } from "../core/warn";
import { pkgVersion } from "../version";
import { type Database, openDatabase, type SqlValue } from "./database";
import { openForReading, openManagedDatabase, withManagedDb } from "./managed-db";
import {
  assertMigrationLedger,
  type Migration,
  type MigrationLedgerState,
  migrationLedgerExists,
  runMigrations,
} from "./sqlite-migrations";
import { applyReadonlyPragmas } from "./sqlite-pragmas";
import { convertPathBundleIds, pathBundleMoves } from "./state/bundle-id-conversion";
import { STATE_MIGRATIONS } from "./state/migrations";

export {
  beginImmediateTransaction,
  isSqliteContentionError,
  withImmediateTransaction,
} from "./sqlite-transaction";

// ── Path helper ──────────────────────────────────────────────────────────────

/**
 * Default path: `<dataDir>/state.db`.
 * Respects the same `AKM_DATA_DIR` / XDG_DATA_HOME env-isolation as `getDbPath()` so
 * cooperating processes sharing a data root automatically share the same
 * state database.
 */
export function getStateDbPath(): string {
  return path.join(getDataDir(), "state.db");
}

// ── Database open ────────────────────────────────────────────────────────────

/**
 * Tell the operator once when state.db was migrated by a newer akm than the
 * one running. The open proceeds: every migration this binary knows is already
 * applied, so it reads and writes the tables it knows. Commands that depend on
 * something a later migration changed may still report less than the truth,
 * which is why this is said out loud rather than swallowed.
 */
function warnNewerStateLedger(ledger: MigrationLedgerState): void {
  if (ledger.status !== "newer") return;
  warnOnce(
    "state-db-newer-ledger",
    `[state.db] This akm (v${pkgVersion}) is older than the state database: ${ledger.detail}. ` +
      "Continuing with the schema this version knows; upgrade akm if its output looks incomplete.",
  );
}

/**
 * Copy the database beside itself before the first pending migration that
 * drops schema runs. `VACUUM INTO` writes one consistent standalone file
 * (committed WAL content included — a raw file copy would miss it) through
 * the same connection, into a temporary name that is renamed over the final
 * one only once the copy is complete, so a crash never leaves a half-written
 * `.bak` behind. Returns the copy's path, or undefined when nothing pending
 * is destructive.
 */
function backupBeforeDestructiveMigration(
  db: Database,
  dbPath: string,
  pending: readonly Migration[],
): string | undefined {
  const destructive = pending.find((migration) => migration.id === "031-bundle-id-columns");
  if (!destructive) return undefined;
  const backupPath = `${dbPath}.pre-${destructive.id}.bak`;
  const partialPath = `${backupPath}.tmp`;
  fs.rmSync(partialPath, { force: true });
  db.prepare("VACUUM INTO ?").run(partialPath);
  fs.renameSync(partialPath, backupPath);
  return backupPath;
}

/** What one open did to the ledger: the migrations it applied and the pre-migration copy it took. */
export interface StateDatabaseMigrationReport {
  applied: string[];
  backupPath?: string;
}

/**
 * {@link assertMigrationLedger}, and refuse a ledger below the migration floor: the migrations it lacks are part of
 * the baseline now, which only a fresh database runs.
 */
function assertStateLedger(db: Database, dbPath: string): MigrationLedgerState {
  const ledger = assertMigrationLedger(db, STATE_MIGRATIONS);
  const applied = ledger.migrationIds.length;
  if (applied > 0 && applied < MIGRATION_FLOOR.stateLedgerLength) {
    throw new ConfigError(belowFloorRemedy(`The state database ${dbPath}`), "INVALID_CONFIG_FILE");
  }
  return ledger;
}

/** Read the ledger, refuse one below the floor, warn on a newer one, back up before destructive DDL, then run what is pending. */
function migrateStateDatabase(db: Database, dbPath: string): StateDatabaseMigrationReport {
  const ledger = assertStateLedger(db, dbPath);
  warnNewerStateLedger(ledger);
  const pending = STATE_MIGRATIONS.slice(ledger.migrationIds.length);
  if (pending.length === 0) {
    convertPathBundleIds(db);
    return { applied: [] };
  }
  // A database with no applied migration holds nothing akm wrote: a fresh
  // file, `:memory:`, or an empty file left by an interrupted first open.
  const fresh = ledger.migrationIds.length === 0;
  const backupPath = fresh ? undefined : backupBeforeDestructiveMigration(db, dbPath, pending);
  const applied = runMigrations(db, STATE_MIGRATIONS);
  convertPathBundleIds(db);
  return backupPath ? { applied, backupPath } : { applied };
}

/** SQLite refused the file as a database, or found its pages damaged or missing: garbage, zero-filled, truncated. */
export function isStateDbCorruption(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === "SQLITE_NOTADB" || code === "SQLITE_CORRUPT" || code === "SQLITE_IOERR_SHORT_READ") return true;
  return /not a database|disk image is malformed|SQLITE_CORRUPT/i.test(
    error instanceof Error ? error.message : String(error),
  );
}

/**
 * The one error every state.db reader raises for a damaged file. state.db holds
 * what akm cannot regenerate, so a damaged file is never "no rows": it is a
 * configuration error (exit 78) that names the file. Other errors pass through.
 */
export function classifyStateDbError(error: unknown, dbPath: string): unknown {
  if (error instanceof ConfigError || !isStateDbCorruption(error)) return error;
  return damagedStateDbError(dbPath, error instanceof Error ? error.message : String(error));
}

export function damagedStateDbError(dbPath: string, detail: string): ConfigError {
  return new ConfigError(
    `state.db at ${dbPath} is damaged (${detail}).`,
    "INVALID_CONFIG_FILE",
    "state.db holds non-regenerable state. Back it up, then recover it with " +
      '`sqlite3 -readonly state.db ".recover" | sqlite3 state.new.db`, or restore a copy; if nothing can be recovered, move it aside and the next akm command creates a new one.',
  );
}

function openAndMigrate(dbPath: string): StateDatabaseMigrationReport & { db: Database } {
  let report: StateDatabaseMigrationReport = { applied: [] };
  try {
    const db = openManagedDatabase({
      path: dbPath,
      pragmas: { dataDir: path.dirname(dbPath) },
      init: (handle) => {
        report = migrateStateDatabase(handle, dbPath);
      },
    });
    return { db, ...report };
  } catch (error) {
    throw classifyStateDbError(error, dbPath);
  }
}

/**
 * Open (and initialise / migrate) the state database on one connection — see
 * the module header for the sequence.
 *
 * @param dbPath - Override the database file path. Pass a tmpdir path (or
 *   `:memory:`) in tests to avoid touching the real user data dir.
 */
export function openStateDatabase(dbPath: string = getStateDbPath()): Database {
  return openAndMigrate(dbPath).db;
}

/** {@link openStateDatabase}, also reporting which migrations this open applied (`akm health`). */
export function openStateDatabaseWithReport(
  dbPath: string = getStateDbPath(),
): StateDatabaseMigrationReport & { db: Database } {
  return openAndMigrate(dbPath);
}

/**
 * state.db for a read that may not write (a dry run, `akm doctor --read-only`), as the next writing open would leave it:
 * the file itself ({@link openForReading}), unless that open has a change to make first, a pending migration or a row
 * filed under the directory of a bundle that is configured by now. Then the change is made in a temporary copy, so the
 * repositories read the columns and bundle names they are written for; closing the handle removes the copy, so a run
 * opens state.db once and passes the handle on. Undefined when there is no state.db.
 */
export function openStateForReading(dbPath: string = getStateDbPath()): Database | undefined {
  if (!fs.statSync(dbPath, { throwIfNoEntry: false })) return undefined;
  const db = openForReading(dbPath);
  if (!changesOnOpen(db, dbPath)) return db;
  try {
    return openMigratedCopy(db);
  } finally {
    db.close();
  }
}

/** Whether a writing open changes the file first: a migration is pending, or a row's directory has a bundle by now. */
function changesOnOpen(db: Database, dbPath: string): boolean {
  try {
    return pendingMigrations(db, dbPath).length > 0 || pathBundleMoves(db).length > 0;
  } catch (error) {
    // Read what the file holds: a ledger this akm refuses fails the real open with its own message.
    rethrowIfTestIsolationError(error);
    return false;
  }
}

/** The database `source` reads, copied to a temporary directory and brought forward there. The copy goes when it is closed, or with the process. */
function openMigratedCopy(source: Database): Database {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "akm-state-copy-"));
  const file = path.join(dir, "state.db");
  let close = (): void => {};
  const discard = (): void => {
    process.removeListener("exit", discard);
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  process.once("exit", discard);
  try {
    // One consistent file, committed WAL content included, whoever else is writing. It only reads `source`, but SQLite
    // counts it as a write.
    source.exec("PRAGMA query_only = OFF");
    source.prepare("VACUUM INTO ?").run(file);
    const copy = openDatabase(file);
    close = copy.close.bind(copy);
    copy.close = discard;
    runMigrations(copy, STATE_MIGRATIONS);
    convertPathBundleIds(copy);
    return copy;
  } catch (error) {
    discard();
    throw error;
  }
}

/**
 * Read-only: the state migration IDs the running akm would apply to `dbPath`,
 * in ledger order. Empty when the database is missing, current, or was
 * migrated by a newer akm. Never applies anything. A ledger that diverges from
 * this akm's registry, or is below the migration floor, throws the same refusal the open does.
 */
export function listPendingStateMigrations(dbPath: string = getStateDbPath()): string[] {
  if (!fs.existsSync(dbPath)) return [];
  const db = openDatabase(dbPath, { readonly: true, create: false });
  try {
    applyReadonlyPragmas(db);
    return pendingMigrations(db, dbPath);
  } finally {
    db.close();
  }
}

function pendingMigrations(db: Database, dbPath: string): string[] {
  const ledger = assertStateLedger(db, dbPath);
  return STATE_MIGRATIONS.slice(ledger.migrationIds.length).map((migration) => migration.id);
}

/**
 * Run `fn` against state.db through a handle that refuses writes, or return
 * `fallback` when it does not exist or is behind on migrations: Health reports
 * that state, and observational readers must not create or migrate it. Rows
 * filed under a directory a bundle is configured at by now are first re-filed
 * under the bundle, once and for good: one open that writes, as any command's.
 */
export function withReadonlyStateDb<T>(fn: (db: Database) => T, fallback: T): T {
  const dbPath = getStateDbPath();
  try {
    if (!fs.existsSync(dbPath)) return fallback;
    let db = openForReading(dbPath);
    try {
      if (pendingMigrations(db, dbPath).length > 0) return fallback;
      if (pathBundleMoves(db).length > 0) {
        db.close();
        openStateDatabase(dbPath).close();
        db = openForReading(dbPath);
      }
      return fn(db);
    } finally {
      db.close();
    }
  } catch (error) {
    throw classifyStateDbError(error, dbPath);
  }
}

export interface HistoricalStateUpgradeResult {
  /** Whether any pending migration was applied. */
  upgraded: boolean;
  /** The migration IDs this call applied, in ledger order; empty when current. */
  applied: string[];
  /** The `state.db.pre-<id>.bak` copy taken before a schema-dropping migration, when one ran. */
  safetyCopyPath?: string;
}

/**
 * Apply every pending state migration now and report what ran — the state
 * step of `akm migrate apply`. Any open does exactly the same work; this one
 * just says what happened. Missing and current databases are no-ops.
 */
export function upgradeHistoricalStateDatabase(dbPath: string = getStateDbPath()): HistoricalStateUpgradeResult {
  const pending = listPendingStateMigrations(dbPath);
  if (pending.length === 0) return { upgraded: false, applied: [] };
  const { db, backupPath } = openAndMigrate(dbPath);
  db.close();
  return backupPath
    ? { upgraded: true, applied: pending, safetyCopyPath: backupPath }
    : { upgraded: true, applied: pending };
}

/**
 * Run `fn` against state.db, owning the handle unless one is borrowed. The loan
 * helper for state.db, mirroring `withIndexDb` / `withWorkflowRunsRepo`. Pass
 * `{ borrowed: ctx?.db }` to reuse an already-open run-scoped handle rather than
 * opening + closing a fresh one — this replaces the hand-rolled
 * `ctx?.db ?? open()` + `ownsDb` flag + `finally`/close idiom at call sites.
 */
export function withStateDb<T>(fn: (db: Database) => T, opts?: { path?: string; borrowed?: Database }): T {
  return withManagedDb(() => openStateDatabase(opts?.path), fn, opts);
}

/**
 * Fire-and-forget telemetry write to state.db (usage_events' durable home).
 * Skips entirely when state.db does not exist yet (never fabricates an
 * un-migrated DB); otherwise opens it and lowers `busy_timeout` to a short
 * window so a contended state.db (e.g. a reindex finalize holding the write
 * lock) never stalls a hot path — mirrors `withIndexDb`'s
 * `TELEMETRY_BUSY_TIMEOUT_MS`. On a current database the open itself only
 * reads, so it does not wait behind a writer. Callers wrap this in their own
 * try/catch.
 */
export function withStateDbTelemetry(fn: (db: Database) => void, busyTimeoutMs = 250): void {
  if (!fs.existsSync(getStateDbPath())) return;
  const db = openStateDatabase();
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))}`);
    fn(db);
  } finally {
    db.close();
  }
}

// ── schema introspection ─────────────────────────────────────────────────────

/**
 * Return the subset of `names` that exist as TABLEs in this database, ordered
 * by name. Used by health's state-db-schema check to detect missing required
 * tables without leaking a `sqlite_master` query into command code.
 *
 * The `IN (...)` predicate is built from parameter placeholders so table names
 * are bound, never interpolated.
 *
 * Connection-lifetime rule: `.all()` materializes a plain array before
 * returning.
 */
export function listExistingTableNames(db: Database, names: readonly string[]): Array<{ name: string }> {
  if (names.length === 0) return [];
  const placeholders = names.map(() => "?").join(", ");
  return db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders}) ORDER BY name`)
    .all(...(names as SqlValue[])) as Array<{ name: string }>;
}

/** Read the migration ledger for the preflight check without running any migrations. */
export function stateLedgerLength(dbPath: string): number {
  if (!fs.existsSync(dbPath)) return 0;
  const db = openDatabase(dbPath, { readonly: true, create: false });
  try {
    applyReadonlyPragmas(db);
    if (!migrationLedgerExists(db)) return 0;
    return (db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count;
  } finally {
    db.close();
  }
}
