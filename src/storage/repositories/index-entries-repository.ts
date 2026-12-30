// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `index.db` entries repository — CRUD, lookup, re-key, delete-cascade, and the
 * usage-event relink + workflow-document + tag-set reads that key on `entries`.
 *
 * Owns ALL raw SQL against the `entries` table. The shared row/option shapes
 * come from the leaf types + mapper modules.
 */

import fs from "node:fs";
import path from "node:path";
import { heldAssetRef, parseBundleRef } from "../../core/asset/asset-ref";
import type { IndexDocument } from "../../core/asset/index-document";
import { getMarkdownFragmentContent, hasMarkdownFragmentContent } from "../../core/asset/markdown-projection";
import { conceptIdFromTypeName } from "../../core/asset/resolve-ref";
import { bestEffort } from "../../core/best-effort";
import { toErrorMessage } from "../../core/common";
import { isPathAbsent } from "../../core/path-access";
import { warn } from "../../core/warn";
import { buildSearchText } from "../../indexer/search/search-fields";
import { capEmbeddingText, DEFAULT_MAX_INPUT_TOKENS } from "../../llm/embedders/remote";
import { sha256Hex } from "../../runtime";
import type { Database, SqlValue } from "../database";
import { getStateDbPath, withStateDb } from "../state-db";
import { ENTRY_COLUMNS, type EntryRow, rowToIndexedEntry, storedFilePath } from "./index-entry-mapper";
import type { DbIndexedEntry, EntryProvenance, RekeyEntryOptions } from "./index-entry-types";
import { deleteFtsEntries, replaceFtsEntry } from "./index-fts-repository";
import { deleteEntryLinks, replaceEntryLinks } from "./index-links-repository";
import { SQLITE_CHUNK_SIZE } from "./index-sql";
import { deleteEntryVectors } from "./index-vec-repository";

// ── Entry operations ────────────────────────────────────────────────────────

/**
 * Hash of an entry's whole search text (`buildSearchText`), stored as
 * `entries.embed_hash`: text that hashes the same cannot change what the
 * entry's vector is embedded from.
 */
function embedHash(entry: IndexDocument): string {
  return sha256Hex(buildSearchText(entry));
}

/**
 * The text an entry's vector is embedded from: its search text cut to the
 * embedding cap (`embedding.maxInputTokens`). Text past the cut never reaches
 * the embedder, so a change there leaves the vector as it is.
 */
function embeddedInput(entry: IndexDocument, maxInputTokens: number): string {
  return capEmbeddingText(buildSearchText(entry), maxInputTokens).text;
}

/**
 * Insert or update one canonical entry and all synchronously derived search
 * state. Returns the stable row id.
 *
 * The entries row, FTS projection, declared links, and stale-vector
 * invalidation commit as one SQLite transaction. Callers therefore cannot
 * publish an entry and forget a second FTS or links maintenance step.
 *
 * The entry's vector is deleted when the text it is embedded from changes,
 * that is when the search text cut to `maxInputTokens` (the embedding cap,
 * `embedding.maxInputTokens`) differs from the cut of the stored document. A
 * change past the cut rewrites the keyword rows and keeps the vector. A caller that knows the content is the
 * same file (a moved file) passes `keepVector`: the vector stays whatever the search text now says.
 */
export function upsertEntry(
  db: Database,
  filePath: string,
  entry: IndexDocument,
  provenance: EntryProvenance,
  contentHash?: string,
  maxInputTokens: number = DEFAULT_MAX_INPUT_TOKENS,
  keepVector = false,
): number {
  // Hot path during indexing — cache prepared statements per database
  // connection so we don't pay the SQL parse/compile cost on every call.
  const stmts = getUpsertStmts(db);
  // Phase 5A / Advantage D5: surface derived memory parent ref into the
  // dedicated `derived_from` column so retrieval-time lookup (parent→child)
  // does not have to scan + JSON-decode every memory row.
  const derivedFrom =
    typeof entry.derivedFrom === "string" && entry.derivedFrom.trim() ? entry.derivedFrom.trim() : null;
  const hash = embedHash(entry);
  // `content_hash` is optional; an upsert that omits it preserves the scan
  // writer's current value.
  const apply = (): number => {
    const previous = stmts.findByItemRef.get(provenance.itemRef) as ExistingUpsertRow | undefined;
    // Decided before the upsert overwrites the stored document it compares against.
    const vectorStale =
      previous != null &&
      previous.embed_hash !== hash &&
      !storedDocumentEmbedsAs(stmts, previous, embeddedInput(entry, maxInputTokens), maxInputTokens);
    const result = stmts.upsert.get(
      provenance.itemRef,
      provenance.bundleId,
      // component_id (dropped in 0.11) holds the bundle id.
      provenance.bundleId,
      provenance.conceptId,
      provenance.adapterId,
      entry.type,
      filePath,
      contentHash ?? null,
      JSON.stringify(entry),
      derivedFrom,
      hash,
    ) as { id: number } | undefined;
    if (!result) throw new Error("upsertEntry: item_ref not found after upsert");

    if (previous?.id === result.id && vectorStale && !keepVector) deleteEntryVectors(db, result.id);
    replaceFtsEntry(
      db,
      result.id,
      entry,
      hasMarkdownFragmentContent(entry) ? (getMarkdownFragmentContent(entry) ?? null) : undefined,
    );
    replaceEntryLinks(db, result.id, entry, provenance);
    return result.id;
  };
  // Always enter the driver's transaction wrapper. Both supported SQLite
  // drivers lower a transaction opened inside another transaction to a
  // savepoint, so a caller that catches this mutation's error cannot commit a
  // partial entries row through its outer transaction.
  return db.transaction(apply)();
}

interface UpsertStmts {
  upsert: ReturnType<Database["prepare"]>;
  findByItemRef: ReturnType<Database["prepare"]>;
  documentById: ReturnType<Database["prepare"]>;
}

/**
 * Whether the stored document of `previous` embeds as `input`. The stored
 * document is what the entry's current vector was embedded from, so the
 * previous input is derived from it and needs no column of its own. The stored
 * hash vouches for that: a document that cannot be read, or whose search text
 * no longer hashes to `embed_hash`, has no known input, and its vector goes.
 */
function storedDocumentEmbedsAs(
  stmts: UpsertStmts,
  previous: ExistingUpsertRow,
  input: string,
  maxInputTokens: number,
): boolean {
  const row = stmts.documentById.get(previous.id) as { document_json: string } | undefined | null;
  if (!row) return false;
  try {
    const text = buildSearchText(JSON.parse(row.document_json) as IndexDocument);
    return sha256Hex(text) === previous.embed_hash && capEmbeddingText(text, maxInputTokens).text === input;
  } catch {
    return false;
  }
}

interface ExistingUpsertRow {
  id: number;
  embed_hash: string | null;
}

const upsertStmtsByDb = new WeakMap<Database, UpsertStmts>();

// item_ref is the sole durable conflict target. `content_hash` COALESCEs so
// an upsert that omits it (`contentHash` is optional) cannot wipe a scan hash.
const UPSERT_SET_CLAUSE = `SET
        bundle_id = excluded.bundle_id,
        component_id = excluded.component_id,
        concept_id = excluded.concept_id,
        adapter_id = excluded.adapter_id,
        type = excluded.type,
        file_path = excluded.file_path,
        document_json = excluded.document_json,
        derived_from = excluded.derived_from,
        embed_hash = excluded.embed_hash,
        content_hash = COALESCE(excluded.content_hash, content_hash)`;

function getUpsertStmts(db: Database): UpsertStmts {
  const existing = upsertStmtsByDb.get(db);
  if (existing) return existing;
  const stmts: UpsertStmts = {
    // RETURNING id handles ON CONFLICT DO UPDATE correctly — no second
    // SELECT round-trip needed (last_insert_rowid() is unreliable for
    // ON CONFLICT). Use `.get()` so a single row comes back.
    // Layout 26 keeps `component_id`, the retired name of a bundle's one component; its value is the bundle's id.
    upsert: db.prepare(`
      INSERT INTO entries (
        item_ref, bundle_id, component_id, concept_id, adapter_id, type,
        file_path, content_hash, document_json, derived_from, embed_hash
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(item_ref) DO UPDATE ${UPSERT_SET_CLAUSE}
      RETURNING id
    `),
    findByItemRef: db.prepare("SELECT id, embed_hash FROM entries WHERE item_ref = ?"),
    documentById: db.prepare("SELECT document_json FROM entries WHERE id = ?"),
  };
  upsertStmtsByDb.set(db, stmts);
  return stmts;
}

/**
 * Phase 5A / Advantage D5: look up the derived-memory child row whose
 * `derived_from` column matches `parentRef` (the 0.9.0 conceptId, e.g.
 * `"memories/claude-prefs"` — Group-C item 2 flip).
 *
 * Returns the most-recently-updated derived child when multiple exist (one
 * parent should yield exactly one `.derived` child in practice, but the
 * ordering keeps results deterministic). Returns `null` when no derived
 * child has been indexed for this parent.
 */
export function getDerivedForParent(db: Database, parentRef: string, bundleId?: string): DbIndexedEntry | null {
  if (!parentRef) return null;
  const sourceScope = bundleId ? "AND bundle_id = ?" : "";
  const row = db
    .prepare(
      `SELECT ${ENTRY_COLUMNS}
         FROM entries
         WHERE derived_from = ?
         ${sourceScope}
         ORDER BY id DESC
         LIMIT 1`,
    )
    .get(parentRef, ...(bundleId ? [bundleId] : [])) as EntryRow | undefined;
  if (!row) return null;
  return rowToIndexedEntry(row, "getDerivedForParent");
}

/**
 * 03-R3: for the given derived-twin row ids, fetch each twin's BASE memory
 * `beliefState`, keyed by twin id.
 *
 * Used by the derived-twin belief inheritance in search ranking: a `.derived`
 * twin has no belief state of its own, so it inherits its base memory's
 * demoting state (contradicted/superseded/…) at search time. A twin's durable
 * `item_ref` is exactly its base ref plus the `.derived` suffix, so the base is
 * found by stripping that suffix. Returns a map
 * of twin id → base beliefState for bases that carry a non-empty state.
 * Best-effort: any query error (e.g. legacy DB) yields no inheritance rather
 * than failing the search.
 */
export function getBaseBeliefStatesForDerivedTwins(db: Database, twinIds: number[]): Map<number, string> {
  const out = new Map<number, string>();
  if (twinIds.length === 0) return out;
  // Chunk at SQLITE_CHUNK_SIZE like the sibling bulk-by-id helpers, so a large
  // `--limit` candidate set never trips SQLITE_MAX_VARIABLE_NUMBER (which would
  // otherwise fall into the best-effort catch and silently disable the feature).
  for (let i = 0; i < twinIds.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = twinIds.slice(i, i + SQLITE_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(",");
    bestEffort(() => {
      const rows = db
        .prepare(
          `SELECT twin.id AS twin_id, json_extract(base.document_json, '$.beliefState') AS belief
           FROM entries twin
           JOIN entries base
             ON base.type = 'memory'
             AND base.item_ref = substr(twin.item_ref, 1, length(twin.item_ref) - length('.derived'))
           WHERE twin.id IN (${placeholders})
             AND twin.item_ref LIKE '%.derived'
             AND json_extract(base.document_json, '$.beliefState') IS NOT NULL`,
        )
        .all(...chunk) as { twin_id: number; belief: string | null }[];
      for (const r of rows) {
        if (typeof r.belief === "string" && r.belief.trim().length > 0) out.set(r.twin_id, r.belief.trim());
      }
    }, "belief-state inheritance is best-effort");
  }
  return out;
}

/**
 * Re-key an entries row in place for the opt-in source-maintenance script.
 *
 * The row id is preserved on purpose — `utility_scores` and `embeddings` are
 * keyed by `entry_id`, so an UPDATE (rather than a delete + insert under the
 * new `item_ref`) is what keeps the asset's accumulated usage-ranking history
 * attached across a rename. (`asset_salience` / `asset_outcome` live in
 * state.db keyed by `asset_ref` TEXT and are re-keyed separately by `akm mv` — see
 * the state rekey helper.) `document_json.name` (and `filename`, when
 * present) is patched and `embed_hash` recomputed so search reflects the new
 * name. Its FTS projection and stale vector are updated in the same
 * transaction as the canonical identity.
 *
 * Bundle-qualified `usage_events.entry_ref` rows for the old conceptId are
 * rewritten to the new item ref. Without this, events keep the old
 * ref, `relinkUsageEvents` finds no matching entry after the next full
 * rebuild, and the utility history the re-key exists to preserve silently
 * resets. DETACHED orphan events already sitting at the new ref (entry_id
 * NULL — a deleted stranger's history) are deleted first, so the moved asset
 * never adopts them (live asset's history wins, matching the stale-row
 * eviction below).
 *
 * A stale row already occupying the new item ref (the caller has verified no
 * FILE exists at the target, so such a row can only be a leftover for a
 * deleted file) is evicted first — through {@link deleteRelatedRows}, so its
 * child rows (embeddings, utility scores, usage events) go with
 * it. A bare `DELETE FROM entries` would trip the non-CASCADE `embeddings`
 * FK under `PRAGMA foreign_keys = ON` and roll back the whole re-key.
 * The moved row keeps its id.
 *
 * Returns the surviving row id, or `null` when no row matches the old item ref
 * (nothing indexed under the old name — the caller falls open and the next
 * full `akm index` picks the file up as a fresh entry).
 */
export function rekeyEntryInPlace(db: Database, opts: RekeyEntryOptions): number | null {
  const oldItemRef = heldAssetRef(opts.sourceName, opts.oldRef);
  const row = db
    .prepare("SELECT id, file_path, document_json, embed_hash, type FROM entries WHERE item_ref = ?")
    .get(oldItemRef) as
    | {
        id: number;
        file_path: string;
        document_json: string;
        embed_hash: string | null;
        type: string;
      }
    | undefined
    | null;
  if (!row) return null;
  const sourceRoot = path.resolve(opts.sourceRoot);
  const currentPath = path.resolve(row.file_path);
  if (currentPath !== sourceRoot && !currentPath.startsWith(`${sourceRoot}${path.sep}`)) {
    throw new Error(`Refusing to re-key entry ${oldItemRef}: source root does not match.`);
  }

  // Patch the JSON payload. On corrupt document_json still re-key identity/path so
  // the utility history survives; the next full index heals the JSON.
  let documentJson = row.document_json;
  let hash = row.embed_hash;
  let document: IndexDocument | undefined;
  try {
    const entry = JSON.parse(row.document_json) as IndexDocument;
    entry.name = opts.newName;
    if (typeof entry.filename === "string") entry.filename = path.basename(opts.newFilePath);
    if (opts.newDerivedFrom !== undefined) entry.derivedFrom = opts.newDerivedFrom;
    documentJson = JSON.stringify(entry);
    hash = embedHash(entry);
    document = entry;
  } catch {
    /* corrupt document_json — identity/path-only re-key */
  }

  const expectedNewRef = conceptIdFromTypeName(row.type, opts.newName);
  if (opts.newRef !== expectedNewRef) {
    throw new Error(`Refusing to re-key entry ${oldItemRef}: target ref does not match the entry type and name.`);
  }
  const newItemRef = heldAssetRef(opts.sourceName, opts.newRef);

  db.transaction(() => {
    const stale = db.prepare("SELECT id FROM entries WHERE item_ref = ?").get(newItemRef) as
      | { id: number }
      | undefined
      | null;
    if (stale && stale.id !== row.id) {
      // Full child-row cleanup (embeddings, utility scores,
      // usage events, FTS + dirty marks) BEFORE the entries delete: the
      // `embeddings` FK is non-CASCADE and `foreign_keys = ON`, so a bare
      // entries delete would throw and roll back the entire re-key; and
      // without it the FK-less child rows would orphan permanently.
      deleteRelatedRows(db, [{ id: stale.id }]);
      db.prepare("DELETE FROM entries WHERE id = ?").run(stale.id);
    }
    db.prepare(
      "UPDATE entries SET file_path = ?, document_json = ?, embed_hash = ?, item_ref = ?, concept_id = ? WHERE id = ?",
    ).run(opts.newFilePath, documentJson, hash, newItemRef, opts.newRef, row.id);
    if (opts.newDerivedFrom !== undefined) {
      db.prepare("UPDATE entries SET derived_from = ? WHERE id = ?").run(opts.newDerivedFrom, row.id);
    }
    if (row.embed_hash !== hash) deleteEntryVectors(db, row.id);
    if (document) {
      replaceFtsEntry(
        db,
        row.id,
        document,
        hasMarkdownFragmentContent(document) ? (getMarkdownFragmentContent(document) ?? null) : undefined,
      );
      replaceEntryLinks(db, row.id, document, { bundleId: opts.sourceName, conceptId: opts.newRef });
    } else deleteFtsEntries(db, [row.id]);
  })();

  // Re-point usage history at the new ref. usage_events lives in
  // state.db, so this is a SEPARATE cross-DB transaction (best-effort — the
  // rename itself already committed above; on failure the next full index's
  // relinkUsageEvents re-attaches by ref). See the docstring for the spellings
  // and the live-asset-wins collision policy.
  rewriteUsageEventRefForMove(opts);

  return row.id;
}

/**
 * Rewrite `usage_events.entry_ref` from `opts.oldRef` to `opts.newRef` in
 * state.db. DETACHED orphan events (entry_id NULL) already sitting AT the new
 * ref are evicted first so the moved asset never adopts a deleted stranger's
 * history (live-asset-wins). Best-effort + guarded on state.db's existence.
 */
function rewriteUsageEventRefForMove(opts: RekeyEntryOptions): void {
  // Every other failure in here throws (see the catch below) precisely because
  // a move that quietly drops its usage history is a wrong answer wearing a
  // success. An unreadable state.db must not be the one silent exception —
  // only a state.db that was never created skips (#791).
  if (isPathAbsent(getStateDbPath())) return;
  // `usage_events.entry_ref` is the fully-qualified item_ref
  // (`<bundle>//<conceptId>`).
  const oldRef = heldAssetRef(opts.sourceName, opts.oldRef);
  const newRef = heldAssetRef(opts.sourceName, opts.newRef);
  try {
    withStateDb((stateDb) => {
      stateDb.transaction(() => {
        stateDb.prepare("DELETE FROM usage_events WHERE entry_id IS NULL AND entry_ref = ?").run(newRef);
        stateDb.prepare("UPDATE usage_events SET entry_ref = ? WHERE entry_ref = ?").run(newRef, oldRef);
      })();
    });
  } catch (error) {
    throw new Error(`Failed to rewrite usage events for move: ${toErrorMessage(error)}`, { cause: error });
  }
}

/**
 * Rows whose `file_path` sits directly in `dirPath`. A half-open byte range
 * over `idx_entries_file_path` (`[dir + sep, dir + sep + 1)`) turns the lookup
 * into an index seek; the range is exact for "starts with `dir/`" but also
 * admits nested subdirectories (`/a/b/c/x.md` for `/a/b`), so the dirname
 * post-filter stays.
 */
function selectRowsInDirectory<T extends { file_path: string }>(
  db: Database,
  dirPath: string,
  columns: string,
  bundleId?: string,
): T[] {
  const resolvedDir = path.resolve(dirPath);
  const prefix = resolvedDir + path.sep;
  const upperBound = resolvedDir + String.fromCharCode(path.sep.charCodeAt(0) + 1);
  const params: SqlValue[] = [prefix, upperBound];
  let sql = `SELECT ${columns} FROM entries WHERE file_path >= ? AND file_path < ?`;
  if (bundleId) {
    sql += " AND bundle_id = ?";
    params.push(bundleId);
  }
  const rows = db.prepare(sql).all(...params) as T[];
  return rows.filter((row) => path.dirname(row.file_path) === resolvedDir);
}

/** The entries stored for the files directly in one directory of a bundle, with each file's content hash. */
export function getStoredEntriesInDirectory(
  db: Database,
  dirPath: string,
  bundleId: string,
): Array<{ id: number; itemRef: string; filePath: string; contentHash: string | null }> {
  return selectRowsInDirectory<{ id: number; item_ref: string; file_path: string; content_hash: string | null }>(
    db,
    dirPath,
    "id, item_ref, file_path, content_hash",
    bundleId,
  ).map((row) => ({ id: row.id, itemRef: row.item_ref, filePath: row.file_path, contentHash: row.content_hash }));
}

function rowsInDirectory(db: Database, dirPath: string, bundleId?: string): Array<{ id: number; item_ref: string }> {
  return selectRowsInDirectory<{ id: number; item_ref: string; file_path: string }>(
    db,
    dirPath,
    "id, item_ref, file_path",
    bundleId,
  );
}

/** An entry that was just deleted: its id and the durable ref its usage events were recorded under. */
export interface DeletedEntry {
  id: number;
  itemRef: string;
}

function deleteEntryRows(
  db: Database,
  rows: Array<{ id: number; item_ref: string }>,
  options: { cleanupUsageEvents?: boolean } = {},
): DeletedEntry[] {
  if (rows.length === 0) return [];
  deleteRelatedRows(db, rows, options);
  for (let i = 0; i < rows.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + SQLITE_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(",");
    db.prepare(`DELETE FROM entries WHERE id IN (${placeholders})`).run(...chunk.map((row) => row.id));
  }
  return rows.map((row) => ({ id: row.id, itemRef: row.item_ref }));
}

export function deleteEntriesByDirAndBundle(
  db: Database,
  dirPath: string,
  bundleId: string,
  options: { cleanupUsageEvents?: boolean } = {},
): DeletedEntry[] {
  return db.transaction(() => deleteEntryRows(db, rowsInDirectory(db, dirPath, bundleId), options))();
}

/** Delete every entry and child row belonging to one canonical bundle. */
export function deleteEntriesByBundle(db: Database, bundleId: string): void {
  db.transaction(() => {
    const rows = db.prepare("SELECT id, item_ref FROM entries WHERE bundle_id = ?").all(bundleId) as Array<{
      id: number;
      item_ref: string;
    }>;
    deleteEntryRows(db, rows);
  })();
}

/**
 * Delete every entry that is neither under one of `dirs` nor owned by one of `keepBundleIds` (bundles whose source
 * did not resolve, which keep their last-known-good snapshot), with its child rows. Usage events live in state.db,
 * so the caller deletes them after its transaction commits, from the returned entries.
 */
export function deleteEntriesOutsideLibrary(
  db: Database,
  dirs: readonly string[],
  keepBundleIds: ReadonlySet<string | undefined>,
): DeletedEntry[] {
  return db.transaction(() => {
    const roots = dirs.map((dir) => `${path.resolve(dir)}${path.sep}`);
    const rows = db.prepare("SELECT id, item_ref, file_path, bundle_id FROM entries").all() as Array<{
      id: number;
      item_ref: string;
      file_path: string;
      bundle_id: string;
    }>;
    const doomed = rows.filter(
      (row) => !keepBundleIds.has(row.bundle_id) && !roots.some((root) => path.resolve(row.file_path).startsWith(root)),
    );
    return deleteEntryRows(db, doomed, { cleanupUsageEvents: false });
  })();
}

/** The ref and file of each indexed file of a bundle, one entry per file, in the order of the rows. */
export function getRefsAndFilesByBundle(db: Database, bundleId: string): Array<{ ref: string; filePath: string }> {
  const rows = db.prepare("SELECT file_path, item_ref FROM entries WHERE bundle_id = ?").all(bundleId) as Array<{
    file_path: string;
    item_ref: string;
  }>;
  const seen = new Set<string>();
  const found: Array<{ ref: string; filePath: string }> = [];
  for (const row of rows) {
    // A row no file holds has no path to share with another.
    if (row.file_path !== "" && seen.has(row.file_path)) continue;
    seen.add(row.file_path);
    found.push({ ref: row.item_ref, filePath: row.file_path });
  }
  return found;
}

/** A lookup of the ref each entry row holds, by row id: null for a row with no ref, undefined for no row. */
export function itemRefLookup(db: Database): (id: number) => string | null | undefined {
  const byId = db.prepare<{ item_ref: string | null }>("SELECT item_ref FROM entries WHERE id = ?");
  return (id) => byId.get(id)?.item_ref;
}

/**
 * Re-key every entry row's `bundle_id`/`item_ref` from `oldBundleId` to
 * `newBundleId` in place (`akm bundle rename`, D6). Unlike
 * {@link rekeyEntryInPlace} (one asset, `akm mv`), this is a bulk identity
 * change with no content move: `concept_id`/`file_path`/`document_json` are
 * untouched, so no FTS/vector rebuild is needed (FTS and `embeddings` key on
 * the entry's row `id`, which this preserves, not on `item_ref`). Returns the
 * number of rows renamed.
 */
export function renameEntriesBundleId(db: Database, oldBundleId: string, newBundleId: string): number {
  return db.transaction(() => {
    const result = db
      .prepare("UPDATE entries SET bundle_id = ?, item_ref = ? || '//' || concept_id WHERE bundle_id = ?")
      .run(newBundleId, newBundleId, oldBundleId);
    return Number(result.changes);
  })();
}

/**
 * Diff-persist orphan delete: remove every entry under `dirPath` whose durable
 * `item_ref` is not in `keepRefs`.
 *
 * Unlike a per-dir delete + full re-insert, the caller
 * upserts the current file set first (ON CONFLICT preserving `entries.id`, so
 * embeddings / utility / usage stay attached to unchanged rows), then calls this
 * to prune only the departed rows. The net row-state for the directory is identical
 * to delete-then-reinsert; the win is that unchanged rows keep their id.
 *
 * Both directory- and bundle-scoped so overlapping physical roots cannot
 * prune one another's rows.
 */
export function deleteEntriesByDirExceptRefs(
  db: Database,
  dirPath: string,
  bundleId: string,
  keepRefs: ReadonlySet<string>,
  options: { cleanupUsageEvents?: boolean } = {},
): DeletedEntry[] {
  return db.transaction(() => {
    const doomed = rowsInDirectory(db, dirPath, bundleId).filter((row) => !keepRefs.has(row.item_ref));
    return deleteEntryRows(db, doomed, options);
  })();
}

/**
 * Prune every row of `bundleId` that is not in `keepRefs`: a bundle that is no directory (a keyring, a vault) is
 * drained whole, so what its listing no longer holds is what departed.
 */
export function deleteEntriesByBundleExceptRefs(
  db: Database,
  bundleId: string,
  keepRefs: ReadonlySet<string>,
  options: { cleanupUsageEvents?: boolean } = {},
): DeletedEntry[] {
  return db.transaction(() => {
    const rows = db.prepare("SELECT id, item_ref FROM entries WHERE bundle_id = ?").all(bundleId) as Array<{
      id: number;
      item_ref: string;
    }>;
    return deleteEntryRows(
      db,
      rows.filter((row) => !keepRefs.has(row.item_ref)),
      options,
    );
  })();
}

function deleteRelatedRows(
  db: Database,
  ids: Array<{ id: number }>,
  options: { cleanupUsageEvents?: boolean } = {},
): void {
  if (ids.length === 0) return;
  const numericIds = ids.map((r) => r.id);

  // Read the refs before the rows go: usage events recorded since the last
  // index carry only `entry_ref`, and the entry is the only place that names it.
  const deleted: DeletedEntry[] = [];
  if (options.cleanupUsageEvents !== false) {
    for (let i = 0; i < numericIds.length; i += SQLITE_CHUNK_SIZE) {
      const chunk = numericIds.slice(i, i + SQLITE_CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(",");
      const found = db
        .prepare(`SELECT id, item_ref AS itemRef FROM entries WHERE id IN (${placeholders})`)
        .all(...chunk) as DeletedEntry[];
      deleted.push(...found);
    }
  }

  // FTS and declared links are part of the canonical mutation boundary, not a
  // caller-maintained dirty queue. Delete them before the parent row inside
  // this transaction.
  deleteFtsEntries(db, numericIds);
  deleteEntryLinks(db, numericIds);

  // Process in chunks to stay within SQLITE_MAX_VARIABLE_NUMBER
  for (let i = 0; i < numericIds.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = numericIds.slice(i, i + SQLITE_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(",");
    bestEffort(
      () => db.prepare(`DELETE FROM embeddings WHERE id IN (${placeholders})`).run(...chunk),
      "delete embeddings for entries",
    );
    // Clean up utility scores before deleting entries
    bestEffort(
      () => db.prepare(`DELETE FROM utility_scores WHERE entry_id IN (${placeholders})`).run(...chunk),
      "delete utility_scores for entries",
    );
  }

  // usage_events lives in state.db, outside this transaction. Index persistence
  // disables this cleanup and runs it only after its index.db transaction
  // commits; standalone delete callers retain the immediate behavior.
  if (options.cleanupUsageEvents !== false) deleteUsageEventsForEntries(deleted);
}

/**
 * Delete the usage events of deleted entries: those linked by `entry_id`, and
 * those not yet relinked (`entry_id IS NULL`) that carry the entry's `entry_ref`.
 * Callers pass only entries whose ref no longer exists after their operation.
 */
export function deleteUsageEventsForEntries(entries: DeletedEntry[]): void {
  if (entries.length === 0 || !fs.existsSync(getStateDbPath())) return;
  bestEffort(() => {
    withStateDb((stateDb) => {
      for (let i = 0; i < entries.length; i += SQLITE_CHUNK_SIZE) {
        const chunk = entries.slice(i, i + SQLITE_CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(",");
        stateDb
          .prepare(`DELETE FROM usage_events WHERE entry_id IN (${placeholders})`)
          .run(...chunk.map((entry) => entry.id));
        stateDb
          .prepare(`DELETE FROM usage_events WHERE entry_id IS NULL AND entry_ref IN (${placeholders})`)
          .run(...chunk.map((entry) => entry.itemRef));
      }
    });
  }, "delete usage_events (state.db) for entries");
}

/**
 * Delete entries by their primary key IDs, along with all related rows
 * (embeddings, entries_fts, utility scores, usage_events).
 *
 * Used by explicit `--clean` reconciliation before embeddings and final
 * verification to remove stale entries whose source files no longer exist.
 */
export function deleteEntriesByIds(db: Database, ids: number[]): void {
  if (ids.length === 0) return;
  db.transaction(() => {
    const idObjs = ids.map((id) => ({ id }));
    deleteRelatedRows(db, idObjs);
    for (let i = 0; i < ids.length; i += SQLITE_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + SQLITE_CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(",");
      db.prepare(`DELETE FROM entries WHERE id IN (${placeholders})`).run(...chunk);
    }
  })();
}

// ── All entries ─────────────────────────────────────────────────────────────

function parseEntryRows(rows: Array<Record<string, unknown>>, context: string): DbIndexedEntry[] {
  const entries: DbIndexedEntry[] = [];
  for (const row of rows as EntryRow[]) {
    const mapped = rowToIndexedEntry(row, context);
    if (mapped) entries.push(mapped);
  }
  return entries;
}

export function getAllEntries(db: Database, entryType?: string, excludeTypes?: string[]): DbIndexedEntry[] {
  let sql: string;
  let params: unknown[];

  // #627 — exclude-type clause applies only on the untyped ('any') path. Empty
  // list skips the clause (never `NOT IN ()`).
  const excludes = excludeTypes && excludeTypes.length > 0 ? excludeTypes : [];

  if (entryType && entryType !== "any") {
    sql = `SELECT ${ENTRY_COLUMNS} FROM entries WHERE type = ?`;
    params = [entryType];
  } else if (excludes.length > 0) {
    sql = `SELECT ${ENTRY_COLUMNS} FROM entries WHERE type NOT IN (${excludes.map(() => "?").join(", ")})`;
    params = [...excludes];
  } else {
    sql = `SELECT ${ENTRY_COLUMNS} FROM entries`;
    params = [];
  }

  const rows = db.prepare(sql).all(...(params as Array<string>)) as Array<Record<string, unknown>>;
  return parseEntryRows(rows, "getAllEntries");
}

const HEAD_FIELDS = [
  "type",
  "name",
  "beliefState",
  "quality",
  "scope",
  "tags",
  "observed",
  "updated",
  "derivedFrom",
] as const;

/** The fields of a document that say whether a list shows it, and where. */
export type EntryHead = Pick<IndexDocument, (typeof HEAD_FIELDS)[number] | "frontmatter">;

/**
 * Every entry, or those of a type, with its {@link EntryHead}: for a list, which reads the whole document only of the
 * rows it shows. SQLite takes the fields out, so the text of every asset is not copied and parsed to be dropped.
 * Of the frontmatter only `project`, which says where a rule applies, is read, unless `frontmatter` asks for all of it.
 */
export function listEntryHeads(
  db: Database,
  options: { type?: string; excludeTypes?: readonly string[]; frontmatter?: boolean } = {},
): Array<Omit<DbIndexedEntry, "entry" | "contentHash"> & { entry: EntryHead }> {
  const { type, excludeTypes = [], frontmatter } = options;
  const one = type !== undefined && type !== "any";
  const types = one ? [type] : excludeTypes;
  const paths = [
    ...["fileless", ...HEAD_FIELDS].map((field) => `$.${field}`),
    frontmatter ? "$.frontmatter" : "$.frontmatter.project",
  ];
  const rows = db
    .prepare<Omit<EntryRow, "content_hash">>(
      `SELECT id, item_ref, bundle_id, concept_id, adapter_id, type, file_path,
              CASE WHEN json_valid(document_json) THEN json_extract(document_json, ${paths.map((at) => `'${at}'`).join(", ")}) END AS document_json
         FROM entries WHERE type ${one ? "" : "NOT "}IN (${types.map(() => "?").join(", ")})`,
    )
    .all(...types);
  const entries = [];
  for (const row of rows) {
    if (row.document_json === null) {
      warn(`[db] listEntryHeads: skipping entry id=${row.id} — corrupt document_json`);
      continue;
    }
    const [fileless, ...values] = JSON.parse(row.document_json) as unknown[];
    const held = values.pop();
    const entry: Record<string, unknown> = {};
    if (held !== null) entry.frontmatter = frontmatter ? held : { project: held };
    HEAD_FIELDS.forEach((field, i) => {
      if (values[i] !== null) entry[field] = values[i];
    });
    entries.push({
      id: row.id,
      filePath: storedFilePath(row.file_path, { fileless }),
      entry: entry as EntryHead,
      itemRef: row.item_ref,
      conceptId: row.concept_id,
      bundleId: row.bundle_id,
      adapterId: row.adapter_id,
      type: row.type,
    });
  }
  return entries;
}

/**
 * Resolve a single `entries.id` from a qualified `bundle//conceptId` ref: the row whose canonical stored `item_ref` is
 * that ref, exactly (§4.1). An unqualified ref is input sugar, qualified at the boundary by `qualifyRef`
 * (`src/core/assets/read.ts`); it is refused here, never matched by suffix.
 */
export function findEntryIdByRef(db: Database, ref: string): number | undefined {
  const parsed = parseBundleRef(ref);
  if (parsed.bundle === undefined) {
    throw new Error(`findEntryIdByRef takes a qualified ref; "${ref}" is not: qualify it with qualifyRef first.`);
  }
  const row = db
    .prepare("SELECT id FROM entries WHERE item_ref = ?")
    .get(heldAssetRef(parsed.bundle, parsed.conceptId)) as { id: number } | undefined;
  return row?.id;
}

/** How many entries each bundle holds of each type. */
export function countEntriesByBundle(db: Database) {
  return db
    .prepare<{ bundleId: string; type: string; count: number }>(
      "SELECT bundle_id AS bundleId, type, COUNT(*) AS count FROM entries GROUP BY bundle_id, type ORDER BY MIN(id)",
    )
    .all();
}

/** Every indexed Markdown file, in the order of the refs. The document, most of a row, is not read. */
export function listMarkdownFiles(db: Database) {
  return db
    .prepare<{ ref: string; bundleId: string; conceptId: string; type: string; filePath: string }>(
      `SELECT item_ref AS ref, bundle_id AS bundleId, concept_id AS conceptId, type, file_path AS filePath
         FROM entries WHERE file_path LIKE '%.md' ORDER BY item_ref`,
    )
    .all();
}

export function getEntryCount(db: Database): number {
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM entries").get() as { cnt: number };
  return row.cnt;
}

/**
 * Per-asset-type entry counts (keyed by `type`, e.g. "skill",
 * "knowledge", "memory"). Used by `akm info` to break down the aggregate
 * `indexStats.entryCount`.
 */
export function getEntryCountByType(db: Database): Record<string, number> {
  const rows = db.prepare("SELECT type, COUNT(*) AS cnt FROM entries GROUP BY type").all() as Array<{
    type: string;
    cnt: number;
  }>;
  const out: Record<string, number> = {};
  for (const row of rows) {
    out[row.type] = row.cnt;
  }
  return out;
}

export function getEmbeddableEntryCount(db: Database): number {
  return getEntryCount(db);
}

/** Read one bounded candidate batch using the same mapper as browse. */
export function getEntriesByIds(db: Database, ids: readonly number[]): DbIndexedEntry[] {
  const entries: DbIndexedEntry[] = [];
  for (let offset = 0; offset < ids.length; offset += SQLITE_CHUNK_SIZE) {
    const chunk = ids.slice(offset, offset + SQLITE_CHUNK_SIZE);
    const rows = db
      .prepare(`SELECT ${ENTRY_COLUMNS} FROM entries WHERE id IN (${chunk.map(() => "?").join(",")})`)
      .all(...chunk) as EntryRow[];
    for (const row of rows) {
      const entry = rowToIndexedEntry(row, "getEntriesByIds");
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

export function getEntryById(
  db: Database,
  id: number,
):
  | {
      filePath: string;
      entry: IndexDocument;
      itemRef: string;
      bundleId: string;
      conceptId: string;
      adapterId: string;
    }
  | undefined {
  const row = db
    .prepare("SELECT file_path, document_json, item_ref, bundle_id, concept_id, adapter_id FROM entries WHERE id = ?")
    .get(id) as
    | {
        file_path: string;
        document_json: string;
        item_ref: string;
        bundle_id: string;
        concept_id: string;
        adapter_id: string;
      }
    | undefined;
  if (!row) return undefined;
  // Guard against corrupt JSON
  let entry: IndexDocument;
  try {
    entry = JSON.parse(row.document_json) as IndexDocument;
  } catch {
    warn(`[db] getEntryById: skipping entry id=${id} — corrupt document_json`);
    return undefined;
  }
  return {
    filePath: storedFilePath(row.file_path, entry),
    entry,
    itemRef: row.item_ref,
    bundleId: row.bundle_id,
    conceptId: row.concept_id,
    adapterId: row.adapter_id,
  };
}

/** The `item_ref` of every id that has an entry row. */
export function getEntryRefs(db: Database, ids: readonly number[]): Map<number, string> {
  const out = new Map<number, string>();
  for (let i = 0; i < ids.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + SQLITE_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = db.prepare(`SELECT id, item_ref FROM entries WHERE id IN (${placeholders})`).all(...chunk) as Array<{
      id: number;
      item_ref: string;
    }>;
    for (const row of rows) out.set(row.id, row.item_ref);
  }
  return out;
}

export function getEntriesByDir(db: Database, dirPath: string): DbIndexedEntry[] {
  return parseEntryRows(selectRowsInDirectory<EntryRow>(db, dirPath, ENTRY_COLUMNS), "getEntriesByDir");
}

/** Exact physical files for the lazy bundle browser; no descendant scan or content read. */
export function getAssetRefsForFiles(
  db: Database,
  filePaths: readonly string[],
  bundleId: string,
): Map<string, Array<{ ref: string; type: string }>> {
  const result = new Map<string, Array<{ ref: string; type: string }>>();
  for (let i = 0; i < filePaths.length; i += SQLITE_CHUNK_SIZE) {
    const chunk = filePaths.slice(i, i + SQLITE_CHUNK_SIZE);
    // `+bundle_id` keeps SQLite on the file paths' index: by the bundle's it reads every row of the bundle.
    const rows = db
      .prepare(
        `SELECT file_path, item_ref, type FROM entries WHERE +bundle_id = ? AND file_path IN (${chunk.map(() => "?").join(",")}) ORDER BY item_ref`,
      )
      .all(bundleId, ...chunk) as Array<{ file_path: string; item_ref: string; type: string }>;
    for (const row of rows) {
      const assets = result.get(row.file_path) ?? [];
      assets.push({ ref: row.item_ref, type: row.type });
      result.set(row.file_path, assets);
    }
  }
  return result;
}

/** Return every directory previously indexed for one canonical bundle. */
export function getIndexedDirPathsByBundleId(db: Database, bundleId: string): string[] {
  const rows = db.prepare("SELECT file_path FROM entries WHERE bundle_id = ?").all(bundleId) as Array<{
    file_path: string;
  }>;
  return [...new Set(rows.map((row) => path.dirname(row.file_path)))];
}

/** Return every persisted bundle owner for one physical directory. */
export function getIndexedBundleIdsByDir(db: Database, dirPath: string): string[] {
  const rows = selectRowsInDirectory<{ bundle_id: string; file_path: string }>(db, dirPath, "bundle_id, file_path");
  return [...new Set(rows.map((row) => row.bundle_id))];
}

/**
 * Resolve a single `entries.id` by exact `file_path` (the canonical on-disk
 * path), or `undefined` if no row matches.
 *
 * Lifted verbatim from the inline `SELECT id FROM entries WHERE
 * file_path = ? LIMIT 1` in commands/search.ts so all `entries` SQL lives in
 * this module. The result is a plain number materialised before return —
 * nothing lazy crosses a connection boundary.
 */
export function getEntryIdByFilePath(db: Database, filePath: string): number | undefined {
  const row = db.prepare("SELECT id FROM entries WHERE file_path = ? LIMIT 1").get(filePath) as
    | { id: number }
    | undefined;
  return row?.id;
}

/**
 * Set of every non-empty `entries.file_path` currently indexed (across all
 * stashes/sources). Used by staleness detection to spot files that exist on
 * disk but were never indexed — a clock-independent signal for newly-added
 * assets that an mtime-vs-builtAt comparison can miss when the two clocks
 * (filesystem vs wall-clock) are skewed within the same millisecond.
 */
export function getIndexedFilePaths(db: Database): Set<string> {
  const rows = db
    .prepare("SELECT DISTINCT file_path FROM entries WHERE file_path IS NOT NULL AND file_path <> ''")
    .all() as Array<{
    file_path: string;
  }>;
  return new Set(rows.map((r) => r.file_path));
}

/**
 * Resolve a single `entries.file_path` by primary key, or `undefined` if no
 * row matches.
 *
 * Lifted verbatim from the inline `SELECT file_path FROM entries WHERE
 * id = ?` in commands/feedback-cli.ts. Unlike {@link getEntryById}, this does
 * NOT parse `document_json`, so a row with corrupt JSON still yields its path —
 * preserving feedback-cli's pre-extraction behaviour byte-for-byte.
 */
export function getEntryFilePathById(db: Database, id: number): string | undefined {
  const row = db.prepare("SELECT file_path FROM entries WHERE id = ?").get(id) as { file_path: string } | undefined;
  return row?.file_path;
}

// ── Indexer-phase helpers (moved from indexer.ts) ────────────────────────────

/**
 * Look up an entry `id` by a new-grammar `[bundle//]conceptId` ref, resolving
 * against the canonical stored `item_ref`. Returns `{ id }` or `null`.
 */
export function getEntryByRef(db: Database, ref: string): { id: number } | null {
  const id = findEntryIdByRef(db, ref);
  return id === undefined ? null : { id };
}

/**
 * A snapshot of every `item_ref` currently in `entries`, for batched liveness
 * checks against many candidate refs — one query instead of one
 * `getEntryByRef` round trip per candidate (the orphan-state GC pass,
 * `loop-stages.ts` `runOrphanStateGcPass`/`isStateRefLive`, would otherwise probe each
 * pending row individually). `conceptIds` holds the part of each `item_ref`
 * after its bundle prefix, for the bare-conceptId suffix match
 * `findEntryIdByBundleRef` does when a ref carries no bundle — bundle slugs
 * never contain `/` (`BUNDLE_SLUG_RE`), so an `item_ref` has exactly one
 * `bundle//conceptId` split and "ends with `//conceptId`" collapses to plain
 * set membership.
 */
export interface LiveRefSnapshot {
  itemRefs: ReadonlySet<string>;
  conceptIds: ReadonlySet<string>;
}

/** Build a {@link LiveRefSnapshot} from the current `entries` table. */
export function getLiveRefSnapshot(db: Database): LiveRefSnapshot {
  const rows = db.prepare("SELECT item_ref FROM entries").all() as { item_ref: string }[];
  const itemRefs = new Set<string>();
  const conceptIds = new Set<string>();
  for (const { item_ref } of rows) {
    itemRefs.add(item_ref);
    const boundary = item_ref.indexOf("//");
    if (boundary >= 0) conceptIds.add(item_ref.slice(boundary + 2));
  }
  return { itemRefs, conceptIds };
}

/**
 * `getEntryByRef`'s liveness check (bundle-qualified exact match, or bare
 * `//conceptId` suffix match across bundles, as written) against a prebuilt
 * {@link LiveRefSnapshot} instead of the database — no query per call.
 */
export function isRefLiveInSnapshot(snapshot: LiveRefSnapshot, ref: string): boolean {
  const parsed = parseBundleRef(ref);
  if (parsed.bundle !== undefined) return snapshot.itemRefs.has(heldAssetRef(parsed.bundle, parsed.conceptId));
  return snapshot.conceptIds.has(parsed.conceptId);
}

/**
 * The fully-qualified `item_ref` (`<bundle>//<conceptId>`, the durable stored
 * spelling) for an entry `id`, or `null` when the row is gone.
 * The usage-event / salience / feedback writers derive the durable
 * key from this so a stored key is always the resolved entry's canonical ref,
 * never raw input (durable keys are never derived from input).
 */
export function getItemRefById(db: Database, id: number): string | null {
  const row = db.prepare("SELECT item_ref FROM entries WHERE id = ?").get(id) as { item_ref: string } | undefined;
  return row?.item_ref ?? null;
}

/**
 * Resolve a `usage_events.entry_ref` to its live `entries.id`. `entry_ref` is
 * the fully-qualified `bundle//conceptId` `item_ref` spelling, so this keys
 * directly on the globally-unique `item_ref`. Bare durable refs are invalid and
 * remain detached.
 */
function resolveUsageEventEntryId(db: Database, ref: string): number | undefined {
  if (parseBundleRef(ref).bundle === undefined) return undefined;
  return findEntryIdByRef(db, ref);
}

/**
 * Re-link detached usage_events to their current entry_ids via entry_ref.
 *
 * After a full rebuild, entry IDs change. This restores each event's link
 * using the stable `entry_ref` column so usage history survives a reindex.
 *
 * Cross-DB: `usage_events` lives in `stateDb` while `entries`
 * lives in `indexDb`. The stale-id null-out (not a single-DB
 * `NOT IN (SELECT id FROM entries)`) is done in two bounded passes — the set of
 * distinct linked entry_ids in usage_events is small — and the re-resolution
 * reads `entries` from `indexDb`.
 */
export function relinkUsageEvents(indexDb: Database, stateDb: Database): void {
  bestEffort(() => {
    // Step 1: null out stale entry_ids (entry was deleted, re-keyed, etc).
    // Leaving them in place would let `recomputeUtilityScores` aggregate by an
    // entry_id that no longer exists in `entries`, then trip the FK constraint
    // on the utility_scores INSERT and roll back the entire finalize
    // transaction. Nulled rows can be re-resolved by step 2 below; events whose
    // entry is permanently gone simply stay null and age out via retention.
    const linkedRows = stateDb
      .prepare("SELECT DISTINCT entry_id AS id, entry_ref AS ref FROM usage_events WHERE entry_id IS NOT NULL")
      .all() as Array<{ id: number; ref: string | null }>;
    const entryIdentity = indexDb.prepare("SELECT item_ref AS itemRef FROM entries WHERE id = ?");
    const staleLinks = linkedRows.filter(({ id, ref }) => {
      const live = entryIdentity.get(id) as { itemRef: string } | null | undefined;
      return live == null || (ref !== null && live.itemRef !== ref);
    });
    if (staleLinks.length > 0) {
      const nullOut = stateDb.prepare("UPDATE usage_events SET entry_id = NULL WHERE entry_id = ? AND entry_ref IS ?");
      const nullTx = stateDb.transaction(() => {
        for (const { id, ref } of staleLinks) nullOut.run(id, ref);
      });
      nullTx();
    }

    // Step 2: re-resolve each fully-qualified ref. Bare rows are not current
    // durable identities and remain detached.
    const refs = stateDb
      .prepare("SELECT DISTINCT entry_ref AS ref FROM usage_events WHERE entry_id IS NULL AND entry_ref IS NOT NULL")
      .all() as { ref: string }[];

    const update = stateDb.prepare("UPDATE usage_events SET entry_id = ? WHERE entry_ref = ? AND entry_id IS NULL");
    const relinkTx = stateDb.transaction(() => {
      for (const { ref } of refs) {
        let id: number | undefined;
        try {
          id = resolveUsageEventEntryId(indexDb, ref);
        } catch (err) {
          if (err instanceof Error && err.name === "UsageError") continue;
          throw err;
        }
        if (id !== undefined) update.run(id, ref);
      }
    });
    relinkTx();
  }, "usage_events table may not exist yet during entry_id re-resolution");
}
