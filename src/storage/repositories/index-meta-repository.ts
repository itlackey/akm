// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `index.db` meta + per-directory index-state repository.
 *
 * Owns the raw SQL for `index_meta` (the key/value stamp table) and
 * `index_dir_state` (incremental-index bookkeeping). Lives in the storage
 * layer, not the indexer, so the storage layer owns these primitives.
 */

import type { Diagnostic } from "../../core/lint/diagnostic";
import type { Database } from "../database";
import type { IndexDirState } from "./index-entry-types";

// ── Meta helpers ────────────────────────────────────────────────────────────

export function getMeta(db: Database, key: string): string | undefined {
  const row = db.prepare("SELECT value FROM index_meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value;
}

export function setMeta(db: Database, key: string, value: string): void {
  db.prepare("INSERT OR REPLACE INTO index_meta (key, value) VALUES (?, ?)").run(key, value);
}

/**
 * Remove a meta key entirely.
 *
 * Distinct from writing an empty string: absence is what callers test for
 * (`getMeta(...) === undefined`), and it is what lets a value be re-derived —
 * clearing `embeddingDim` after a model change is how the vec table gets
 * rebuilt at the new width.
 */
export function deleteMeta(db: Database, key: string): void {
  db.prepare("DELETE FROM index_meta WHERE key = ?").run(key);
}

/** What `akm index` found wrong with a keyring's or vault's entries (`akm lint` reports it from here); undefined: never indexed. */
export function getStoreFindings(db: Database, bundleId: string): Diagnostic[] | undefined {
  const recorded = getMeta(db, `store-findings:${bundleId}`);
  return recorded === undefined ? undefined : (JSON.parse(recorded) as Diagnostic[]);
}

export function setStoreFindings(db: Database, bundleId: string, findings: readonly Diagnostic[]): void {
  setMeta(db, `store-findings:${bundleId}`, JSON.stringify(findings));
}

// ── Per-directory index state ───────────────────────────────────────────────

export function getIndexDirState(db: Database, dirPath: string): IndexDirState | undefined {
  const row = db
    .prepare(
      "SELECT dir_path, file_set_hash, file_mtime_max_ms, reason, updated_at, row_count, index_variant, file_stats FROM index_dir_state WHERE dir_path = ?",
    )
    .get(dirPath) as
    | {
        dir_path: string;
        file_set_hash: string;
        file_mtime_max_ms: number;
        reason: string;
        updated_at: string;
        row_count: number | null;
        index_variant: string | null;
        file_stats: string | null;
      }
    | undefined;
  if (!row) return undefined;
  return {
    dirPath: row.dir_path,
    fileSetHash: row.file_set_hash,
    fileMtimeMaxMs: row.file_mtime_max_ms,
    reason: row.reason,
    updatedAt: row.updated_at,
    rowCount: row.row_count ?? undefined,
    indexVariant: row.index_variant ?? undefined,
    fileStats: row.file_stats === null ? undefined : (JSON.parse(row.file_stats) as Record<string, string>),
  };
}

/** What filed the rows of each of `dirPaths` (`index_variant`), for those that have a row and a recorded variant. */
export function getIndexVariantsOfDirs(db: Database, dirPaths: readonly string[]): Map<string, string> {
  const rows = db
    .prepare(
      "SELECT dir_path, index_variant FROM index_dir_state WHERE index_variant IS NOT NULL AND dir_path IN (SELECT value FROM json_each(?))",
    )
    .all(JSON.stringify(dirPaths)) as Array<{ dir_path: string; index_variant: string }>;
  return new Map(rows.map((row) => [row.dir_path, row.index_variant]));
}

export function upsertIndexDirState(db: Database, state: Omit<IndexDirState, "updatedAt">): void {
  db.prepare(
    `INSERT INTO index_dir_state (dir_path, file_set_hash, file_mtime_max_ms, reason, updated_at, row_count, index_variant, file_stats)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(dir_path) DO UPDATE SET
       file_set_hash = excluded.file_set_hash,
       file_mtime_max_ms = excluded.file_mtime_max_ms,
       reason = excluded.reason,
       updated_at = excluded.updated_at,
       row_count = excluded.row_count,
       index_variant = excluded.index_variant,
       file_stats = excluded.file_stats`,
  ).run(
    state.dirPath,
    state.fileSetHash,
    state.fileMtimeMaxMs,
    state.reason,
    new Date().toISOString(),
    state.rowCount ?? null,
    state.indexVariant ?? null,
    state.fileStats ? JSON.stringify(state.fileStats) : null,
  );
}

export function deleteIndexDirState(db: Database, dirPath: string): void {
  db.prepare("DELETE FROM index_dir_state WHERE dir_path = ?").run(dirPath);
}

/**
 * The `index_meta` key of the freshness variant the index last scanned `bundle` under: `<adapter id>@<adapter
 * version>+content<projection version>`. A row an older variant described is described again on its next read.
 */
export function bundleVariantKey(bundle: string): string {
  return `variant:${bundle}`;
}
