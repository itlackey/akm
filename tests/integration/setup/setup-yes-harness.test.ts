// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm setup --yes --harness <platform>` as separate processes, the way an agent's plugin runs it: each platform's
 * model calls get its own fast model, a second setup keeps the harness the first one configured (one after the other
 * and raced), and `--learning` with a full setup writes the switch in the same setup.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getConfigPath } from "../../../src/core/paths";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

const CLI = path.resolve(import.meta.dir, "../../../src/cli.ts");

let storage: IsolatedAkmStorage;
let home: string;

beforeEach(() => {
  storage = withIsolatedAkmStorage({ AKM_BUNDLE_DIR: undefined });
  home = path.join(storage.root, "home");
  fs.mkdirSync(home);
});
afterEach(() => storage.cleanup());

async function setup(...args: string[]) {
  const child = Bun.spawn([process.execPath, CLI, "setup", "--yes", "--no-probe", ...args], {
    env: { ...process.env, HOME: home, AKM_NO_TELEMETRY: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`akm setup ${args.join(" ")} exited ${code}: ${stderr}`);
  return JSON.parse(stdout) as { runs: { modelCalls: string; agentWork: string } };
}
const saved = () => JSON.parse(fs.readFileSync(getConfigPath(), "utf8"));

describe("akm setup --yes --harness: the fast model", () => {
  test("codex runs model calls on its fast model and agent work on its workhorse", async () => {
    const result = await setup("--harness", "codex");
    expect(result.runs.modelCalls).toBe('harness "codex" (gpt-6-luna), limited to reading and searching');
    expect(result.runs.agentWork).toBe('harness "codex" (gpt-6.1-sol)');
  });

  test("claude keeps Haiku and Sonnet", async () => {
    const result = await setup("--harness", "claude");
    expect(result.runs.modelCalls).toBe(
      'harness "claude" (claude-haiku-4-5-20251001), limited to reading and searching',
    );
    expect(result.runs.agentWork).toBe('harness "claude" (claude-sonnet-4-6)');
  });
});

describe("akm setup --yes --harness: a configured harness is kept", () => {
  test("one after the other: the second platform adds no harness and reroutes nothing", async () => {
    await setup("--harness", "claude");
    const before = saved();
    await setup("--harness", "opencode");
    expect(saved().harnesses).toEqual({ claude: {} });
    expect(saved()).toEqual(before);
  });

  test("raced: the config ends with exactly one harness", async () => {
    await Promise.allSettled([setup("--harness", "claude"), setup("--harness", "opencode")]);
    const harnesses = saved().harnesses as Record<string, unknown>;
    expect([["claude"], ["opencode"]]).toContainEqual(Object.keys(harnesses));
  });
});

describe("akm setup --yes --learning", () => {
  test("off with a full setup creates the library and writes the switch", async () => {
    await setup("--harness", "claude", "--learning", "off");
    const config = saved();
    expect(config.improve).toEqual({ enabled: false });
    expect(config.harnesses).toEqual({ claude: {} });
    expect(fs.existsSync(config.bundles[config.defaultBundle].path)).toBe(true);
  });

  test("on after off clears the switch in the same setup", async () => {
    await setup("--learning", "off");
    await setup("--learning", "on");
    expect(saved().improve?.enabled).toBeUndefined();
  });
});
