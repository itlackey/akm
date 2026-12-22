// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The state.db baseline: migrations 001–029 are one step that creates the schema an install at the migration floor
 * (0.9.32) has. `state-v0.9.32.sql` is that schema as the real 001–029 sequence built it. A fresh database and a
 * database at the floor end with the same schema; a ledger below the floor is refused before anything changes.
 */

import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { belowFloorRemedy, MIGRATION_FLOOR } from "../../../src/core/migration-floor";
import { type Database, openDatabase } from "../../../src/storage/database";
import { runMigrations } from "../../../src/storage/sqlite-migrations";
import { STATE_BASELINE_IDS, STATE_MIGRATIONS } from "../../../src/storage/state/migrations";
import { listPendingStateMigrations, openStateDatabase } from "../../../src/storage/state-db";

const FIXTURE = fs.readFileSync(
  path.join(import.meta.dir, "../../fixtures/previous-release-corpus/state-v0.9.32.sql"),
  "utf8",
);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function statePath(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akm-state-baseline-"));
  roots.push(root);
  return path.join(root, "state.db");
}

/** A state.db as 0.9.32 left it: the fixture's schema and ledger. */
function databaseAtFloor(file: string): void {
  const db = openDatabase(file);
  db.exec(FIXTURE);
  db.close();
}

const squash = (sql: string) => sql.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();

/** Tables (columns, keys, CHECKs, foreign keys), indexes and triggers, independent of how the DDL was formatted. */
function schemaOf(db: Database): Record<string, unknown> {
  const objects = db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>;
  const schema: Record<string, unknown> = {};
  for (const { type, name, tbl_name, sql } of objects) {
    if (type === "table") {
      schema[`table ${name}`] = {
        columns: db.prepare(`PRAGMA table_xinfo("${name}")`).all(),
        foreignKeys: db.prepare(`PRAGMA foreign_key_list("${name}")`).all(),
        checks: (squash(sql ?? "").match(/CHECK \((?:[^()]|\([^()]*\))*\)/g) ?? []).sort(),
      };
    } else if (type === "index") {
      schema[`index ${name}`] = {
        table: tbl_name,
        columns: db.prepare(`PRAGMA index_xinfo("${name}")`).all(),
        // Uniqueness, and a partial index's WHERE clause.
        sql: sql === null ? null : squash(sql).replace(/^CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?/, "$1"),
      };
    } else {
      schema[`${type} ${name}`] = { table: tbl_name, sql: sql === null ? null : squash(sql) };
    }
  }
  return schema;
}

function withDb<T>(file: string, fn: (db: Database) => T): T {
  const db = openDatabase(file, { readonly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

const ledger = (db: Database) =>
  (db.prepare("SELECT id FROM schema_migrations ORDER BY rowid").all() as Array<{ id: string }>).map((row) => row.id);

describe("state.db baseline at the migration floor", () => {
  test("the baseline's ledger ids are the floor's ledger, as 0.9.32 recorded it", () => {
    expect(STATE_BASELINE_IDS).toHaveLength(MIGRATION_FLOOR.stateLedgerLength);
    expect(STATE_MIGRATIONS.slice(0, STATE_BASELINE_IDS.length).map((migration) => migration.id)).toEqual([
      ...STATE_BASELINE_IDS,
    ]);
    const file = statePath();
    databaseAtFloor(file);
    expect(withDb(file, ledger)).toEqual([...STATE_BASELINE_IDS]);
  });

  test("the baseline creates the schema the real 001–029 sequence built", () => {
    const baseline = openDatabase(":memory:");
    const atFloor = openDatabase(":memory:");
    try {
      runMigrations(baseline, STATE_MIGRATIONS.slice(0, STATE_BASELINE_IDS.length));
      atFloor.exec(FIXTURE);
      expect(schemaOf(baseline)).toEqual(schemaOf(atFloor));
      expect(ledger(baseline)).toEqual(ledger(atFloor));
    } finally {
      baseline.close();
      atFloor.close();
    }
  });

  test("a fresh database and a database at the floor end with the same schema and ledger", () => {
    const fresh = statePath();
    openStateDatabase(fresh).close();
    const upgraded = statePath();
    databaseAtFloor(upgraded);
    openStateDatabase(upgraded).close();

    const allIds = STATE_MIGRATIONS.map((migration) => migration.id);
    expect(withDb(fresh, ledger)).toEqual(allIds);
    expect(withDb(upgraded, ledger)).toEqual(allIds);
    expect(withDb(fresh, schemaOf)).toEqual(withDb(upgraded, schemaOf));
  });

  test("a database at the floor re-runs no baseline id", () => {
    const file = statePath();
    databaseAtFloor(file);
    expect(listPendingStateMigrations(file)).toEqual(
      STATE_MIGRATIONS.slice(STATE_BASELINE_IDS.length).map((migration) => migration.id),
    );
  });

  test("a ledger below the floor is refused with the floor's remedy, and nothing is changed", () => {
    const file = statePath();
    databaseAtFloor(file);
    const db = openDatabase(file);
    db.exec(`DELETE FROM schema_migrations WHERE id IN ('028-improve-ledger', '029-improve-ledger-content-hash')`);
    db.close();
    const before = withDb(file, (handle) => ({ ledger: ledger(handle), schema: schemaOf(handle) }));
    const remedy = belowFloorRemedy(`The state database ${file}`);

    expect(() => listPendingStateMigrations(file)).toThrow(remedy);
    expect(() => openStateDatabase(file)).toThrow(remedy);

    expect(withDb(file, (handle) => ({ ledger: ledger(handle), schema: schemaOf(handle) }))).toEqual(before);
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith(".bak"))).toEqual([]);
  });
});
