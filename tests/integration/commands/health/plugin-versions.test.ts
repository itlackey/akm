// Integration (spawns real processes): the plugin advisories of `akm health`, read from stand-ins for the agents
// (`tests/_helpers/stub-agents.ts`). They are the read `akm upgrade` decides from, so only the advisory's own words
// and verdicts are tested here.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmHealth } from "../../../../src/commands/health";
import { collectPluginVersionAdvisories } from "../../../../src/commands/health/plugin-versions";
import { _setOpencodeVersionProbeForTests } from "../../../../src/integrations/harnesses/opencode/version";
import { withEnv, withIsolatedAkmStorage } from "../../../_helpers/sandbox";
import { type AgentWorld, makeAgentWorld } from "../../../_helpers/stub-agents";

const posixOnly = process.platform === "win32" ? describe.skip : describe;
const OLD = "0.10.100";
const STABLE = "0.10.200";
const PRERELEASE = "0.10.300-beta.1";

let world: AgentWorld;
beforeEach(() => {
  world = makeAgentWorld({ latest: STABLE, next: PRERELEASE });
  _setOpencodeVersionProbeForTests(undefined);
});
afterEach(() => world.cleanup());

const advisories = (probe = true, offline = false) =>
  withEnv(world.env, () =>
    collectPluginVersionAdvisories(probe, async (_pkg, channel) => {
      if (offline) throw new Error("npm did not answer");
      return world.state().releases[channel];
    }),
  );
const claude = (version: string, ref?: string) =>
  world.claude({ source: "github", repo: "itlackey/akm-plugins", ...(ref ? { ref } : {}) }, [
    { version, scope: "user" },
  ]);

posixOnly("the plugin advisories of akm health", () => {
  test("a host with no akm plugin has none, and no agent is run", async () => {
    expect(await advisories()).toEqual([]);
    expect(world.log()).toEqual([]);
  });

  test("a plugin behind the newest build of its channel warns and names the command that updates it", async () => {
    claude(OLD, "next");
    expect(await advisories()).toEqual([
      {
        name: "plugin-version",
        kind: "deterministic",
        confidence: "high",
        status: "warn",
        message: `The Claude Code plugin is ${OLD}; ${PRERELEASE} is published on next. Run \`akm upgrade\`.`,
        evidence: {
          harness: "claude-code",
          installedVersion: OLD,
          channel: "next",
          availableVersion: PRERELEASE,
          stale: true,
        },
      },
    ]);
  });

  test("an update that waits for OpenCode to close says what to do", async () => {
    world.opencode("1.18.25");
    world.set((s) => {
      if (s.opencode) s.opencode.running = true;
    });
    fs.writeFileSync(path.join(world.opencodeConfigDir, "opencode.json"), '{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", OLD);
    expect(await advisories()).toMatchObject([
      {
        name: "opencode-plugin-version",
        status: "warn",
        message: `The OpenCode plugin is ${OLD}; ${STABLE} is published on latest. OpenCode is running: quit it, then run \`akm upgrade\`.`,
      },
    ]);
  });

  test("each agent's plugin has its own check name, and one on the newest build passes", async () => {
    claude(STABLE);
    world.codex(undefined, STABLE);
    world.opencode("1.18.25");
    fs.writeFileSync(path.join(world.opencodeConfigDir, "opencode.json"), '{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", OLD);
    expect((await advisories()).map((check) => [check.name, check.status])).toEqual([
      ["opencode-plugin-version", "warn"],
      ["plugin-version", "pass"],
      ["codex-plugin-version", "pass"],
    ]);
  });

  test("the newest release is not looked up without --probe, and a lookup that fails is not a verdict", async () => {
    claude(OLD);
    expect((await advisories(false))[0]).toMatchObject({ status: "unknown", reason: "not-probed" });
    const blocked = (await advisories(true, true))[0];
    expect(blocked).toMatchObject({ status: "unknown", reason: "blocked" });
    expect(blocked?.message).toContain("npm did not answer");
  });

  test("a plugin whose agent is not on PATH has no advisory: nothing could update it", async () => {
    fs.writeFileSync(path.join(world.opencodeConfigDir, "opencode.json"), '{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", OLD);
    expect(await advisories()).toEqual([]);
  });

  test("a plugin from a marketplace that is not a Git one is held to what its source holds", async () => {
    world.claude({ source: "directory" }, [{ version: OLD, scope: "user" }]);
    expect(await advisories()).toMatchObject([
      {
        name: "plugin-version",
        status: "pass",
        message: `The Claude Code plugin is ${OLD}, not on a release channel; \`akm upgrade\` leaves it as it is.`,
      },
    ]);
  });

  test("a plugin that is not on the channel akm has saved is stale: an upgrade moves it", async () => {
    claude(STABLE);
    const config = path.join(world.env.XDG_CONFIG_HOME as string, "akm", "config.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, '{ "upgrade": { "channel": "next" } }');
    expect(await advisories()).toMatchObject([
      {
        name: "plugin-version",
        status: "warn",
        message: `The Claude Code plugin is ${STABLE}; ${PRERELEASE} is published on next. Run \`akm upgrade\`.`,
      },
    ]);
  });

  test("a plugin held to one build that is not fetched yet has no advisory", async () => {
    world.opencode("1.18.25");
    fs.writeFileSync(path.join(world.opencodeConfigDir, "opencode.json"), '{ "plugin": ["akm-opencode@0.10.100"] }');
    expect(await advisories()).toEqual([]);
  });

  test("a plugin held to one build passes with nothing looked up", async () => {
    claude(OLD, "v0.10.100");
    expect((await advisories(true, true))[0]).toMatchObject({ status: "pass", evidence: { channel: "pinned" } });
  });

  test("an agent that cannot answer is unknown, with its reason", async () => {
    claude(OLD);
    world.set((s) => {
      s.fail = ["claude plugin list"];
    });
    const check = (await advisories())[0];
    expect(check).toMatchObject({ name: "plugin-version", status: "unknown", reason: "blocked" });
    expect(check?.message).toContain("claude could not do that");
  });

  test("akm health carries them among its advisories", async () => {
    const storage = withIsolatedAkmStorage();
    try {
      claude(OLD);
      const none = await akmHealth({ since: "7d", probe: false });
      expect(none.advisories.filter((check) => check.name.endsWith("plugin-version"))).toEqual([]);
      const result = await withEnv(world.env, () => akmHealth({ since: "7d", probe: false }));
      expect(result.advisories.find((check) => check.name === "plugin-version")).toMatchObject({
        status: "unknown",
        reason: "not-probed",
        evidence: { installedVersion: OLD },
      });
    } finally {
      storage.cleanup();
    }
  });
});
