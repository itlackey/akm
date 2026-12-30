// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** `openForReading` leaves the directory of the database it reads as it found it, whoever the database belongs to. */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OpenCodeProvider } from "../../../src/integrations/harnesses/opencode/session-log";
import { openDatabase } from "../../../src/storage/database";
import { openForReading } from "../../../src/storage/managed-db";
import { makeSandboxDir } from "../../_helpers/sandbox";

let fixture: ReturnType<typeof makeSandboxDir>;
let file: string;

beforeEach(() => {
  fixture = makeSandboxDir("akm-open-for-reading");
  file = path.join(fixture.dir, "opencode.db");
  const db = openDatabase(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t(v TEXT); INSERT INTO t VALUES ('saved')");
  db.close();
});
afterEach(() => fixture.cleanup());

/** Every file of the directory, by name and content; not `-shm`, whose lock bytes any reader changes. */
const files = (): Record<string, string> =>
  Object.fromEntries(
    fs
      .readdirSync(fixture.dir)
      .sort()
      .map((name) => [
        name,
        name.endsWith("-shm") ? "" : fs.readFileSync(path.join(fixture.dir, name)).toString("base64"),
      ]),
  );

function values(): unknown[] {
  const db = openForReading(file);
  try {
    expect(() => db.exec("INSERT INTO t VALUES ('written')")).toThrow(/readonly/);
    return (db.prepare("SELECT v FROM t").all() as Array<{ v: string }>).map(({ v }) => v);
  } finally {
    db.close();
  }
}

describe("openForReading", () => {
  test("a database nobody has open gets no -wal and no -shm", () => {
    const before = files();
    expect(values()).toEqual(["saved"]);
    expect(files()).toEqual(before);
  });

  test("the -wal a killed writer left is read, and not written into the database", () => {
    const killed = `
      const { Database } = require("bun:sqlite");
      const db = new Database(${JSON.stringify(file)});
      db.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO t VALUES ('in the wal')");
      process.kill(process.pid, "SIGKILL");
    `;
    spawnSync(process.execPath, ["-e", killed]);
    const before = files();
    expect(Object.keys(before)).toEqual(["opencode.db", "opencode.db-shm", "opencode.db-wal"]);
    expect(values()).toEqual(["saved", "in the wal"]);
    expect(files()).toEqual(before);
  });

  test("a database akm may not write is read, with nothing made beside it", () => {
    const before = files();
    // Not a mode change, which root ignores.
    const access = spyOn(fs, "accessSync").mockImplementation(() => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    });
    try {
      expect(values()).toEqual(["saved"]);
    } finally {
      access.mockRestore();
    }
    expect(files()).toEqual(before);
  });

  test("listing OpenCode's sessions leaves its directory as it was", async () => {
    const before = files();
    await new OpenCodeProvider().listSessions({ location: fixture.dir });
    expect(files()).toEqual(before);
  });
});
