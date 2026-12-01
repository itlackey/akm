// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm migrate` runs the standalone `akm-migrate` in a child process, so why the child failed was only in the stderr it
 * printed, and the usage report recorded no reason. Run by akm, the child now ends stderr with one outcome line (its
 * closed-list code and notes), which `runMigrationTool` takes out before anyone sees stderr.
 *
 * Integration-scoped: spawns the real child.
 */

import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { MIGRATE_OUTCOME_PREFIX, runMigrationTool } from "../../src/commands/migration-tool";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";

let storage: IsolatedAkmStorage;
afterEach(() => storage?.cleanup());

test("a failed child hands akm its code, and the user never sees the outcome line", async () => {
  storage = withIsolatedAkmStorage();
  const result = await runMigrationTool(["frob"]);
  expect(result.status).toBe(2);
  expect(result.outcome).toEqual({ code: "MISSING_REQUIRED_ARGUMENT", notes: [] });
  expect(result.stderr).toContain('"code": "MISSING_REQUIRED_ARGUMENT"');
  expect(result.stderr).not.toContain(MIGRATE_OUTCOME_PREFIX);
});

test("run on its own, akm-migrate prints no outcome line", () => {
  storage = withIsolatedAkmStorage();
  const child = spawnSync(process.execPath, [path.resolve("scripts/akm-migrate.ts"), "frob"], { encoding: "utf8" });
  expect(child.status).toBe(2);
  expect(child.stderr).not.toContain(MIGRATE_OUTCOME_PREFIX);
});
