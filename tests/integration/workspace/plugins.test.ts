// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { installPlan, type PluginHostAccess, state } from "../../../src/workspace/plugins";
import { makeSandboxDir } from "../../_helpers/sandbox";

let root: string;
let cleanup: () => void;
beforeEach(() => {
  const sandbox = makeSandboxDir("akm-workspace-plugins");
  root = sandbox.dir;
  cleanup = sandbox.cleanup;
});
afterEach(() => cleanup());

/** A host whose program answers each `plugin ...` question with the given output, or fails. */
function access(
  harness: PluginHostAccess["harness"],
  answers: Record<string, string | Error>,
  extra: Partial<PluginHostAccess> = {},
): PluginHostAccess & { asked: string[][] } {
  const asked: string[][] = [];
  return {
    harness,
    env: { HOME: root },
    asked,
    run: async (args) => {
      asked.push(args);
      const answer = answers[args.join(" ")];
      if (answer === undefined) throw new Error(`unexpected command: ${args.join(" ")}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    ...extra,
  };
}

const claudeList = (extra: object = {}) =>
  JSON.stringify([{ id: "akm@akm-plugins", version: "0.10.1", scope: "user", ...extra }]);

describe("plugins.state", () => {
  test("Claude Code: the user-scope installation, disabled when its row says so", async () => {
    const ask = (output: string | Error) => state(access("claude", { "plugin list --json": output }));
    expect(await ask("[]")).toEqual({ state: "missing" });
    expect(await ask(claudeList())).toEqual({ state: "installed", version: "0.10.1" });
    expect(await ask(claudeList({ scope: undefined }))).toMatchObject({ state: "installed" });
    expect(await ask(claudeList({ enabled: false }))).toEqual({ state: "disabled", version: "0.10.1" });
    expect(await ask(claudeList({ scope: "project" }))).toEqual({ state: "missing" });
    await expect(ask('{"not":"a list"}')).rejects.toThrow("Claude Code printed a plugin list akm cannot read");
    await expect(ask(new Error("claude failed"))).rejects.toThrow("claude failed");
  });

  test("Codex: installed from the akm-plugins marketplace, or missing", async () => {
    const key = "plugin list --marketplace akm-plugins --json";
    const ask = (output: string | Error) => state(access("codex", { [key]: output }));
    expect(await ask('{"installed":[]}')).toEqual({ state: "missing" });
    expect(await ask('{"installed":[{"pluginId":"akm@akm-plugins","version":"0.10.1"}]}')).toEqual({
      state: "installed",
      version: "0.10.1",
    });
    await expect(ask("[]")).rejects.toThrow("Codex printed a plugin list akm cannot read");
    await expect(ask(new Error("codex failed"))).rejects.toThrow("codex failed");
  });

  describe("OpenCode", () => {
    const configDir = () => path.join(root, ".config", "opencode");
    const write = (name: string, content: unknown) => {
      fs.mkdirSync(configDir(), { recursive: true });
      fs.writeFileSync(path.join(configDir(), name), typeof content === "string" ? content : JSON.stringify(content));
    };
    const ask = (version: string, env: NodeJS.ProcessEnv = { HOME: root }) =>
      state(access("opencode", {}, { version, env }));

    test("missing until the config names the major's package, then configured with its spec and file", async () => {
      expect(await ask("1.18.34")).toEqual({ state: "missing" });
      write("opencode.json", { plugin: ["akm-opencode@next"], plugins: ["akm-opencode-v2@latest"] });
      expect(await ask("1.18.34")).toEqual({
        state: "configured",
        spec: "akm-opencode@next",
        file: path.join(configDir(), "opencode.json"),
      });
      expect(await ask("2.1.4")).toMatchObject({ state: "configured", spec: "akm-opencode-v2@latest" });
    });

    test("reads opencode.jsonc before opencode.json, and OpenCode 1 stops at the first file that sets the list", async () => {
      write("opencode.json", { plugin: ["akm-opencode@latest"], plugins: ["akm-opencode-v2@next"] });
      write("opencode.jsonc", '// comment\n{ "plugin": ["another-plugin"], "plugins": ["another-plugin"], }');
      expect(await ask("1.18.34")).toEqual({ state: "missing" });
      expect(await ask("2.1.4")).toMatchObject({ spec: "akm-opencode-v2@next" });
    });

    test("OPENCODE_CONFIG is read by OpenCode 1 only", async () => {
      const explicit = path.join(root, "explicit.json");
      fs.writeFileSync(explicit, JSON.stringify({ plugin: ["akm-opencode"], plugins: ["akm-opencode-v2"] }));
      const env = { HOME: root, OPENCODE_CONFIG: explicit };
      expect(await ask("1.18.34", env)).toMatchObject({ state: "configured", spec: "akm-opencode", file: explicit });
      expect(await ask("2.1.4", env)).toEqual({ state: "missing" });
    });

    test("a config that cannot be read, a plugin key that is not a list, and an unsupported major reject", async () => {
      write("opencode.json", "{ not json");
      await expect(ask("1.18.34")).rejects.toThrow("could not parse");
      write("opencode.json", { plugin: "akm-opencode" });
      await expect(ask("1.18.34")).rejects.toThrow("not a list");
      await expect(ask("3.0.0")).rejects.toThrow("akm has no plugin for opencode 3.0.0.");
    });
  });
});

describe("plugins.installPlan", () => {
  const plan = (harness: "claude" | "codex", marketplaces: string, channel: "latest" | "next") =>
    installPlan({ ...access(harness, { "plugin marketplace list --json": marketplaces }), channel });
  const registered = JSON.stringify([{ name: "akm-plugins" }]);

  test("Claude Code registers the marketplace on the channel, then installs for the user", async () => {
    expect(await plan("claude", "[]", "latest")).toEqual({
      keepsMarketplace: false,
      steps: [
        ["plugin", "marketplace", "add", "itlackey/akm-plugins"],
        ["plugin", "install", "akm@akm-plugins", "--scope", "user"],
      ],
    });
    expect((await plan("claude", "[]", "next")).steps[0]).toEqual([
      "plugin",
      "marketplace",
      "add",
      "itlackey/akm-plugins@next",
    ]);
  });

  test("a registered marketplace is kept: the plan only installs", async () => {
    expect(await plan("claude", registered, "next")).toEqual({
      keepsMarketplace: true,
      steps: [["plugin", "install", "akm@akm-plugins", "--scope", "user"]],
    });
  });

  test("Codex lists marketplaces as { marketplaces } and adds the ref for next", async () => {
    expect(await plan("codex", '{"marketplaces":[]}', "next")).toEqual({
      keepsMarketplace: false,
      steps: [
        ["plugin", "marketplace", "add", "itlackey/akm-plugins", "--ref", "next"],
        ["plugin", "add", "akm@akm-plugins"],
      ],
    });
    expect(await plan("codex", '{"marketplaces":[{"name":"akm-plugins"}]}', "latest")).toEqual({
      keepsMarketplace: true,
      steps: [["plugin", "add", "akm@akm-plugins"]],
    });
  });

  test("an unrecognised marketplace listing rejects", async () => {
    await expect(plan("claude", '"nope"', "latest")).rejects.toThrow("Unrecognized marketplace inventory");
  });

  test("OpenCode installs the package of its major, with the channel as the tag", async () => {
    const opencode = (version: string, channel: "latest" | "next") =>
      installPlan({ ...access("opencode", {}, { version }), channel });
    expect(await opencode("1.18.34", "next")).toEqual({
      keepsMarketplace: false,
      steps: [["plugin", "akm-opencode@next", "--global"]],
    });
    expect((await opencode("2.1.4", "latest")).steps).toEqual([["plugin", "add", "akm-opencode-v2@latest"]]);
    await expect(opencode("3.0.0", "latest")).rejects.toThrow("akm has no plugin for opencode 3.0.0.");
  });
});
