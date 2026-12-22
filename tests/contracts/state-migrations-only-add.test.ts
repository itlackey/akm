// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * An akm older than its state.db keeps working: the opener lets it through (`assertMigrationLedger`,
 * `src/storage/sqlite-migrations.ts`) and it runs its own statements on the tables it knows. Each plugin runs the
 * akm-cli it pins beside the akm on PATH, against the same data directory, so this is the ordinary case, not a
 * downgrade. It holds only while a migration takes away no table or column that the schema before it had, and adds
 * no column to an existing table that an older akm's INSERT, which does not name it, cannot leave out.
 */

import { describe, expect, test } from "bun:test";
import { type Database, openDatabase } from "../../src/storage/database";
import { runMigrations } from "../../src/storage/sqlite-migrations";
import { STATE_BASELINE_IDS, STATE_MIGRATIONS } from "../../src/storage/state/migrations";

interface Column {
  name: string;
  notnull: number;
  dflt_value: string | null;
}

function columnsByTable(db: Database): Map<string, Column[]> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  return new Map(
    tables.map(({ name }) => [
      name,
      db.prepare('SELECT name, "notnull", dflt_value FROM pragma_table_info(?)').all(name) as Column[],
    ]),
  );
}

// FLOOR(0.10.261131): 031 renamed `stash_dir`, which akm 0.10.261130 and older read and write, and it has shipped, so
// those releases cannot use proposals or improve state on a database past it (persisted-data-compat.md, `state.db`).
const SHIPPED_BREAKS = [
  "031-bundle-id-columns: improve_ledger: no such column: stash_dir",
  "031-bundle-id-columns: improve_ledger: new column bundle_id is NOT NULL with no default",
  "031-bundle-id-columns: improve_runs: no such column: stash_dir",
  "031-bundle-id-columns: improve_runs: new column bundle_id is NOT NULL with no default",
  "031-bundle-id-columns: proposals: no such column: stash_dir",
  "031-bundle-id-columns: proposals: new column bundle_id is NOT NULL with no default",
];

describe("state.db migrations only add", () => {
  test("after each migration, an akm that predates it can still read every column it knows and insert without the new ones", () => {
    const breaks: string[] = [];
    for (let index = STATE_BASELINE_IDS.length; index < STATE_MIGRATIONS.length; index++) {
      const id = STATE_MIGRATIONS[index]?.id;
      const db = openDatabase(":memory:");
      try {
        runMigrations(db, STATE_MIGRATIONS.slice(0, index));
        const before = columnsByTable(db);
        runMigrations(db, STATE_MIGRATIONS.slice(0, index + 1));
        const after = columnsByTable(db);
        for (const [table, columns] of before) {
          for (const column of columns) {
            // Bracket quoting: SQLite reads a double-quoted name it cannot find as a string literal.
            try {
              db.prepare(`SELECT [${column.name}] FROM [${table}] LIMIT 0`).all();
            } catch (error) {
              breaks.push(`${id}: ${table}: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          const known = new Set(columns.map((column) => column.name));
          for (const column of after.get(table) ?? []) {
            if (!known.has(column.name) && column.notnull && column.dflt_value === null) {
              breaks.push(`${id}: ${table}: new column ${column.name} is NOT NULL with no default`);
            }
          }
        }
      } finally {
        db.close();
      }
    }
    expect(breaks).toEqual(SHIPPED_BREAKS);
  });
});
