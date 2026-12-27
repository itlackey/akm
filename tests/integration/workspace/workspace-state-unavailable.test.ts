// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** With no state.db nothing has been recorded: the reads are empty and create no file. One behind on migrations is reported as unavailable. */

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resetConfigCache } from "../../../src/core/config/config";
import { openDatabase } from "../../../src/storage/database";
import { runMigrations } from "../../../src/storage/sqlite-migrations";
import { STATE_MIGRATIONS } from "../../../src/storage/state/migrations";
import { getStateDbPath, openStateDatabase } from "../../../src/storage/state-db";
import { activity, assets, proposals } from "../../../src/workspace";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
beforeEach(() => {
  storage = withIsolatedAkmStorage();
  resetConfigCache();
});
afterEach(() => {
  resetConfigCache();
  storage.cleanup();
});

async function reads() {
  return [
    await proposals.list({ status: "pending" }),
    await activity.pulse(),
    await assets.improvement({ ref: "stash//lessons/rg" }),
    await assets.searchMisses(),
    await activity.retrievalTrend(),
  ];
}

test("no state.db: nothing has been recorded, so every read is available and empty, and none creates the file", async () => {
  expect(fs.existsSync(getStateDbPath())).toBe(false);
  const [queue, pulse, asset, misses, trend] = await reads();
  expect(queue).toMatchObject({ available: true, totalCount: 0, proposals: [] });
  expect(pulse).toMatchObject({ available: true, tiles: { foundNothing: { n: 0, rate: null } } });
  expect(asset).toMatchObject({ available: true });
  expect(misses).toMatchObject({ available: true, searches: 0, misses: [] });
  expect(trend).toMatchObject({ available: true });
  expect(await activity.improveImpact()).toMatchObject({ available: true });
  for (const runs of [await activity.taskRuns(), await activity.improveRuns(), await activity.workflowRuns()])
    expect(runs).toMatchObject({ available: true, runs: [] });
  expect(fs.existsSync(getStateDbPath())).toBe(false);
});

test("a state.db behind on migrations: the same reads say it needs migration", async () => {
  const file = getStateDbPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const seeded = openDatabase(file);
  runMigrations(seeded, STATE_MIGRATIONS.slice(0, STATE_MIGRATIONS.length - 1));
  seeded.close();
  for (const result of await reads()) expect(result).toEqual({ available: false, reason: "needs-migration" });
});

test("a readable state.db but no resolvable bundle directory: pulse, impact and asset history report it, not zero proposals", async () => {
  openStateDatabase().close();
  fs.rmSync(storage.stashDir, { recursive: true, force: true });
  resetConfigCache();
  await expect(Promise.resolve().then(() => activity.pulse())).rejects.toMatchObject({ code: "STASH_DIR_UNREADABLE" });
  await expect(Promise.resolve().then(() => assets.improvement({ ref: "stash//lessons/rg" }))).rejects.toMatchObject({
    code: "STASH_DIR_UNREADABLE",
  });
  const impact = await activity.improveImpact();
  expect(impact).toMatchObject({ available: true, errors: { proposals: expect.stringContaining("bundle directory") } });
});
