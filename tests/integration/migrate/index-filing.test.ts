// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `indexFiling` step: this akm files some unchanged files differently from the akm that indexed them (a secret in
 * `secrets/commands/`, a note in a nested `skills` folder, the links in a Markdown file), and an incremental index
 * leaves an unchanged directory alone. The step rebuilds the index once.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { saveConfig } from "../../../src/core/config/config";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex } from "../../../src/indexer/indexer";
import { applyIndexFiling, inspectIndexFiling } from "../../../src/migrate/steps/index-filing/index-filing-migrate";
import { closeDatabase, openExistingDatabase } from "../../../src/storage/repositories/index-connection";
import { getAllEntries } from "../../../src/storage/repositories/index-entries-repository";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  saveConfig({
    semanticSearchMode: "off",
    bundles: { primary: { path: storage.stashDir, adapter: "akm", writable: true } },
    defaultBundle: "primary",
  });
});

afterEach(() => storage.cleanup());

function inIndex<T>(read: (db: ReturnType<typeof openExistingDatabase>) => T): T {
  const db = openExistingDatabase(getDbPath());
  try {
    return read(db);
  } finally {
    closeDatabase(db);
  }
}

const SECRET = path.join("secrets", "commands", "deploy.md");

function secretRow(): { type: string; text: string } | undefined {
  return inIndex((db) => {
    const row = getAllEntries(db).find((entry) => entry.filePath.endsWith(SECRET));
    return row && { type: row.entry.type, text: JSON.stringify(row.entry) };
  });
}

test("indexFiling rebuilds once an index an older akm filed, and a plain index does not", async () => {
  fs.mkdirSync(path.dirname(path.join(storage.stashDir, SECRET)), { recursive: true });
  fs.writeFileSync(path.join(storage.stashDir, SECRET), "---\ndescription: Deploy.\n---\nhunter2-value\n");
  fs.mkdirSync(path.join(storage.stashDir, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(storage.stashDir, "knowledge", "note.md"), "---\ndescription: Note.\n---\n# Note\n");
  await akmIndex({ stashDir: storage.stashDir });
  expect(secretRow()).toMatchObject({ type: "secret" });
  // An index this akm built in full is filed as this akm files.
  expect(inspectIndexFiling().status).toBe("current");

  // The index as an akm before 0.10.261214 left it: the secret filed as a command with its text, and no record of
  // how the index was filed. The directory state stays as written, as it does across an upgrade.
  inIndex((db) => {
    db.prepare(
      "UPDATE entries SET type = 'command', document_json = json_set(document_json, '$.type', 'command', '$.description', 'hunter2-value') WHERE file_path LIKE ?",
    ).run(`%${SECRET}`);
    db.prepare("DELETE FROM index_meta WHERE key = 'filing'").run();
  });

  await akmIndex({ stashDir: storage.stashDir });
  expect(secretRow()?.type).toBe("command");

  const before = inspectIndexFiling();
  expect(before.status).toBe("ready");
  expect(before.indexFiling.changed).toBe(1);

  expect((await applyIndexFiling()).status).toBe("current");
  expect(secretRow()?.type).toBe("secret");
  expect(secretRow()?.text).not.toContain("hunter2-value");
  expect(inspectIndexFiling().status).toBe("current");
});

test("indexFiling has nothing to do where there is no index, or an empty one", async () => {
  expect(inspectIndexFiling().status).toBe("current");
  await akmIndex({ stashDir: storage.stashDir });
  inIndex((db) => db.prepare("DELETE FROM index_meta WHERE key = 'filing'").run());
  expect(inspectIndexFiling().status).toBe("current");
});
