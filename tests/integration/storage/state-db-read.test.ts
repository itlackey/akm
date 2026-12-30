// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { openStateDatabase, openStateForReading } from "../../../src/storage/state-db";
import { makeSandboxDir } from "../../_helpers/sandbox";

describe("openStateForReading", () => {
  test("reads a current state.db where it is, committed WAL frames included, and copies nothing", () => {
    const fixture = makeSandboxDir("akm-state-read-wal");
    const dbPath = path.join(fixture.dir, "state.db");
    const live = openStateDatabase(dbPath);
    const temporary = spyOn(fs, "mkdtempSync");
    try {
      live.exec("CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('committed-in-wal')");
      // Not yet checkpointed: the row exists only in the WAL.
      expect(fs.statSync(`${dbPath}-wal`).size).toBeGreaterThan(0);
      const db = openStateForReading(dbPath);
      try {
        expect(db?.prepare("SELECT v FROM t").all()).toEqual([{ v: "committed-in-wal" }]);
        expect(() => db?.exec("INSERT INTO t VALUES ('x')")).toThrow(/readonly/);
      } finally {
        db?.close();
      }
      expect(temporary).not.toHaveBeenCalled();
    } finally {
      temporary.mockRestore();
      live.close();
      fixture.cleanup();
    }
  });

  test("a database with a pending migration is read from a migrated copy, which closing removes", () => {
    const fixture = makeSandboxDir("akm-state-read-copy");
    const dbPath = path.join(fixture.dir, "state.db");
    const source = new Database(dbPath);
    source.exec("CREATE TABLE held(value TEXT); INSERT INTO held VALUES ('preserve')");
    source.close();

    const listenersBefore = process.listenerCount("exit");
    const temporary = spyOn(fs, "mkdtempSync");
    const db = openStateForReading(dbPath);
    const copy = temporary.mock.results[0]?.value as string;
    temporary.mockRestore();
    try {
      expect(db?.prepare("SELECT value FROM held").all()).toEqual([{ value: "preserve" }]);
      expect(db?.prepare("SELECT count(*) AS n FROM proposals").get()).toEqual({ n: 0 });
      expect(process.listenerCount("exit")).toBe(listenersBefore + 1);
      expect(fs.existsSync(copy)).toBe(true);
      db?.close();
      expect(fs.existsSync(copy)).toBe(false);
      expect(process.listenerCount("exit")).toBe(listenersBefore);
      expect(() => db?.close()).not.toThrow();
      const after = new Database(dbPath, { readonly: true });
      expect(after.query("SELECT name FROM sqlite_master").all()).toEqual([{ name: "held" }]);
      after.close();
    } finally {
      db?.close();
      fixture.cleanup();
    }
  });

  test("there is nothing to read without a state.db, and none is made", () => {
    const fixture = makeSandboxDir("akm-state-read-absent");
    const dbPath = path.join(fixture.dir, "state.db");
    expect(openStateForReading(dbPath)).toBeUndefined();
    expect(fs.existsSync(dbPath)).toBe(false);
    fixture.cleanup();
  });
});

/**
 * What another process sees when it asks for exclusive access to `dbPath`
 * right now: `"acquired"`, or `"blocked: <SQLite error>"`.
 *
 * `PRAGMA locking_mode=EXCLUSIVE` makes a WAL-mode connection take the
 * database file's EXCLUSIVE lock on its first read, which fails with
 * SQLITE_BUSY for as long as any other process holds that file's SHARED lock.
 * Deliberately not `PRAGMA journal_mode=DELETE`: SQLite 3.51+ also consults the
 * `-shm` dead-man-switch lock there, which hides a lost SHARED lock.
 */
function exclusiveAccessFromAnotherProcess(dbPath: string): string {
  const script = `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.PROBE_DB);
    db.exec("PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE");
    try {
      db.prepare("SELECT count(*) FROM sqlite_master").get();
      console.log("acquired");
    } catch (error) {
      console.log("blocked: " + error.message);
    }
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    env: { ...process.env, PROBE_DB: dbPath },
  });
  return result.stdout.trim() || `probe produced no output (status ${result.status}): ${result.stderr.trim()}`;
}

// POSIX advisory locks belong to the process: closing ANY descriptor for a file
// drops every lock the process holds on it. Windows locks belong to the handle,
// so there is nothing to lose there.
const posixLockTest = process.platform === "win32" ? test.skip : test;

describe("another open of state.db keeps the process's own SQLite locks", () => {
  posixLockTest("control: a raw open/close of a live database in this process drops its SQLite lock", () => {
    const fixture = makeSandboxDir("akm-state-read-lock-control");
    const dbPath = path.join(fixture.dir, "state.db");
    const live = openStateDatabase(dbPath);
    try {
      expect(exclusiveAccessFromAnotherProcess(dbPath)).toStartWith("blocked:");
      fs.closeSync(fs.openSync(dbPath, "r"));
      expect(exclusiveAccessFromAnotherProcess(dbPath)).toBe("acquired");
    } finally {
      try {
        live.close();
      } catch {
        // The lock this test deliberately dropped can make the close complain.
      }
      fixture.cleanup();
    }
  });

  posixLockTest("openStateForReading does not drop the lock of a connection in the same process", () => {
    const fixture = makeSandboxDir("akm-state-read-lock");
    const dbPath = path.join(fixture.dir, "state.db");
    // Stands in for `akm improve`'s long-lived `eventsDb`.
    const live = openStateDatabase(dbPath);
    try {
      live.exec("CREATE TABLE lock_probe(v TEXT); INSERT INTO lock_probe VALUES ('x')");
      expect(exclusiveAccessFromAnotherProcess(dbPath)).toStartWith("blocked:");
      for (let i = 0; i < 3; i++) openStateForReading(dbPath)?.close();
      expect(exclusiveAccessFromAnotherProcess(dbPath)).toStartWith("blocked:");
    } finally {
      try {
        live.close();
      } catch {
        // Diagnostics for a lost lock are the assertion above; do not mask it.
      }
      fixture.cleanup();
    }
  });

  posixLockTest("a second openStateDatabase in the same process does not drop the first one's lock", () => {
    const fixture = makeSandboxDir("akm-state-read-lock-open");
    const dbPath = path.join(fixture.dir, "state.db");
    const live = openStateDatabase(dbPath);
    try {
      openStateDatabase(dbPath).close();
      expect(exclusiveAccessFromAnotherProcess(dbPath)).toStartWith("blocked:");
    } finally {
      try {
        live.close();
      } catch {
        // Diagnostics for a lost lock are the assertion above; do not mask it.
      }
      fixture.cleanup();
    }
  });
});
