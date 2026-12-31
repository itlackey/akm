// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Reads over every row of the index, for lists and counts: none of them copies or parses a whole stored document. */

import type { IndexDocument } from "../../core/asset/index-document";
import { warn } from "../../core/warn";
import type { Database } from "../database";
import { type EntryRow, storedFilePath } from "./index-entry-mapper";
import type { DbIndexedEntry } from "./index-entry-types";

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
export type EntryHead = Pick<IndexDocument, (typeof HEAD_FIELDS)[number] | "frontmatter" | "toc" | "fileModified">;

/**
 * Every entry, or those of a type, with its {@link EntryHead}: for a list, which reads the whole document only of the
 * rows it shows. SQLite takes the fields out, so the text of every asset is not copied and parsed to be dropped.
 * Of the frontmatter only `project`, which says where a rule applies, is read, unless `frontmatter` asks for all of it.
 * `described` reads what the map shows of every asset instead: what its title comes from, and when its file changed.
 */
export function listEntryHeads(
  db: Database,
  options: { type?: string; excludeTypes?: readonly string[]; frontmatter?: boolean; described?: boolean } = {},
): Array<Omit<DbIndexedEntry, "entry" | "contentHash"> & { entry: EntryHead }> {
  const { type, excludeTypes = [], frontmatter, described } = options;
  const fields = described ? ([...HEAD_FIELDS, "toc", "fileModified"] as const) : HEAD_FIELDS;
  const one = type !== undefined && type !== "any";
  const types = one ? [type] : excludeTypes;
  const paths = [
    ...["fileless", ...fields].map((field) => `$.${field}`),
    frontmatter ? "$.frontmatter" : described ? "$.frontmatter.title" : "$.frontmatter.project",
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
    if (held !== null) entry.frontmatter = frontmatter ? held : described ? { title: held } : { project: held };
    fields.forEach((field, i) => {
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

/** How many entries each bundle holds of each type. */
export function countEntriesByBundle(db: Database) {
  return db
    .prepare<{ bundleId: string; type: string; count: number }>(
      "SELECT bundle_id AS bundleId, type, COUNT(*) AS count FROM entries GROUP BY bundle_id, type ORDER BY MIN(id)",
    )
    .all();
}

/** Whether the index has a row of `bundleId` for the file. */
export function holdsFile(db: Database, bundleId: string, filePath: string): boolean {
  const rows = db.prepare<{ bundleId: string }>("SELECT bundle_id AS bundleId FROM entries WHERE file_path = ?");
  return rows.all(filePath).some((row) => row.bundleId === bundleId);
}
