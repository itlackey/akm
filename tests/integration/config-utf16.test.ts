// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolveStashDir } from "../../src/core/common";
import { loadConfig, resetConfigCache } from "../../src/core/config/config";
import { CURRENT_CONFIG_VERSION } from "../../src/core/config/config-schema";
import { getCacheDir, getConfigPath } from "../../src/core/paths";
import {
  type Cleanup,
  sandboxHome,
  sandboxXdgCacheHome,
  sandboxXdgConfigHome,
  sandboxXdgDataHome,
  sandboxXdgStateHome,
  withEnvSync,
} from "../_helpers/sandbox";

// Windows PowerShell 5.1's `>` and `Out-File` write UTF-16LE with a byte-order mark (about_Character_Encoding), so a
// config.json saved that way starts with FF FE. Read as UTF-8 it failed with INVALID_CONFIG_FILE ("Unrecognized token").
const utf16le = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);

const cliPath = path.resolve(import.meta.dir, "../../src/cli.ts");
let bundleDir = "";
let cleanup: Cleanup = () => {};

beforeEach(() => {
  const home = sandboxHome();
  const state = sandboxXdgStateHome(
    sandboxXdgDataHome(sandboxXdgCacheHome(sandboxXdgConfigHome(home.cleanup).cleanup).cleanup).cleanup,
  );
  cleanup = state.cleanup;
  // A non-ASCII path: the text is decoded, not just stripped of the zero bytes.
  bundleDir = path.join(home.dir, "notes-é");
  fs.mkdirSync(bundleDir);
  const config = {
    configVersion: CURRENT_CONFIG_VERSION,
    bundles: { notes: { path: bundleDir } },
    defaultBundle: "notes",
  };
  fs.writeFileSync(
    getConfigPath(),
    utf16le(`// saved by Windows PowerShell 5.1\n${JSON.stringify(config, null, 2)}\n`),
  );
  resetConfigCache();
});

afterEach(() => {
  cleanup();
  resetConfigCache();
});

describe("config.json saved as UTF-16LE with a byte-order mark", () => {
  test("loadConfig reads it", () => {
    expect(loadConfig()).toMatchObject({ defaultBundle: "notes", bundles: { notes: { path: bundleDir } } });
  });

  test("resolveStashDir takes the default bundle from it", () => {
    withEnvSync({ AKM_BUNDLE_DIR: undefined }, () => expect(resolveStashDir()).toBe(bundleDir));
  });

  test("a command that edits config writes it as UTF-8 and backs up the file as it was", () => {
    const original = fs.readFileSync(getConfigPath());
    const result = spawnSync("bun", [cliPath, "config", "set", "output.detail", "full"], { encoding: "utf8" });
    expect({ status: result.status, stderr: result.stderr }).toMatchObject({ status: 0 });
    expect(JSON.parse(fs.readFileSync(getConfigPath(), "utf8"))).toMatchObject({
      defaultBundle: "notes",
      output: { detail: "full" },
    });
    const backups = path.join(getCacheDir(), "config-backups");
    const kept = fs.readdirSync(backups).filter((name) => fs.readFileSync(path.join(backups, name)).equals(original));
    expect(kept.length).toBeGreaterThan(0);
  });
});
