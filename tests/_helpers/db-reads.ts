// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Database } from "bun:sqlite";
import path from "node:path";

/** One statement run while {@link recordSql} was on: the database file's name, the SQL, and what it returned. */
export interface SqlCall {
  db: string;
  sql: string;
  rows: number;
  /** Characters and bytes of the text and blob columns returned. */
  bytes: number;
  /** Which transaction the statement ran in; absent when it committed on its own. */
  transaction?: number;
}

/**
 * Every statement `run` executes through bun:sqlite, on connections opened while it runs: how much work a read or a
 * write did, for a test that must not depend on time.
 */
export async function recordSql<T>(run: () => T | Promise<T>): Promise<{ result: T; calls: SqlCall[] }> {
  const calls: SqlCall[] = [];
  const prepare = Database.prototype.prepare;
  const exec = Database.prototype.exec;
  const transaction = Database.prototype.transaction;
  let transactions = 0;
  const sizeOf = (row: unknown) =>
    Object.values((row ?? {}) as object).reduce<number>(
      (sum, value) => sum + (typeof value === "string" || value instanceof Uint8Array ? value.length : 0),
      0,
    );
  const record = (db: Database, sql: string, rows: number, bytes: number) =>
    calls.push({
      db: path.basename(db.filename),
      sql: sql.replace(/\s+/g, " ").trim(),
      rows,
      bytes,
      ...(db.inTransaction ? { transaction: transactions } : {}),
    });
  Database.prototype.prepare = function (this: Database, sql: string, ...rest: []) {
    const statement = prepare.call(this, sql, ...rest);
    for (const method of ["all", "get", "run"] as const) {
      const original = statement[method] as (...params: unknown[]) => unknown;
      Object.defineProperty(statement, method, {
        value: (...params: unknown[]) => {
          const result = original.apply(statement, params);
          const rows = method === "run" ? [] : Array.isArray(result) ? result : result ? [result] : [];
          const bytes = rows.reduce<number>((sum, row) => sum + sizeOf(row), 0);
          record(this, sql, rows.length, bytes);
          return result;
        },
      });
    }
    return statement;
  } as typeof prepare;
  Database.prototype.exec = function (this: Database, sql: string, ...rest: []) {
    if (/^\s*BEGIN\b/i.test(sql)) transactions++;
    record(this, sql, 0, 0);
    return exec.call(this, sql, ...rest);
  } as typeof exec;
  Database.prototype.transaction = function (this: Database, body: (...args: unknown[]) => unknown) {
    return transaction.call(this, (...args: unknown[]) => {
      transactions++;
      return body(...args);
    });
  } as typeof transaction;
  try {
    return { result: await run(), calls };
  } finally {
    Database.prototype.prepare = prepare;
    Database.prototype.exec = exec;
    Database.prototype.transaction = transaction;
  }
}

/** The rows and bytes the recorded reads of one table returned. */
export function readsOf(calls: readonly SqlCall[], table: string): { rows: number; bytes: number } {
  const reads = calls.filter(({ sql }) => new RegExp(`^SELECT\\b.*\\bFROM ${table}\\b`, "i").test(sql));
  return { rows: reads.reduce((n, call) => n + call.rows, 0), bytes: reads.reduce((n, call) => n + call.bytes, 0) };
}
