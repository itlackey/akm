// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getConfigPath } from "../../src/core/paths";
import { isFormatExemptCommand } from "../../src/output/format-exempt";
import { runCliCapture } from "../_helpers/cli";
import { withIsolatedAkmStorage } from "../_helpers/sandbox";

/** A config holding a retired key, which the config step drops. */
function writeRetiredKeyConfig(): string {
  const configPath = getConfigPath();
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({ configVersion: "0.9.0", llm: { model: "gpt-4" } }));
  return configPath;
}

test("migrate status/apply use the normal format pipeline", () => {
  expect(isFormatExemptCommand(["migrate", "status"])).toBe(false);
  expect(isFormatExemptCommand(["migrate", "apply"])).toBe(false);
});

test("status and apply --dry-run report the same combined plan without mutation", async () => {
  const storage = withIsolatedAkmStorage();
  try {
    const configPath = writeRetiredKeyConfig();
    const before = fs.readFileSync(configPath);

    const status = await runCliCapture(["migrate", "status"]);
    const dryRun = await runCliCapture(["migrate", "apply", "--dry-run"]);
    expect(status.code, status.stderr).toBe(0);
    expect(dryRun.code, dryRun.stderr).toBe(0);
    expect(JSON.parse(dryRun.stdout)).toEqual(JSON.parse(status.stdout));
    expect(JSON.parse(status.stdout)).toMatchObject({
      schemaVersion: 1,
      status: "ready",
      blockers: [],
      configFile: { changed: true, applied: false },
    });
    expect(fs.readFileSync(configPath)).toEqual(before);
  } finally {
    storage.cleanup();
  }
});
