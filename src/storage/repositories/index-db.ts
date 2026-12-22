// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { getDbPath } from "../../core/paths";
import { type Database, openDatabase } from "../database";
import { resolveStorageLocations } from "../locations";
import { withManagedDb } from "../managed-db";
import { openExistingDatabase, openReadonlyIndexOrRefuse } from "./index-connection";
import { getEntryCountByType } from "./index-entries-repository";

/**
 * Busy-timeout (ms) for read-path telemetry writers. Small on purpose: a
 * usage-event insert contending with a running build should be dropped,
 * not waited on for the default 30s.
 */
export const TELEMETRY_BUSY_TIMEOUT_MS = 250;

export interface WithIndexDbOptions {
  /**
   * Open the index read-only (the workspace): a read-write connection can checkpoint the WAL into the main file on
   * close, which changes the file even when nothing was written.
   */
  readOnly?: boolean;
  /**
   * Override the connection's `busy_timeout` (the standard pragmas set 30s).
   * Read-path TELEMETRY writers pass a small value (e.g. 250) so a usage-event
   * insert can never stall a `search`/`show`/`curate` command behind a
   * build holding the write lock — under contention the write is
   * skipped (fire-and-forget) instead of waited for.
   */
  busyTimeoutMs?: number;
}

/**
 * Scoped-resource (loan pattern) helper for the index database (`index.db`).
 *
 * This is the `index.db` twin of the state.db loan helpers ({@link
 * ../state-db withStateDb} / {@link ./workflow-runs-repository
 * withWorkflowRunsRepo}): it opens the index
 * database bound to {@link StorageLocations.indexDb}, runs `fn` against the live
 * {@link Database}, and closes the connection exactly once when `fn` returns —
 * even if `fn` throws. Callers do not hand-roll `open / try / finally / close`
 * around `index.db`: the connection is always opened and closed here.
 *
 * ## Connection-lifetime contract
 *
 * `fn` MUST fully materialise any result set (`.all()` / `.get()` into plain
 * values or array copies) and return plain values BEFORE it returns. It MUST
 * NOT return a live statement iterator or cursor across the scope boundary,
 * because the connection is closed the instant `fn` settles — a leaked cursor
 * would be read against a closed database.
 *
 * This helper is intentionally **synchronous**. The migrated call sites are
 * synchronous fire-and-forget telemetry writers; keeping the lifecycle sync
 * preserves their exact (non-deferred) timing — opening the DB, doing the work,
 * and closing it within the same tick, identical to the inline blocks it
 * replaces.
 *
 * @param fn Receives the open index database; must finish all DB work before returning.
 * @returns Whatever `fn` returns.
 */
export function withIndexDb<T>(fn: (db: Database) => T, opts?: WithIndexDbOptions): T {
  return withManagedDb(
    () => {
      const dbPath = resolveStorageLocations().indexDb;
      return opts?.readOnly ? openReadonlyIndexOrRefuse(dbPath) : openExistingDatabase(dbPath);
    },
    (db) => {
      if (opts?.busyTimeoutMs !== undefined) {
        db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs))}`);
      }
      return fn(db);
    },
  );
}

/** The usage report reads the existing index with a short lock wait. */
export function readIndexUsageCounts(): Record<string, number> {
  const db = openDatabase(getDbPath(), { readonly: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout=250; PRAGMA query_only=ON;");
    return getEntryCountByType(db);
  } finally {
    db.close();
  }
}
