// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Rows migration 031 carried over keep the absolute root they were filed under in `bundle_id` (a migration cannot read
 * config). {@link convertPathBundleIds} rewrites each root a configured bundle is at to that bundle's id
 * (`bundleAtDir`), in one transaction, when the state opener has a config to read. A row whose directory no configured
 * bundle has keeps its path, as `state.db` always filed it, and is rewritten on a later open once a bundle is
 * configured at that directory; `akm doctor` reports such rows (`state-unknown-bundle`). The conversion is
 * idempotent: it touches only a value that is a path, and an id never is (a bundle name holds no `/`, `\` or `:`).
 */

import { loadConfig } from "../../core/config/config";
import { bundleAtDir } from "../../core/config/config-sources";
import { rethrowIfTestIsolationError } from "../../core/errors";
import { BUNDLE_ID_COLUMNS, isPathKey } from "../bundle-id-columns";
import type { Database } from "../database";
import { tableExists } from "../repositories/index-entry-schema";
import { withImmediateTransaction } from "../sqlite-transaction";

/** The distinct values of a bundle-id column that are roots, oldest first by rowid: when two roots of one bundle both hold the same ledger key, the last write wins. */
function pathKeys(db: Database, table: string, column: string): string[] {
  // A damaged state.db without the table has no rows to move; who reads the table reports it.
  if (!tableExists(db, table)) return [];
  const values = db
    .prepare(`SELECT ${column} AS value FROM ${table} GROUP BY ${column} ORDER BY MAX(rowid) ASC`)
    .all() as Array<{ value: string }>;
  return values.map(({ value }) => value).filter(isPathKey);
}

interface PathBundleMove {
  table: string;
  column: string;
  root: string;
  id: string;
}

/** The root-valued `bundle_id`s whose directory a configured bundle is at, with that bundle's id; none when the config cannot be read. */
export function pathBundleMoves(db: Database): PathBundleMove[] {
  const rooted = BUNDLE_ID_COLUMNS.flatMap(({ table, column }) =>
    pathKeys(db, table, column).map((root) => ({ table, column, root })),
  );
  if (rooted.length === 0) return [];
  try {
    const config = loadConfig({ warn: false });
    return rooted.flatMap((key) => {
      const id = bundleAtDir(config, key.root);
      return id === undefined ? [] : [{ ...key, id }];
    });
  } catch (error) {
    rethrowIfTestIsolationError(error);
    return [];
  }
}

/**
 * Rewrite every root-valued `bundle_id` of `state.db` whose directory a configured bundle is at to that bundle's id. A
 * root no configured bundle is at stays as it is, and is looked at again on a later open (the directory may be
 * configured by then); so do all rows when the config cannot be read. Writes nothing when no root matches.
 */
export function convertPathBundleIds(db: Database): void {
  const moves = pathBundleMoves(db);
  if (moves.length === 0) return;
  withImmediateTransaction(db, () => {
    for (const { table, column, root, id } of moves) {
      db.prepare(`UPDATE OR REPLACE ${table} SET ${column} = ? WHERE ${column} = ?`).run(id, root);
    }
  });
}
