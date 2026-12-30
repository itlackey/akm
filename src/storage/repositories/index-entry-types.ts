// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Shared row/result/option TYPES for the `index.db` storage repositories.
 *
 * A LEAF types module: the `index.db` repos and the indexer passes that
 * feed them both import these shapes from here instead of reaching across the
 * storage↔indexer boundary into `db.ts`; keeping them here avoids an import cycle.
 *
 * `IndexDocument` is the sole cross-layer type dependency and it is intentionally
 * imported type-only from the indexer metadata pass (its rename/relocation is a
 * later slice); nothing here imports a repository, so this module never
 * re-enters a cycle.
 */

import type { IndexDocument } from "../../core/asset/index-document";

/**
 * Durable bundle-adapter identity attached to every current `entries` row.
 * `item_ref` is the canonical `<bundle>//<concept-id>` stored spelling.
 */
export interface EntryProvenance {
  itemRef: string;
  bundleId: string;
  conceptId: string;
  adapterId: string;
}

/** A fully-materialised indexed entry mapped from an `entries` row. */
export interface DbIndexedEntry {
  id: number;
  filePath: string;
  entry: IndexDocument;
  /** Canonical durable ref from `entries.item_ref`. */
  itemRef: string;
  /**
   * The durable `concept_id`/`bundle_id` provenance
   * columns, surfaced from the `entries` row so state.db readers can reconstruct
   * the fully-qualified `<bundle>//<concept-id>` key with no extra query.
   * Undefined provenance marks an invalid indexed row.
   */
  conceptId: string;
  bundleId: string;
  adapterId: string;
  type: string;
  contentHash?: string;
}

/** One nearest-neighbour hit from the vector index (id + L2 distance). */
export interface DbVecResult {
  id: number;
  distance: number;
}

/**
 * Per-directory incremental-index state row. `fileSetHash`/`fileMtimeMaxMs`
 * fingerprint the directory's walked file set (every file the walk saw,
 * recognized or not) as of its last drain, so a later run can skip the
 * directory from stat data alone.
 */
export interface IndexDirState {
  dirPath: string;
  fileSetHash: string;
  fileMtimeMaxMs: number;
  reason: string;
  updatedAt: string;
  /**
   * Entries the last drain persisted for this directory; `undefined` on a
   * row written before #900 or by a drain that lost rows to per-source dedup
   * (those directories depend on their predecessors and keep draining).
   */
  rowCount?: number;
  /**
   * Adapter id and version (`akm@1`) the last drain recognized this directory
   * with. A drain under the same variant may skip re-persisting an entry whose
   * content hash is unchanged; `undefined` on rows written before it was
   * recorded, which re-persist every entry once.
   */
  indexVariant?: string;
  /**
   * The size, mtime and ctime of each readable walked file at that drain, by file name: which files of a changed
   * directory changed. The file that describes the directory's assets (`describesDirectory`) is among them.
   * `undefined` on a row written before it was recorded, whose directory is drained whole once.
   */
  fileStats?: Readonly<Record<string, string>>;
}

/** Parameters for `rekeyEntryInPlace`. */
export interface RekeyEntryOptions {
  /** New canonical asset name, written into `document_json.name`. */
  newName: string;
  /** Absolute path of the renamed file. */
  newFilePath: string;
  /**
   * Old canonical conceptId. Together with {@link newRef} this drives the
   * `usage_events.entry_ref` rewrite —
   * `entry_ref` (not `entry_id`) is the STABLE column `relinkUsageEvents`
   * uses to re-attach events after a full rebuild re-mints every entry id,
   * so leaving old-ref events behind would reset the asset's usage/utility
   * history at the first `akm index --full`.
   */
  oldRef: string;
  /** New canonical conceptId. */
  newRef: string;
  /** Configured source identity owning the moved entry. */
  sourceName: string;
  /** Absolute source root owning the moved entry. */
  sourceRoot: string;
  /**
   * For memory `.derived` twins: the base memory's new conceptId, written into
   * the `derived_from` column and
   * `document_json.derivedFrom`. Omit to leave both untouched.
   */
  newDerivedFrom?: string;
}

/** Options for {@link getRetrievalCounts} scoping. */
export interface RetrievalCountOptions {
  /** Configured source identity persisted in qualified usage refs. */
  sourceName?: string;
}

/** Aggregated per-entry utility metrics. */
export interface UtilityScoreData {
  utility: number;
  showCount: number;
  searchCount: number;
  selectRate: number;
  lastUsedAt?: string;
}

/** A full `utility_scores` row. */
export interface UtilityScoreRow extends UtilityScoreData {
  entryId: number;
  updatedAt: string;
}

/**
 * A cached LLM enrichment result keyed by a stable asset_ref string.
 * The body_hash (SHA-256 hex) guards against stale results when the
 * underlying file changes between index runs.
 */
export interface LlmCacheEntry {
  assetRef: string;
  cacheVariant: string;
  bodyHash: string;
  resultJson: string;
  updatedAt: number;
}

/** Select eligible row ids in a bounded candidate batch before channel truncation. */
export type CandidateFilter = (ids: readonly number[]) => ReadonlySet<number>;
