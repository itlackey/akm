// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm lint` reads each file once for all its checks, and a command that lists one type neither walks the rest of the
 * bundle nor asks the index about each asset on its own. What is counted is the reads, never the time taken.
 */

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmLint } from "../../src/commands/lint";
import { saveConfig } from "../../src/core/config/config";
import { listEnvsRecursive, listSecrets } from "../../src/core/env-secret-ref";
import { akmIndex } from "../../src/indexer/indexer";
import { list as listTasks } from "../../src/workspace/tasks";
import { makeConfig } from "../_helpers/factories";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";

const ASSETS = 30;

let storage: IsolatedAkmStorage;

beforeEach(async () => {
  storage = withIsolatedAkmStorage();
  saveConfig({ ...makeConfig(storage.stashDir), configVersion: "0.9.0", semanticSearchMode: "off" });
  for (let i = 0; i < ASSETS; i++) {
    write(`knowledge/doc-${i}.md`, `---\ndescription: doc ${i}\nupdated: 2026-01-01\n---\n# Doc ${i}\n`);
    write(`memories/note-${i}.md`, `---\ndescription: note ${i}\nupdated: 2026-01-01\n---\nThe note says ${i}.\n`);
  }
  write("tasks/nightly.yml", 'version: 4\nrun: akm index\nschedule: "0 3 * * *"\n');
  write("env/prod.env", "REGION=eu\n");
  // An env file is an env asset wherever it sits.
  write("services/env/app.env", "PORT=1\n");
  write("secrets/token", "value\n");
  await akmIndex({ stashDir: storage.stashDir, full: true });
});
afterEach(() => storage.cleanup());

function write(relative: string, content: string): void {
  const file = path.join(storage.stashDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

/** The bundle files `run` calls `method` of `fs` on, relative to the bundle, one entry per call. */
async function calls(method: "readFileSync" | "readdirSync", run: () => unknown): Promise<string[]> {
  const spy = spyOn(fs, method);
  try {
    await run();
    return spy.mock.calls
      .map(([file]) => path.relative(storage.stashDir, String(file)))
      .filter((relative) => !relative.startsWith(".."));
  } finally {
    spy.mockRestore();
  }
}

describe("what a command reads of a bundle", () => {
  test("akm lint reads each file once", async () => {
    const read = await calls("readFileSync", () => akmLint({ fix: false, dir: storage.stashDir }));
    const docs = read.filter((file) => file.startsWith("knowledge/doc-") || file.startsWith("memories/note-"));
    expect(new Set(docs).size).toBe(2 * ASSETS);
    expect(docs).toHaveLength(2 * ASSETS);
  });

  test("the tasks page and the secret list walk their own folder only", async () => {
    let tasks: string[] = [];
    let secrets: string[] = [];
    const walked = await calls("readdirSync", () => {
      tasks = listTasks().tasks.map(({ id }) => id);
      secrets = listSecrets().map(({ ref }) => ref);
    });
    expect(tasks).toEqual(["nightly"]);
    expect(secrets).toEqual(["secrets/token"]);
    expect(walked).toContain("tasks");
    expect(walked.filter((folder) => !/^(tasks|secrets)?$/.test(folder))).toEqual([]);
  });

  test("the env list asks the index once for every asset's type", async () => {
    const prepare = spyOn(Database.prototype, "prepare");
    try {
      const names = listEnvsRecursive().map(({ ref }) => ref);
      expect(names).toEqual(["env/prod", "services/env/app"]);
      expect(prepare.mock.calls.length).toBeGreaterThan(0);
      expect(prepare.mock.calls.length).toBeLessThan(ASSETS);
    } finally {
      prepare.mockRestore();
    }
  });
});
