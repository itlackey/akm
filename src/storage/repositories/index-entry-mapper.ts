// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Shared `entries`-row projection + mapper for the `index.db` storage repos.
 *
 * Centralizes the one canonical `entries` SELECT column list and the
 * JSON-parse-guarded row → {@link DbIndexedEntry} mapping shared by several queries. Corrupt `document_json` rows are skipped (warn once) rather
 * than crashing the caller.
 *
 * It imports the shared shapes from the leaf types module
 * `./index-entry-types.ts` rather than reaching across the storage↔indexer
 * boundary, so it does not join an import cycle.
 */

import type { IndexDocument } from "../../core/asset/index-document";
import { warn } from "../../core/warn";
import type { Database } from "../database";
import type { DbIndexedEntry } from "./index-entry-types";

/**
 * Canonical column list for reading a full indexed entry from the `entries`
 * table, in the order {@link rowToIndexedEntry} expects.
 *
 * Durable identity columns are surfaced here so every mapped entry carries
 * current indexed provenance.
 */
export const ENTRY_COLUMNS =
  "id, item_ref, bundle_id, concept_id, adapter_id, type, file_path, content_hash, document_json";

/** A raw row selected via {@link ENTRY_COLUMNS}. */
export type EntryRow = {
  id: number;
  /** Canonical durable `<bundle>//<concept-id>` ref. */
  item_ref: string;
  bundle_id: string;
  /** Durable OKF concept id (`item_ref` tail). */
  concept_id: string;
  /** Owning adapter. */
  adapter_id: string;
  type: string;
  file_path: string;
  content_hash: string | null;
  document_json: string;
};

// TODO(0.11:reader-conversions): a `fileless` row is read as a row with no file; `akm index` rewrites it. Removed in
// 0.11.
/**
 * The path a row stores for an asset no file holds: none. A row written before 4f.2 keyed such an asset under a path
 * inside its bundle's root and marked its document `fileless`; until `akm index` rewrites it, that row is read as the
 * row with no file it stands for, so no command notices the difference. Removed in 0.11.
 */
export function storedFilePath(filePath: string, document: unknown): string {
  // asset-io: deprecated a layout-26 row from before 4f.2, read until `akm index` rewrites it
  return (document as { fileless?: unknown } | null)?.fileless === true ? "" : filePath;
}

/**
 * Where every entry is, and which type it has. The document, most of a row, is not read, so the path of a row from an
 * older akm may be of no file: {@link holdsNoFile} says.
 */
export function listEntryLocations(db: Database) {
  return db
    .prepare<{ ref: string; filePath: string; type: string; adapterId: string }>(
      "SELECT item_ref AS ref, file_path AS filePath, type, adapter_id AS adapterId FROM entries",
    )
    .all();
}

/** Whether the entry's row stands for an asset no file holds ({@link storedFilePath}). */
export function holdsNoFile(db: Database, ref: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM entries WHERE item_ref = ? AND json_extract(document_json, '$.fileless')")
    .get(ref);
  return row !== undefined && row !== null;
}

/**
 * Map one raw `entries` row to a {@link DbIndexedEntry}, parsing `document_json`.
 * Returns `null` (and warns, tagged with `context`) when the JSON is corrupt so
 * callers can skip the row instead of crashing.
 */
export function rowToIndexedEntry(row: EntryRow, context: string): DbIndexedEntry | null {
  let entry: IndexDocument;
  try {
    entry = JSON.parse(row.document_json) as IndexDocument;
  } catch {
    warn(`[db] ${context}: skipping entry id=${row.id} — corrupt document_json`);
    return null;
  }
  return {
    id: row.id,
    filePath: storedFilePath(row.file_path, entry),
    entry,
    itemRef: row.item_ref,
    conceptId: row.concept_id,
    bundleId: row.bundle_id,
    adapterId: row.adapter_id,
    type: row.type,
    ...(row.content_hash ? { contentHash: row.content_hash } : {}),
  };
}
