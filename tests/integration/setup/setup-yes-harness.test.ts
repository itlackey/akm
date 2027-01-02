// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm setup --yes --harness <platform>` as separate processes, the way an agent's plugin runs it: each platform's
 * model calls get its own fast model, a second setup keeps the harness the first one configured, and `--learning` with a full setup writes the switch in the same setup.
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
  searchPath = process.env.PATH;
  managedServer = undefined;
  fs.mkdirSync(home);
});
afterEach(() => storage.cleanup());

let searchPath: string | undefined;
let managedServer: string | undefined;

/** A fake `opencode` alone on PATH (with the system's own tools): `script` is its shell body. */
function fakeOpencode(script: string) {
  const bin = path.join(storage.root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "opencode"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  searchPath = `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`;
}

async function setup(...args: string[]) {
  const child = Bun.spawn([process.execPath, CLI, "setup", "--yes", "--no-probe", ...args], {
    env: {
      ...process.env,
      HOME: home,
      AKM_NO_TELEMETRY: "1",
      PATH: searchPath,
      AKM_OPENCODE_SERVER_URL: managedServer,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`akm setup ${args.join(" ")} exited ${code}: ${stderr}`);
  return { ...(JSON.parse(stdout) as { runs: { modelCalls: string; agentWork: string } }), stderr };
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

describe("akm setup --yes --harness opencode: the models OpenCode reports, read when used", () => {
  test("small_model answers fast and model answers balanced and reasoning, with no notice and nothing saved", async () => {
    fakeOpencode(
      `[ "$1 $2" = "debug config" ] && echo '{"model":"big/one","small_model":"anthropic/claude-haiku-4-5"}'`,
    );
    const result = await setup("--harness", "opencode");
    expect(result.runs.modelCalls).toStartWith('harness "opencode" (anthropic/claude-haiku-4-5)');
    expect(result.runs.agentWork).toBe('harness "opencode" (big/one)');
    expect(result.stderr).not.toContain("has no model for");
    expect(saved().harnesses).toEqual({ opencode: {} });
  });

  test("uses the supervised endpoint and never falls back to the background service", async () => {
    managedServer = "http://127.0.0.1:4096";
    fakeOpencode(
      '[ "$*" = "debug config --server http://127.0.0.1:4096" ] || { echo "unexpected discovery" >&2; exit 1; }\n' +
        'echo \'{"model":"big/one","small_model":"small/one"}\'',
    );
    const result = await setup("--harness", "opencode");
    expect(result.runs.modelCalls).toStartWith('harness "opencode" (small/one)');
    expect(result.runs.agentWork).toBe('harness "opencode" (big/one)');

    fakeOpencode(
      '[ "$*" = "debug config --server http://127.0.0.1:4096" ] || echo unexpected >> "$HOME/discovery"\n' +
        'echo "managed server unavailable" >&2; exit 1',
    );
    const disconnected = await setup("--harness", "opencode");
    expect(disconnected.stderr).toContain("managed server unavailable");
    expect(fs.existsSync(path.join(home, "discovery"))).toBe(false);
  });

  test("a later change in OpenCode applies to the next command", async () => {
    fakeOpencode(`echo '{"model":"big/one","small_model":"small/one"}'`);
    await setup("--harness", "opencode");
    fakeOpencode(`echo '{"model":"big/two","small_model":"small/two"}'`);
    const result = await setup("--harness", "opencode");
    expect(result.runs.modelCalls).toStartWith('harness "opencode" (small/two)');
    expect(result.runs.agentWork).toBe('harness "opencode" (big/two)');
  });

  test("with model alone, model calls stay on OpenCode's default, and the notice names small_model", async () => {
    fakeOpencode(`echo '{"model":"big/one"}'`);
    const result = await setup("--harness", "opencode");
    expect(result.runs.modelCalls).toStartWith('harness "opencode",');
    expect(result.runs.agentWork).toBe('harness "opencode" (big/one)');
    expect(
      result.stderr.split(
        "[akm] OpenCode's config sets no small_model, so akm's model calls run on OpenCode's default model (set `small_model` to choose one).",
      ).length,
    ).toBe(2);
  });

  test("with small_model alone, the one message names model, and no second notice repeats it", async () => {
    fakeOpencode(`echo '{"small_model":"small/one"}'`);
    const result = await setup("--harness", "opencode");
    expect(result.runs.modelCalls).toStartWith('harness "opencode" (small/one)');
    expect(result.stderr.split("OpenCode's config sets no model").length).toBe(2);
    expect(result.stderr).not.toContain("has no model for");
  });

  for (const [name, script, reason] of [
    [
      "sets neither key",
      `echo '{}'`,
      "OpenCode's config sets no small_model, so akm's model calls run on OpenCode's default model (set `small_model` to choose one); and no model, so akm's agent work runs on OpenCode's default (set `model` to choose one)",
    ],
    ["exits non-zero", "echo 'bad config' >&2; exit 3", "`opencode debug config` failed: bad config"],
    ["prints no JSON", "echo 'not json'", "`opencode debug config` printed no JSON"],
  ] as const) {
    test(`no model is passed, and the reason is said once, when OpenCode ${name}`, async () => {
      fakeOpencode(script);
      const result = await setup("--harness", "opencode");
      expect(result.runs.modelCalls).toStartWith('harness "opencode",');
      expect(result.runs.agentWork).toBe('harness "opencode"');
      expect(result.stderr.split(reason)).toHaveLength(2);
    });
  }

  test("a failing OpenCode's error is shown as its first line, without colour codes", async () => {
    fakeOpencode(
      `printf '\\033[91m\\033[1mError: \\033[0mConfig file at /x/opencode.json is not valid JSON(C): \\n--- JSONC Input ---\\n{}\\n' >&2; exit 1`,
    );
    const result = await setup("--harness", "opencode");
    expect(result.stderr).toContain(
      "[akm] `opencode debug config` failed: Error: Config file at /x/opencode.json is not valid JSON(C):.",
    );
    expect(result.stderr).not.toContain("\u001b");
    expect(result.stderr).not.toContain("JSONC Input");
  });

  test("no model is passed, and the reason is said once, when opencode is not on PATH", async () => {
    searchPath = `/usr/bin${path.delimiter}/bin`;
    const result = await setup("--harness", "opencode");
    expect(result.runs.modelCalls).toStartWith('harness "opencode",');
    expect(result.stderr.split("`opencode debug config` could not run").length).toBe(2);
  });

  // The real OpenCode: a small_model set only in `config.json`, a file akm never reads itself.
  test.skipIf(!Bun.which("opencode"))("the real OpenCode's own merge decides: config.json alone", async () => {
    const dir = path.join(storage.configDir, "opencode");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ small_model: "anthropic/from-config-json" }));
    const result = await setup("--harness", "opencode");
    expect(result.runs.modelCalls).toStartWith('harness "opencode" (anthropic/from-config-json)');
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
    await setup("--harness", "claude", "--learning", "off");
    await setup("--learning", "on");
    const config = saved();
    expect(config.improve?.enabled).toBeUndefined();
    expect(config.harnesses).toEqual({ claude: {} });
    expect(fs.existsSync(config.bundles[config.defaultBundle].path)).toBe(true);
  });
});
