// Integration (spawns real processes): `akm upgrade`'s plugin step runs against stand-ins for `claude`, `codex` and
// `opencode` on a PATH that holds nothing else (`tests/_helpers/stub-agents.ts`). Each test says what the agents hold,
// runs the step, and reads which of the agents' own commands akm ran and what it reports. No network, no real agent.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import { runUpgrade, type UpgradeRunDependencies } from "../../src/commands/sources/plugin-upgrade";
import { usesHostCache } from "../../src/integrations/harnesses/opencode/plugin";
import { _setOpencodeVersionProbeForTests } from "../../src/integrations/harnesses/opencode/version";
import { formatUpgradePlain } from "../../src/output/text/lifecycle-format";
import type { PluginUpgradeEntry, UpgradeResponse } from "../../src/sources/types";
import { withEnv } from "../_helpers/sandbox";
import { type AgentWorld, makeAgentWorld } from "../_helpers/stub-agents";

const posixOnly = process.platform === "win32" ? describe.skip : describe;

const OLD = "0.10.100";
const STABLE = "0.10.200";
const PRERELEASE = "0.10.300-beta.1";
const REPO = "itlackey/akm-plugins";
const CLAUDE_READS = ["claude plugin marketplace list --json", "claude plugin list --json"];
const CODEX_READ = "codex plugin list --marketplace akm-plugins --json";

let world: AgentWorld;
beforeEach(() => {
  world = makeAgentWorld({ latest: STABLE, next: PRERELEASE });
  // Each test has its own PATH: forget which `opencode` the last one found.
  _setOpencodeVersionProbeForTests(undefined);
});
afterEach(() => world.cleanup());

interface Run {
  check?: boolean;
  channel?: string;
  next?: boolean;
  allowDowngrade?: boolean;
  /** akm's own version, and the newest akm its channel offers. */
  akm?: string;
  akmNewest?: string;
  /** The plugins' newest release cannot be read. */
  offline?: boolean;
  upgraded?: Partial<UpgradeResponse>;
}

/** `akm upgrade` with the CLI step stood in for: only the plugin step runs for real. */
async function upgrade(run: Run = {}) {
  const akm = run.akm ?? "0.10.200";
  const asked: { channel?: string; install?: unknown; releases: string[]; recorded?: string } = { releases: [] };
  const deps: UpgradeRunDependencies = {
    checkForUpdate: async (currentVersion, channel) => {
      asked.channel = channel;
      const latestVersion = run.akmNewest ?? currentVersion;
      return { currentVersion, latestVersion, updateAvailable: latestVersion !== currentVersion, installMethod: "npm" };
    },
    performUpgrade: async (check, options) => {
      asked.install = options;
      return {
        currentVersion: check.currentVersion,
        newVersion: check.latestVersion,
        upgraded: check.updateAvailable,
        installMethod: "npm",
        ...run.upgraded,
      };
    },
    pluginRelease: async (_pkg, channel) => {
      asked.releases.push(channel);
      if (run.offline) throw new Error("npm did not answer");
      return world.state().releases[channel];
    },
    recordChannel: (channel) => {
      asked.recorded = channel;
    },
  };
  world.clearLog();
  const done = await withEnv(world.env, () =>
    runUpgrade(
      {
        check: run.check === true,
        force: false,
        skipPostUpgrade: true,
        next: run.next,
        channel: run.channel,
        allowDowngrade: run.allowDowngrade,
      },
      akm,
      deps,
    ),
  );
  const plugins = done.result.plugins as PluginUpgradeEntry[];
  return {
    ...done,
    asked,
    plugins,
    of: (harness: string) => plugins.find((entry) => entry.harness === harness),
    failed: done.mode === "upgrade" && done.failed,
  };
}

const claudeGithub = (ref?: string) => ({ source: "github" as const, repo: REPO, ...(ref ? { ref } : {}) });
const user = (version: string) => ({ version, scope: "user" });

function writeOpenCodeConfig(text: string, name = "opencode.json"): string {
  const file = path.join(world.opencodeConfigDir, name);
  fs.writeFileSync(file, text);
  return file;
}

posixOnly("a host with no akm plugin", () => {
  test("has no entries, and no agent is run", async () => {
    const run = await upgrade();
    expect(run.plugins).toEqual([]);
    expect(run.failed).toBe(false);
    expect(world.log()).toEqual([]);
  });

  test("an agent that is installed without the akm plugin has no entry", async () => {
    world.claude(undefined, []);
    world.codex(undefined);
    world.opencode("1.18.25");
    writeOpenCodeConfig('{ "plugin": ["some-other-plugin"] }');
    expect((await upgrade()).plugins).toEqual([]);
  });
});

posixOnly("Claude Code", () => {
  test("a check reports the build an update installs and changes nothing", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    const run = await upgrade({ check: true });
    expect(run.plugins).toEqual([
      { harness: "claude-code", from: OLD, to: STABLE, channel: "latest", outcome: "pending" },
    ]);
    expect(world.log()).toEqual(CLAUDE_READS);
  });

  test("an update fetches the marketplace, updates the plugin, and reports what Claude then holds", async () => {
    world.claude(claudeGithub("next"), [user(OLD)]);
    const run = await upgrade();
    expect(run.plugins).toEqual([
      { harness: "claude-code", from: OLD, to: PRERELEASE, channel: "next", outcome: "updated" },
    ]);
    expect(world.log()).toEqual([
      ...CLAUDE_READS,
      "claude plugin marketplace update akm-plugins",
      "claude plugin update akm@akm-plugins --scope user",
      ...CLAUDE_READS,
    ]);
    expect(run.failed).toBe(false);
  });

  test("Claude's updater runs on every upgrade, and a plugin it leaves as it was is current", async () => {
    world.claude(claudeGithub(), [user(STABLE)]);
    const run = await upgrade();
    expect(run.of("claude-code")).toEqual({
      harness: "claude-code",
      from: STABLE,
      to: STABLE,
      channel: "latest",
      outcome: "current",
    });
    expect(world.log()).toEqual([
      ...CLAUDE_READS,
      "claude plugin marketplace update akm-plugins",
      "claude plugin update akm@akm-plugins --scope user",
      ...CLAUDE_READS,
    ]);
    // Claude is the one that knows what its marketplace holds: npm is not asked.
    expect(run.asked.releases).toEqual([]);
  });

  test("an update needs no answer from npm, and a check without one says unknown", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    expect((await upgrade({ offline: true })).of("claude-code")).toMatchObject({ outcome: "updated", to: STABLE });
    world.claude(claudeGithub(), [user(OLD)]);
    expect((await upgrade({ offline: true, check: true })).of("claude-code")).toMatchObject({ outcome: "unknown" });
  });

  test("every installation is updated in its own project, and one whose project is gone is left", async () => {
    const project = path.join(world.root, "project");
    fs.mkdirSync(project);
    world.claude(claudeGithub(), [
      user(STABLE),
      { version: OLD, scope: "project", projectPath: project },
      { version: "0.10.50", scope: "local", projectPath: path.join(world.root, "gone") },
    ]);
    const run = await upgrade();
    // The oldest installation that still has its project is the one the update is for.
    expect(run.of("claude-code")).toMatchObject({ from: OLD, outcome: "updated" });
    expect(world.logWithFolders().filter((line) => line.includes("plugin update"))).toEqual([
      `claude plugin update akm@akm-plugins --scope user [in ${process.cwd()}]`,
      `claude plugin update akm@akm-plugins --scope project [in ${fs.realpathSync(project)}]`,
    ]);
  });

  test("a plugin held to one build stays, with or without a newer release", async () => {
    world.claude(claudeGithub("v0.10.100"), [user(OLD)]);
    expect((await upgrade()).of("claude-code")).toEqual({
      harness: "claude-code",
      from: OLD,
      to: OLD,
      channel: "pinned",
      outcome: "current",
    });
    expect(world.log()).toEqual(CLAUDE_READS);
  });

  test("a channel switch is Claude's own remove, add and install, and leaves its settings file to Claude", async () => {
    world.claude(claudeGithub(), [user(STABLE)]);
    const settings = path.join(world.claudeDir, "settings.json");
    fs.writeFileSync(
      settings,
      `{
  // the person's own comment
  "extraKnownMarketplaces": {
    "akm-plugins": { "source": { "source": "github", "repo": "${REPO}" } },
    "another": { "source": { "source": "github", "repo": "someone/else" } }
  }
}
`,
    );
    const run = await upgrade({ channel: "next" });
    expect(run.of("claude-code")).toEqual({
      harness: "claude-code",
      from: STABLE,
      to: PRERELEASE,
      channel: "next",
      targetChannel: "next",
      outcome: "updated",
    });
    expect(world.log()).toEqual([
      ...CLAUDE_READS,
      "claude plugin marketplace remove akm-plugins",
      `claude plugin marketplace add ${REPO}@next`,
      "claude plugin install akm@akm-plugins --scope user",
      ...CLAUDE_READS,
      "claude plugin marketplace update akm-plugins",
      "claude plugin update akm@akm-plugins --scope user",
      ...CLAUDE_READS,
    ]);
    // What Claude's own commands wrote, and nothing else: the person's comment and other marketplace are as they were.
    const after = fs.readFileSync(settings, "utf8");
    expect(after).toContain("// the person's own comment");
    expect(parseJsonc(after).extraKnownMarketplaces).toEqual({
      "akm-plugins": { source: { source: "github", repo: REPO, ref: "next" } },
      another: { source: { source: "github", repo: "someone/else" } },
    });
    expect(run.failed).toBe(false);
  });

  test("a switch installs every installation again in its own project, and turns off again the one that was off", async () => {
    const project = path.join(world.root, "project");
    fs.mkdirSync(project);
    world.claude(claudeGithub(), [
      { ...user(STABLE), enabled: false },
      { version: STABLE, scope: "project", projectPath: fs.realpathSync(project) },
    ]);
    const run = await upgrade({ channel: "next" });
    expect(run.of("claude-code")).toMatchObject({ outcome: "updated", channel: "next", to: PRERELEASE });
    expect(world.logWithFolders().filter((line) => / (install|disable) /.test(line))).toEqual([
      `claude plugin install akm@akm-plugins --scope user [in ${process.cwd()}]`,
      `claude plugin disable akm@akm-plugins --scope user [in ${process.cwd()}]`,
      `claude plugin install akm@akm-plugins --scope project [in ${fs.realpathSync(project)}]`,
    ]);
    expect(world.state().claude?.installs).toEqual([
      { version: PRERELEASE, scope: "user", enabled: false },
      { version: PRERELEASE, scope: "project", projectPath: fs.realpathSync(project) },
    ]);
  });

  test("a switch that moves a plugin held to one build puts it on the channel", async () => {
    world.claude(claudeGithub("v0.10.100"), [user(OLD)]);
    const run = await upgrade({ channel: "next" });
    expect(run.of("claude-code")).toMatchObject({ outcome: "updated", channel: "next", from: OLD, to: PRERELEASE });
    expect(run.failed).toBe(false);
  });

  test("a switch Claude reports done that left the plugin on its channel is failed", async () => {
    world.claude(claudeGithub(), [user(STABLE)]);
    world.set((s) => {
      if (s.claude) s.claude.dropsRef = true;
    });
    const run = await upgrade({ channel: "next" });
    expect(run.of("claude-code")).toMatchObject({
      outcome: "failed",
      channel: "latest",
      message: "the plugin still follows latest",
    });
    expect(run.failed).toBe(true);
  });

  test("an update Claude refuses after the switch is failed, on the channel the plugin now follows", async () => {
    world.claude(claudeGithub(), [user(STABLE)]);
    world.set((s) => {
      s.fail = ["claude plugin update"];
    });
    const run = await upgrade({ channel: "next" });
    // The switch installed the channel's build before the update was refused.
    expect(run.of("claude-code")).toMatchObject({
      outcome: "failed",
      channel: "next",
      from: STABLE,
      to: PRERELEASE,
      message: "`claude plugin update akm@akm-plugins --scope user` failed: claude could not do that",
    });
    expect(run.failed).toBe(true);
  });

  test("a switch back to stable registers the marketplace with no ref", async () => {
    world.claude({ source: "git", url: "https://example.test/akm-plugins.git", ref: "next" }, [user(STABLE)]);
    const run = await upgrade({ channel: "latest" });
    expect(world.log()).toContain("claude plugin marketplace add https://example.test/akm-plugins.git");
    // Both channels hold this build: the plugin moves channel and stays on its build.
    expect(run.of("claude-code")).toMatchObject({ outcome: "updated", channel: "latest", from: STABLE, to: STABLE });
    expect(run.failed).toBe(false);
  });

  test("a switch Claude refuses puts the marketplace back on the ref it had and installs the plugin again", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    // Only the add on the new branch fails.
    world.set((s) => {
      s.fail = [`claude plugin marketplace add ${REPO}@next`];
    });
    const run = await upgrade({ channel: "next" });
    expect(run.of("claude-code")).toMatchObject({ outcome: "failed", channel: "latest", from: OLD });
    expect(run.of("claude-code")?.message).toBe(
      `\`claude plugin marketplace add ${REPO}@next\` failed: claude could not do that`,
    );
    expect(world.log().slice(2, 6)).toEqual([
      "claude plugin marketplace remove akm-plugins",
      `claude plugin marketplace add ${REPO}@next`,
      `claude plugin marketplace add ${REPO}`,
      "claude plugin install akm@akm-plugins --scope user",
    ]);
    expect(world.state().claude?.installs).toHaveLength(1);
    expect(world.log()).not.toContain("claude plugin marketplace update akm-plugins");
    expect(run.failed).toBe(true);
  });

  test("a marketplace Claude will not remove is left as it was, and nothing is added", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    world.set((s) => {
      s.fail = ["claude plugin marketplace remove"];
    });
    const run = await upgrade({ channel: "next" });
    expect(run.of("claude-code")).toMatchObject({ outcome: "failed", channel: "latest", from: OLD, to: OLD });
    expect(run.of("claude-code")?.message).not.toContain("no longer has");
    expect(world.log().some((line) => / (add|install) /.test(line))).toBe(false);
  });

  test("when Claude refuses to put the marketplace back too, the reason carries the commands that restore the plugin", async () => {
    world.claude(claudeGithub("next"), [user(OLD)]);
    world.set((s) => {
      s.fail = ["claude plugin marketplace add"];
    });
    const run = await upgrade({ channel: "latest" });
    expect(run.of("claude-code")).toMatchObject({ outcome: "failed", from: OLD });
    expect(run.of("claude-code")?.message).toContain(
      `Claude Code no longer has the akm-plugins marketplace or the plugin; add them again with \`claude plugin marketplace add ${REPO}@next\` and \`claude plugin install akm@akm-plugins\``,
    );
    expect(world.log().some((line) => line.includes(" install "))).toBe(false);
    expect(run.failed).toBe(true);
  });

  test("a channel that would move the plugin back leaves it, unless a downgrade is allowed", async () => {
    world.claude(claudeGithub("next"), [user(PRERELEASE)]);
    const kept = await upgrade({ channel: "latest" });
    expect(kept.of("claude-code")).toMatchObject({ outcome: "current", channel: "next", to: PRERELEASE });
    expect(world.log()).toEqual(CLAUDE_READS);
    // Left on its channel on purpose: the run is done.
    expect(kept.failed).toBe(false);

    const moved = await upgrade({ channel: "latest", allowDowngrade: true });
    expect(moved.of("claude-code")).toMatchObject({ outcome: "updated", channel: "latest", to: STABLE });
  });

  test("a list Claude garbles after the update is the failure reported, with the build read before it", async () => {
    world.claude({ source: "github", repo: REPO }, [user(OLD)]);
    world.set((s) => {
      if (s.claude) s.claude.garbled = "after update";
    });
    const run = await upgrade();
    expect(run.of("claude-code")).toEqual({
      harness: "claude-code",
      from: OLD,
      channel: "latest",
      outcome: "failed",
      message: "Claude Code printed a plugin list akm cannot read",
    });
    expect(run.failed).toBe(true);
    // A switch Claude took before its list broke is reported on the channel it moved to.
    world.claude({ source: "github", repo: REPO }, [user(STABLE)]);
    world.set((s) => {
      if (s.claude) s.claude.garbled = "after update";
    });
    expect((await upgrade({ channel: "next" })).of("claude-code")).toMatchObject({
      outcome: "failed",
      channel: "next",
    });
  });

  test("the folder Claude keeps its plugins in is CLAUDE_CODE_PLUGIN_CACHE_DIR when that is set", async () => {
    world.claude({ source: "github", repo: REPO }, [user(OLD)]);
    const elsewhere = path.join(world.root, "claude-plugins");
    fs.renameSync(path.join(world.claudeDir, "plugins"), elsewhere);
    expect((await upgrade({ check: true })).of("claude-code")).toBeUndefined();
    world.env.CLAUDE_CODE_PLUGIN_CACHE_DIR = elsewhere;
    expect((await upgrade({ check: true })).of("claude-code")).toMatchObject({ outcome: "pending", from: OLD });
  });

  test("with no claude on PATH the plugin is skipped with the reason, as OpenCode's is", async () => {
    world.claude({ source: "github", repo: REPO }, [user(OLD)]);
    fs.rmSync(path.join(world.root, "bin", "claude"));
    const run = await upgrade();
    expect(run.of("claude-code")).toEqual({
      harness: "claude-code",
      outcome: "skipped",
      message: "`claude` is not on PATH, and only Claude Code can update its plugin",
    });
    expect(run.failed).toBe(false);
  });

  test("a marketplace that is a folder is left to its owner, and a check says the same as a run", async () => {
    world.claude({ source: "directory" }, [user(OLD)]);
    for (const run of [
      await upgrade({ check: true }),
      await upgrade(),
      await upgrade({ check: true, channel: "next" }),
      await upgrade({ channel: "next" }),
    ]) {
      expect(run.of("claude-code")).toMatchObject({ outcome: "skipped", from: OLD });
      expect(run.of("claude-code")?.message).toContain(
        "does not come from Git, so it has no release channels; update the plugin from its source",
      );
      expect(run.failed).toBe(false);
    }
    expect(world.log()).toEqual(CLAUDE_READS);
  });

  test("a claude that cannot answer is a failed entry, under a check too", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    world.set((s) => {
      s.fail = ["claude plugin list"];
    });
    for (const check of [true, false]) {
      const run = await upgrade({ check });
      expect(run.plugins).toEqual([
        { harness: "claude-code", outcome: "failed", message: expect.stringContaining("claude could not do that") },
      ]);
    }
  });

  test("a marketplace that holds nothing newer than the plugin leaves it current, whatever npm names", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    // npm names a newer build, and Claude's marketplace does not have it yet.
    world.set((s) => {
      if (s.claude) s.claude.stuck = true;
    });
    const run = await upgrade();
    expect(run.of("claude-code")).toMatchObject({ outcome: "current", from: OLD, to: OLD });
    expect(run.failed).toBe(false);
  });
});

posixOnly("Codex", () => {
  test("with no codex on PATH, or a marketplace that is not a Git one, the plugin is skipped with the reason", async () => {
    world.codex(undefined, OLD);
    const config = path.join(world.codexDir, "config.toml");
    fs.writeFileSync(config, '[marketplaces.akm-plugins]\nsource_type = "local"\nsource = "/work/akm-plugins"\n');
    for (const run of [await upgrade({ check: true }), await upgrade({ channel: "next" })]) {
      expect(run.of("codex")).toMatchObject({ outcome: "skipped", from: OLD, channel: "latest" });
      expect(run.of("codex")?.message).toContain("does not come from Git");
    }
    expect(world.log().some((line) => line.includes("marketplace remove") || line.includes("upgrade"))).toBe(false);
    fs.rmSync(path.join(world.root, "bin", "codex"));
    expect((await upgrade()).of("codex")).toEqual({
      harness: "codex",
      outcome: "skipped",
      message: "`codex` is not on PATH, and only Codex can update its plugin",
    });
  });

  test("an update is Codex's own marketplace upgrade", async () => {
    world.codex(undefined, OLD);
    const run = await upgrade();
    expect(run.plugins).toEqual([{ harness: "codex", from: OLD, to: STABLE, channel: "latest", outcome: "updated" }]);
    expect(world.log()).toEqual([CODEX_READ, "codex plugin marketplace upgrade akm-plugins", CODEX_READ]);
  });

  test("Codex's updater runs on every upgrade without npm, and a plugin it leaves as it was is current", async () => {
    world.codex(undefined, STABLE);
    const run = await upgrade({ offline: true });
    expect(run.plugins).toEqual([
      { harness: "codex", from: STABLE, to: STABLE, channel: "latest", outcome: "current" },
    ]);
    expect(world.log()).toEqual([CODEX_READ, "codex plugin marketplace upgrade akm-plugins", CODEX_READ]);
    expect(run.asked.releases).toEqual([]);
    expect(run.failed).toBe(false);
  });

  test("a channel switch removes the marketplace and adds it on the channel's branch", async () => {
    world.codex(undefined, STABLE);
    const run = await upgrade({ channel: "next" });
    expect(run.of("codex")).toMatchObject({ outcome: "updated", channel: "next", from: STABLE, to: PRERELEASE });
    expect(world.log()).toEqual([
      CODEX_READ,
      "codex plugin marketplace remove akm-plugins",
      `codex plugin marketplace add ${REPO} --ref next`,
      CODEX_READ,
      "codex plugin marketplace upgrade akm-plugins",
      CODEX_READ,
    ]);
  });

  test("a switch Codex refuses puts the marketplace back on the ref it had", async () => {
    world.codex("next", OLD);
    // Only the add with no ref fails.
    world.set((s) => {
      s.fail = [`codex plugin marketplace add ${REPO}$`];
    });
    const run = await upgrade({ channel: "latest" });
    expect(run.of("codex")).toMatchObject({ outcome: "failed", channel: "next", from: OLD });
    expect(world.log().slice(1, 4)).toEqual([
      "codex plugin marketplace remove akm-plugins",
      `codex plugin marketplace add ${REPO}`,
      `codex plugin marketplace add ${REPO} --ref next`,
    ]);
    expect(run.failed).toBe(true);
  });

  test("a marketplace Codex will not remove is left as it was, and nothing is added", async () => {
    world.codex("next", OLD);
    world.set((s) => {
      s.fail = ["codex plugin marketplace remove"];
    });
    const run = await upgrade({ channel: "latest" });
    expect(run.of("codex")).toMatchObject({ outcome: "failed", channel: "next", from: OLD });
    expect(run.of("codex")?.message).toContain("codex could not do that");
    expect(run.of("codex")?.message).not.toContain("no longer has");
    expect(world.log().some((line) => line.startsWith("codex plugin marketplace add"))).toBe(false);
  });

  test("when Codex refuses to put the marketplace back too, the reason carries the command that adds it", async () => {
    world.codex("next", OLD);
    world.set((s) => {
      s.fail = ["codex plugin marketplace add"];
    });
    const run = await upgrade({ channel: "latest" });
    expect(run.of("codex")).toMatchObject({ outcome: "failed", from: OLD });
    expect(run.of("codex")?.message).toContain(
      `Codex no longer has the akm-plugins marketplace; add it again with \`codex plugin marketplace add ${REPO} --ref next\``,
    );
    expect(run.failed).toBe(true);
  });

  test("a config with no akm-plugins marketplace has no entry and runs nothing", async () => {
    world.codex(undefined, OLD);
    fs.writeFileSync(path.join(world.codexDir, "config.toml"), 'model = "kept"\n');
    expect((await upgrade()).plugins).toEqual([]);
    expect(world.log()).toEqual([]);
  });

  test("a config that cannot be parsed is a failed entry", async () => {
    world.codex(undefined, OLD);
    fs.writeFileSync(path.join(world.codexDir, "config.toml"), "[marketplaces\n");
    expect((await upgrade()).of("codex")).toMatchObject({ outcome: "failed" });
  });
});

posixOnly("OpenCode 1", () => {
  const cacheVersion = (spec: string) =>
    JSON.parse(
      fs.readFileSync(
        path.join(world.opencodeCacheDir, "packages", spec, "node_modules", "akm-opencode", "package.json"),
        "utf8",
      ),
    ).version;

  test("an update moves the cached build to the trash and has OpenCode fetch it again", async () => {
    world.opencode("1.18.25");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode@next"] }');
    const folder = world.cached("akm-opencode@next", OLD);
    const run = await upgrade();
    expect(run.plugins).toEqual([
      { harness: "opencode", from: OLD, to: PRERELEASE, channel: "next", outcome: "updated" },
    ]);
    expect(cacheVersion("akm-opencode@next")).toBe(PRERELEASE);
    // Moved to the trash, not deleted.
    const trashed = (fs.readdirSync(world.root, { recursive: true }) as string[]).filter((item) => /Trash/.test(item));
    expect(trashed.some((item) => item.includes("akm-opencode@next"))).toBe(true);
    // From a temporary folder, so no project's OpenCode config is read.
    const refresh = world.logWithFolders().find((line) => line.includes("debug config")) as string;
    expect(refresh).toContain("akm-opencode-prefetch-");
    expect(fs.existsSync(folder)).toBe(true);
  });

  test("an OpenCode that fetched nothing is failed, with when it will fetch and where the old build is", async () => {
    world.opencode("1.18.25");
    world.set((s) => {
      if (s.opencode) s.opencode.fetchesNothing = true;
    });
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", OLD);
    const run = await upgrade();
    expect(run.of("opencode")).toMatchObject({
      outcome: "failed",
      from: OLD,
      message:
        "OpenCode did not fetch the plugin; it fetches it the next time it starts (the old cache is in the trash)",
    });
  });

  test("a running OpenCode defers the update and the cache is left", async () => {
    world.opencode("1.18.25");
    world.set((s) => {
      if (s.opencode) s.opencode.running = true;
    });
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", OLD);
    const run = await upgrade();
    expect(run.of("opencode")).toEqual({
      harness: "opencode",
      from: OLD,
      to: STABLE,
      channel: "latest",
      outcome: "deferred",
      message: "OpenCode is running",
    });
    expect(cacheVersion("akm-opencode@latest")).toBe(OLD);
    // An update that waits is not a failed run, with or without a channel asked for: its entry says what to do.
    expect(run.failed).toBe(false);
    for (const channel of ["latest", "next"]) {
      const asked = await upgrade({ channel });
      expect(asked.of("opencode")).toMatchObject({ outcome: "deferred", channel: "latest", targetChannel: channel });
      expect(asked.failed).toBe(false);
    }
  });

  const linuxOnly = process.platform === "linux" ? test : test.skip;
  linuxOnly("a running OpenCode 2 does not defer OpenCode 1's update, and a running OpenCode 1 does", async () => {
    world.opencode("1.18.25");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    // A real process whose program is named `opencode` and answers `--version` as that OpenCode does.
    const running = (version: string) => {
      const dir = fs.mkdtempSync(path.join(world.root, "running-"));
      const program = path.join(dir, "opencode");
      fs.writeFileSync(
        program,
        `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version}; exit 0; fi\nwhile :; do sleep 1; done\n`,
      );
      fs.chmodSync(program, 0o755);
      return Bun.spawn([program, "serve", "--service"], { stdout: "ignore", stderr: "ignore" });
    };
    for (const [version, outcome] of [
      ["2.1.4", "updated"],
      ["1.18.25", "deferred"],
    ] as const) {
      world.cached("akm-opencode@latest", OLD);
      const service = running(version);
      try {
        world.set((s) => {
          if (s.opencode) s.opencode.running = service.pid;
        });
        expect((await upgrade()).of("opencode")).toMatchObject({ outcome, from: OLD });
      } finally {
        service.kill();
        await service.exited;
      }
    }
  });

  test("a channel switch changes only the plugin's name in OpenCode's config", async () => {
    world.opencode("1.18.25");
    const file = writeOpenCodeConfig(
      `{
  // the person's own comment
  "model": "kept",
  "plugin": ["first", ["akm-opencode", { "readonly": true }]]
}
`,
      "opencode.jsonc",
    );
    world.cached("akm-opencode@latest", STABLE);
    const run = await upgrade({ channel: "next" });
    expect(run.of("opencode")).toMatchObject({ outcome: "updated", channel: "next", to: PRERELEASE });
    expect(fs.readFileSync(file, "utf8")).toBe(
      `{
  // the person's own comment
  "model": "kept",
  "plugin": ["first", ["akm-opencode@next", { "readonly": true }]]
}
`,
    );
    expect(fs.readdirSync(world.opencodeConfigDir)).toEqual(["opencode.jsonc"]);
  });

  test("the config OpenCode reads last is the one that counts, and OPENCODE_CONFIG comes first", async () => {
    world.opencode("1.18.25");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    writeOpenCodeConfig('{ "plugin": ["akm-opencode@next"] }', "opencode.jsonc");
    world.cached("akm-opencode@next", PRERELEASE);
    expect((await upgrade({ check: true })).of("opencode")).toMatchObject({ channel: "next", outcome: "current" });

    const named = path.join(world.root, "named.json");
    fs.writeFileSync(named, '{ "plugin": ["akm-opencode@0.10.100"] }');
    world.env.OPENCODE_CONFIG = named;
    world.cached("akm-opencode@0.10.100", OLD);
    expect((await upgrade({ check: true })).of("opencode")).toMatchObject({ channel: "pinned", from: OLD });
  });

  test("a cached plugin no global config names is left alone: OpenCode would not fetch it again for akm", async () => {
    world.opencode("1.18.25");
    const folder = world.cached("akm-opencode@latest", OLD);
    expect((await upgrade()).plugins).toEqual([]);
    expect(fs.existsSync(folder)).toBe(true);
    expect(world.log()).toEqual([]);
  });

  test("a config that names the plugin before OpenCode has fetched it has nothing to update", async () => {
    world.opencode("1.18.25");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    expect((await upgrade()).plugins).toEqual([]);
  });

  test("OpenCode 2 on PATH is not asked to rebuild OpenCode 1's cache", async () => {
    world.opencode("2.1.4");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", OLD);
    const run = await upgrade();
    expect(run.of("opencode")).toBeUndefined();
    expect(world.log()).not.toContain("opencode debug config");
  });

  test("a config that names the plugin with no opencode on PATH is skipped with the reason", async () => {
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", OLD);
    const run = await upgrade();
    expect(run.of("opencode")).toMatchObject({ outcome: "skipped", from: OLD });
    expect(run.of("opencode")?.message).toContain("is not on PATH");
    expect(run.failed).toBe(false);
  });

  test("a plugin akm has to leave alone does not fail a channel switch: its reason is the whole report", async () => {
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", STABLE);
    const run = await upgrade({ channel: "next" });
    expect(run.of("opencode")).toMatchObject({ outcome: "skipped", channel: "latest", targetChannel: "next" });
    expect(run.failed).toBe(false);
  });

  test("a switch OpenCode fetched nothing for is failed, with when it will fetch", async () => {
    world.opencode("1.18.25");
    world.set((s) => {
      if (s.opencode) s.opencode.fetchesNothing = true;
    });
    const file = writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    world.cached("akm-opencode@latest", STABLE);
    const run = await upgrade({ channel: "next" });
    expect(run.of("opencode")).toMatchObject({
      outcome: "failed",
      channel: "next",
      message: "OpenCode did not fetch the plugin; it fetches it the next time it starts",
    });
    expect(fs.readFileSync(file, "utf8")).toContain("akm-opencode@next");
    expect(run.failed).toBe(true);
  });

  test("a plugin held to one build that OpenCode has not fetched has nothing to report", async () => {
    world.opencode("1.18.25");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode@0.10.100"] }');
    expect((await upgrade()).plugins).toEqual([]);
  });

  test("a config that cannot be parsed is a failed entry", async () => {
    world.opencode("1.18.25");
    writeOpenCodeConfig("{ not json");
    const run = await upgrade({ check: true });
    expect(run.of("opencode")).toMatchObject({ outcome: "failed" });
    expect(run.of("opencode")?.message).toContain("could not parse");
  });

  test("a process in a container does not count as this host's OpenCode", () => {
    const proc = path.join(world.root, "proc");
    const write = (pid: string, cgroup: string) => {
      fs.mkdirSync(path.join(proc, pid), { recursive: true });
      fs.writeFileSync(path.join(proc, pid, "cgroup"), cgroup);
    };
    write("1", "0::/system.slice/docker-abc.scope\n");
    write("2", "0::/user.slice/session.scope\n");
    expect(usesHostCache("1", proc)).toBe(false);
    expect(usesHostCache("2", proc)).toBe(true);
    // Unreadable counts as this host's, so the update waits.
    expect(usesHostCache("3", proc)).toBe(true);
  });
});

posixOnly("OpenCode 2", () => {
  const newestBuild = (spec: string) => {
    const folder = path.join(world.opencodeCacheDir, "npm", spec);
    const build = fs.readdirSync(folder).sort().pop() as string;
    return JSON.parse(
      fs.readFileSync(path.join(folder, build, "node_modules", "akm-opencode-v2", "package.json"), "utf8"),
    ).version;
  };

  test("an update is OpenCode's own plugin update, for the spec its config names", async () => {
    world.opencode("2.1.4");
    writeOpenCodeConfig('{ "plugins": ["akm-opencode-v2@next"] }');
    world.cached("akm-opencode-v2@next", OLD);
    const run = await upgrade();
    expect(run.plugins).toEqual([
      { harness: "opencode-v2", from: OLD, to: PRERELEASE, channel: "next", outcome: "updated" },
    ]);
    expect(world.log()).toContain("opencode plugin update akm-opencode-v2@next");
    expect(newestBuild("akm-opencode-v2@next")).toBe(PRERELEASE);
  });

  test("`opencode2` beside an OpenCode 1 `opencode` is the one asked", async () => {
    world.opencode("2.1.4", "opencode2");
    writeOpenCodeConfig('{ "plugins": ["akm-opencode-v2"] }');
    world.cached("akm-opencode-v2@latest", OLD);
    expect((await upgrade()).of("opencode-v2")).toMatchObject({ outcome: "updated", to: STABLE });
    expect(world.log()).toContain("opencode2 plugin update akm-opencode-v2");
  });

  test("a running OpenCode 2 does not defer it: the new build goes beside the old one", async () => {
    world.opencode("2.1.4");
    world.set((s) => {
      if (s.opencode) s.opencode.running = true;
    });
    writeOpenCodeConfig('{ "plugins": ["akm-opencode-v2"] }');
    world.cached("akm-opencode-v2@latest", OLD);
    expect((await upgrade()).of("opencode-v2")).toMatchObject({ outcome: "updated" });
  });

  test("a channel switch keeps the entry's options, and waits for OpenCode 2 to load the edited config", async () => {
    world.opencode("2.1.4");
    world.set((s) => {
      if (s.opencode) s.opencode.notConfiguredAnswers = 1;
    });
    const file = writeOpenCodeConfig(
      '{\n  "plugins": [{ "package": "akm-opencode-v2@next", "options": { "readonly": true } }]\n}\n',
      "opencode.jsonc",
    );
    world.cached("akm-opencode-v2@next", STABLE);
    const run = await upgrade({ channel: "latest" });
    expect(run.of("opencode-v2")).toMatchObject({ outcome: "updated", channel: "latest", from: STABLE, to: STABLE });
    expect(fs.readFileSync(file, "utf8")).toBe(
      '{\n  "plugins": [{ "package": "akm-opencode-v2", "options": { "readonly": true } }]\n}\n',
    );
    // Asked again after the "not configured" answer.
    expect(world.log().filter((line) => line === "opencode plugin update akm-opencode-v2")).toHaveLength(2);
    expect(run.failed).toBe(false);
  }, 20_000);

  test("a plugin under the key OpenCode 2 no longer writes is skipped with what to do", async () => {
    world.opencode("2.1.4");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode-v2"] }');
    world.cached("akm-opencode-v2@latest", OLD);
    const run = await upgrade();
    expect(run.of("opencode-v2")).toMatchObject({ outcome: "skipped" });
    expect(run.of("opencode-v2")?.message).toContain('move it to "plugins"');
    expect(world.log()).not.toContain("opencode plugin update akm-opencode-v2");
  });

  test("OpenCode 1's package in the same config is not OpenCode 2's plugin", async () => {
    world.opencode("2.1.4");
    writeOpenCodeConfig('{ "plugins": ["akm-opencode"] }');
    expect((await upgrade()).plugins).toEqual([]);
  });
});

posixOnly("the newest release", () => {
  test("when it cannot be read, a check says unknown, and a run fails where it needs the answer and changes nothing there", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    world.opencode("1.18.25");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode"] }');
    const cache = world.cached("akm-opencode@latest", OLD);
    const checked = await upgrade({ check: true, offline: true });
    expect(checked.plugins.map((entry) => [entry.harness, entry.outcome, entry.message])).toEqual([
      ["opencode", "unknown", "npm did not answer"],
      ["claude-code", "unknown", "npm did not answer"],
    ]);
    // OpenCode's plugin comes from npm, so its update waits for npm. Claude's updater knows without it.
    const run = await upgrade({ offline: true });
    expect(run.plugins.map((entry) => [entry.harness, entry.outcome])).toEqual([
      ["opencode", "failed"],
      ["claude-code", "updated"],
    ]);
    expect(fs.existsSync(cache)).toBe(true);
    expect(run.failed).toBe(true);
    // A switch must not move a plugin back, and only npm says what the other channel holds.
    const switched = await upgrade({ offline: true, channel: "next" });
    expect(switched.of("claude-code")).toMatchObject({
      outcome: "failed",
      channel: "latest",
      message: "npm did not answer",
    });
    expect(world.log()).toEqual(CLAUDE_READS);
  });

  test("a plugin held to one build needs no release to be read", async () => {
    world.claude(claudeGithub("v0.10.100"), [user(OLD)]);
    expect((await upgrade({ offline: true })).of("claude-code")).toMatchObject({ outcome: "current" });
  });
});

posixOnly("the whole upgrade", () => {
  test("every plugin is handled in one run, each on the channel it follows", async () => {
    world.claude(claudeGithub("next"), [user(OLD)]);
    world.codex(undefined, OLD);
    world.opencode("1.18.25");
    writeOpenCodeConfig('{ "plugin": ["akm-opencode@next"] }');
    world.cached("akm-opencode@next", PRERELEASE);
    const run = await upgrade();
    expect(run.plugins.map((entry) => [entry.harness, entry.channel, entry.outcome, entry.to])).toEqual([
      ["opencode", "next", "current", PRERELEASE],
      ["claude-code", "next", "updated", PRERELEASE],
      ["codex", "latest", "updated", STABLE],
    ]);
  });

  test("--channel names the channel in every entry and in the result", async () => {
    world.claude(claudeGithub(), [user(STABLE)]);
    const run = await upgrade({ check: true, channel: "next" });
    expect(run.result).toMatchObject({ channel: "next", currentChannel: "latest", targetChannel: "next" });
    expect(run.of("claude-code")).toEqual({
      harness: "claude-code",
      from: STABLE,
      to: PRERELEASE,
      channel: "latest",
      targetChannel: "next",
      outcome: "pending",
    });
    expect(world.log()).toEqual(CLAUDE_READS);
  });

  test("--channel on plugins that already follow it switches nothing: their updaters run as on any upgrade", async () => {
    world.claude(claudeGithub("next"), [user(PRERELEASE)]);
    world.codex("next", PRERELEASE);
    const run = await upgrade({ channel: "next", akm: PRERELEASE });
    expect(run.plugins.map((entry) => entry.outcome)).toEqual(["current", "current"]);
    expect(world.log().some((line) => / marketplace (remove|add) /.test(line))).toBe(false);
    expect(run.failed).toBe(false);
  });

  test("--next chooses akm's own release and leaves every plugin on its channel", async () => {
    world.claude(claudeGithub(), [user(STABLE)]);
    const run = await upgrade({ next: true });
    expect(run.asked.channel).toBe("next");
    expect(run.of("claude-code")).toEqual({
      harness: "claude-code",
      from: STABLE,
      to: STABLE,
      channel: "latest",
      outcome: "current",
    });
  });

  test("akm follows the channel of its own version until one is recorded, and then the recorded one", async () => {
    expect((await upgrade({ akm: "0.10.300-beta.1" })).asked.channel).toBe("next");
    expect((await upgrade({ akm: "0.10.200" })).asked.channel).toBe("latest");
    const config = path.join(world.env.XDG_CONFIG_HOME as string, "akm", "config.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    // An akm on prereleases that has since installed a stable build still follows prereleases.
    fs.writeFileSync(config, '{ "upgrade": { "channel": "next" } }');
    const stable = await upgrade({ akm: "0.10.200", check: true });
    expect(stable.asked.channel).toBe("next");
    expect(stable.result).toMatchObject({ channel: "next", currentChannel: "next" });
    fs.writeFileSync(config, '{ "upgrade": { "channel": "latest" } }');
    expect((await upgrade({ akm: "0.10.300-beta.1" })).asked.channel).toBe("latest");
  });

  test("--channel records the channel for later runs; a check and a run with no channel record nothing", async () => {
    expect((await upgrade({ channel: "next" })).asked.recorded).toBe("next");
    expect((await upgrade({ channel: "latest", akm: "0.10.300-beta.1" })).asked.recorded).toBe("latest");
    expect((await upgrade({ channel: "next", check: true })).asked.recorded).toBeUndefined();
    expect((await upgrade()).asked.recorded).toBeUndefined();
    expect((await upgrade({ next: true })).asked.recorded).toBeUndefined();
  });

  test("a channel whose newest akm is older leaves akm where it is", async () => {
    const run = await upgrade({ channel: "latest", akm: "0.10.300-beta.1", akmNewest: "0.10.200" });
    expect(run.result).toMatchObject({ message: "akm stays at 0.10.300-beta.1; latest has nothing newer" });
    expect(run.asked.install).toMatchObject({ targetVersion: "0.10.300-beta.1" });
  });

  test("a check and a run say the same of an akm that stays where it is", async () => {
    const asked = { channel: "latest", akm: "0.10.300-beta.1", akmNewest: "0.10.200" };
    const message = "akm stays at 0.10.300-beta.1; latest has nothing newer";
    for (const run of [await upgrade({ ...asked, check: true }), await upgrade(asked)]) {
      expect(run.result).toMatchObject({ message });
      expect(formatUpgradePlain(run.result as unknown as Record<string, unknown>)?.split("\n")[0]).toBe(message);
    }
  });

  test("an akm that cannot replace itself still has its plugins moved to the channel, as a check says", async () => {
    world.claude(claudeGithub(), [user(STABLE)]);
    const asked = { channel: "next", akmNewest: "0.10.201" };
    expect((await upgrade({ ...asked, check: true })).of("claude-code")).toMatchObject({ outcome: "pending" });
    const run = await upgrade({ ...asked, upgraded: { upgraded: false, message: "akm runs as a dependency" } });
    expect(run.of("claude-code")).toMatchObject({ outcome: "updated", channel: "next" });
    expect(run.failed).toBe(false);
  });

  test("an install that did not take leaves the plugins as they are", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    const run = await upgrade({ akmNewest: "0.10.201", upgraded: { installationFailed: true, upgraded: false } });
    expect(run.plugins).toEqual([]);
    expect(run.failed).toBe(true);
    expect(world.log()).toEqual([]);
  });

  test("a blocked migration fails the run after the plugins are updated", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    const run = await upgrade({ upgraded: { migration: { status: "blocked" } } });
    expect(run.of("claude-code")).toMatchObject({ outcome: "updated" });
    expect(run.failed).toBe(true);
  });

  test("the channel flags are checked before anything runs", async () => {
    world.claude(claudeGithub(), [user(OLD)]);
    await expect(upgrade({ channel: "beta" })).rejects.toThrow("--channel must be latest or next");
    await expect(upgrade({ channel: "latest", next: true })).rejects.toThrow("--next conflicts with --channel latest");
    await expect(upgrade({ allowDowngrade: true })).rejects.toThrow("--allow-downgrade requires --channel");
    expect(world.log()).toEqual([]);
  });
});

describe("what the terminal prints for plugins", () => {
  const lines = (plugins: PluginUpgradeEntry[]) =>
    (formatUpgradePlain({ currentVersion: "1.0.0", newVersion: "1.0.0", upgraded: false, plugins }) ?? "").split("\n");

  test("one line for each plugin the run changed, will change, or left for a reason", () => {
    const printed = lines([
      { harness: "claude-code", outcome: "updated", from: OLD, to: STABLE, channel: "latest" },
      { harness: "codex", outcome: "failed", from: OLD, message: "codex could not do that" },
      {
        harness: "opencode",
        outcome: "deferred",
        from: OLD,
        message: "OpenCode is running",
      },
      {
        harness: "opencode-v2",
        outcome: "current",
        from: STABLE,
        to: STABLE,
        channel: "next",
        targetChannel: "latest",
      },
    ]);
    expect(printed).toContain(`Claude Code plugin updated v${OLD} → v${STABLE} (latest)`);
    expect(printed).toContain("Codex plugin failed: codex could not do that");
    expect(printed).toContain(
      "OpenCode plugin waits: OpenCode is running. Quit the agent, then run this command again",
    );
    expect(printed).toContain(`OpenCode 2 plugin stays on next at v${STABLE}; latest has nothing newer`);
  });

  test("a channel switch names the channel the plugin goes to, before and after", () => {
    const entry = { harness: "claude-code", from: STABLE, channel: "latest", targetChannel: "next" } as const;
    expect(lines([{ ...entry, outcome: "pending", to: PRERELEASE }])).toContain(
      `Claude Code plugin v${STABLE} → v${PRERELEASE} (next) available`,
    );
    expect(lines([{ ...entry, outcome: "pending", to: STABLE }])).toContain("Claude Code plugin would move to next");
    expect(lines([{ ...entry, outcome: "updated", to: STABLE, channel: "next" }])).toContain(
      `Claude Code plugin now follows next at v${STABLE}`,
    );
    // A switch that moved the channel and then failed says where the plugin is now.
    expect(lines([{ ...entry, outcome: "failed", channel: "next", message: "claude could not do that" }])).toContain(
      "Claude Code plugin failed: claude could not do that (it follows next)",
    );
  });

  test("nothing for a plugin that is current", () => {
    const printed = lines([
      { harness: "claude-code", outcome: "current", from: STABLE, to: STABLE, channel: "latest" },
    ]);
    expect(printed.join("\n")).not.toContain("plugin");
  });
});
