// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm lint` reads each file once for all its checks, and a command that lists one type neither walks the rest of the
 * bundle nor asks the index about each asset on its own. One improve plan lists the library once and opens state.db
 * once. What is counted is the reads, never the time taken.
 */

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmImprove } from "../../src/commands/improve/improve";
import { akmLint } from "../../src/commands/lint";
import { listProposals } from "../../src/commands/proposal/repository";
import { AssetBundle, assetBundleOf } from "../../src/core/assets/bundle";
import { saveConfig } from "../../src/core/config/config";
import { listEnvsRecursive, listSecrets } from "../../src/core/env-secret-ref";
import { akmIndex } from "../../src/indexer/indexer";
import { getStateDbPath, openStateDatabase } from "../../src/storage/state-db";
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

  test("checking many assets, each in its own folder, goes through them once, not once for each", async () => {
    const steps = async (assets: number): Promise<number> => {
      const edits = Array.from({ length: assets }, (_, i) => ({
        conceptId: `skills/check-${i}`,
        op: "create" as const,
        content: `---\nname: check-${i}\ndescription: check ${i}\nupdated: 2026-01-01\n---\n# Check ${i}\n`,
      }));
      const spy = spyOn(path.posix, "dirname");
      try {
        await assetBundleOf({ name: "stash", path: storage.stashDir }).validate(edits, {});
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    const few = await steps(ASSETS / 3);
    expect(few).toBeGreaterThan(0);
    // Three times the assets take three times the steps.
    expect(await steps(ASSETS)).toBeLessThan(4 * few);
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

/** How often `run` lists the whole library, reads the whole index, checks state.db's migrations, and copies state.db. */
async function planCosts(run: () => Promise<unknown>) {
  const list = spyOn(AssetBundle.prototype, "list");
  const prepare = spyOn(Database.prototype, "prepare");
  try {
    await run();
    const statements = prepare.mock.calls.map(([sql]) => String(sql).replace(/\s+/g, " "));
    const count = (pattern: RegExp): number => statements.filter((sql) => pattern.test(sql)).length;
    return {
      libraryListings: list.mock.calls.filter(([type, folder]) => type === undefined && folder === undefined).length,
      folderListings: list.mock.calls.flatMap(([, folder]) => folder ?? []),
      indexReads: count(/^SELECT .*document_json FROM entries$/),
      ledgerChecks: count(/^SELECT id FROM schema_migrations/),
      copies: count(/^VACUUM INTO/),
    };
  } finally {
    list.mockRestore();
    prepare.mockRestore();
  }
}

describe("what one improve plan reads", () => {
  beforeEach(() =>
    saveConfig({
      ...makeConfig(storage.stashDir),
      configVersion: "0.9.0",
      semanticSearchMode: "off",
      connections: { test: { endpoint: "https://example.test/v1/chat/completions", models: { fast: "test" } } },
    }),
  );

  // A row filed under the bundle's directory, as before the bundle was configured, is read from a converted copy.
  const fileRunUnderDirectory = (): void => {
    const db = openStateDatabase(getStateDbPath());
    db.prepare(
      "INSERT INTO proposals (id, bundle_id, ref, status, source, created_at, updated_at, content) VALUES ('p', ?, 'memories/note-1', 'rejected', 'propose', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'x')",
    ).run(storage.stashDir);
    db.close();
  };
  const plan = (scope?: string) => planCosts(() => akmImprove({ scope, dryRun: true, stashDir: storage.stashDir }));

  test("a plan over the whole library lists it once, and copies state.db once when a copy is needed", async () => {
    openStateDatabase(getStateDbPath()).close();
    const costs = { libraryListings: 1, folderListings: ["memories"], indexReads: 1, ledgerChecks: 1, copies: 0 };
    expect(await plan()).toEqual(costs);
    fileRunUnderDirectory();
    expect(await plan()).toMatchObject({ ...costs, ledgerChecks: expect.any(Number), copies: 1 });
  });

  test("a plan for one ref lists the library once, for the memory pool and the lint counts, and never reads the whole index", async () => {
    openStateDatabase(getStateDbPath()).close();
    expect(await plan("knowledge/doc-3")).toEqual({
      libraryListings: 1,
      folderListings: [],
      indexReads: 0,
      ledgerChecks: 1,
      copies: 0,
    });
  });

  test("a filter by ref over the proposals lists no bundle", async () => {
    fileRunUnderDirectory();
    const costs = await planCosts(async () => {
      for (let i = 0; i < 10; i++) listProposals(storage.stashDir, { ref: `memories/note-${i}` });
    });
    expect(costs).toMatchObject({ libraryListings: 0, folderListings: [], copies: 0 });
  });
});
