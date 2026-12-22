// Integration (spawns real processes): `akm upgrade`'s plugin step runs
// against stand-in `claude`, `codex`, `opencode`, `npm`, `pgrep` and
// `trash-put` scripts on a PATH that holds nothing else. No network, no real
// harness is touched.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { collectPluginStalenessAdvisories } from "../../src/commands/health/plugin-staleness";
import { runUpgrade, type UpgradeRunDependencies } from "../../src/commands/sources/plugin-upgrade";
import { openCodeConfigSpec, usesHostCache } from "../../src/commands/sources/plugin-upgrade-opencode";
import { moveToTrash } from "../../src/core/trash";
import { OPENCODE_V1 } from "../../src/integrations/harnesses/opencode/plugin-layout";
import { shapeForCommand } from "../../src/output/shapes";
import { formatUpgradePlain } from "../../src/output/text/lifecycle-format";
import type { UpgradeCheckResponse, UpgradeResponse } from "../../src/sources/types";
import { makeSandboxDir, withEnv } from "../_helpers/sandbox";

const posixOnly = process.platform === "win32" ? describe.skip : describe;

interface World {
  root: string;
  bin: string;
  state: string;
  cache: string;
  log: string;
  env: Record<string, string>;
  cleanup: () => void;
}

let world: World;

beforeEach(() => {
  const sandbox = makeSandboxDir("akm-upgrade-plugins");
  const root = sandbox.dir;
  const bin = path.join(root, "bin");
  const state = path.join(root, "state");
  const cache = path.join(root, "xdg-cache");
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  fs.mkdirSync(cache);
  const log = path.join(root, "commands.log");
  fs.writeFileSync(log, "");
  world = {
    root,
    bin,
    state,
    cache,
    log,
    cleanup: sandbox.cleanup,
    env: {
      PATH: bin,
      XDG_CACHE_HOME: cache,
      XDG_CONFIG_HOME: path.join(root, "xdg-config"),
      OPENCODE_CONFIG: "",
      XDG_DATA_HOME: path.join(root, "xdg-data"),
      CODEX_HOME: path.join(root, "codex-home"),
      STUB_LOG: log,
      STUB_STATE: state,
    },
  };
});

afterEach(() => {
  world.cleanup();
});

function stub(name: string, body: string): void {
  const file = path.join(world.bin, name);
  fs.writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> "$STUB_LOG"\n${body}\n`);
  fs.chmodSync(file, 0o755);
}

function setState(key: string, value: string): void {
  fs.writeFileSync(path.join(world.state, key), value);
}

/** A `claude` whose installed akm plugin sits at `from` and moves to `to` on `plugin update`. */
function stubClaude(opts: {
  from: string;
  to: string;
  marketplace?: boolean;
  /** The ref the marketplace follows; none means the default branch. */
  ref?: string;
  installed?: boolean;
  failOn?: string;
}): void {
  setState("claude-version", opts.from);
  setState("claude-next", opts.to);
  const refField = opts.ref ? `,"ref":"${opts.ref}"` : "";
  const marketplaces = opts.marketplace === false ? "[]" : `[{"name":"akm-plugins"${refField}}]`;
  const plugins = opts.installed === false ? "[]" : '[{"id":"akm@akm-plugins","version":"%s"}]';
  stub(
    "claude",
    `case "$*" in
"plugin marketplace list --json") printf '%s\\n' '${marketplaces}';;
"plugin list --json") read v < "$STUB_STATE/claude-version"; printf '${plugins}\\n' "$v";;
"plugin marketplace update akm-plugins") ${opts.failOn === "marketplace" ? 'echo "git fetch failed" >&2; exit 1' : ":"};;
"plugin update akm@akm-plugins") read n < "$STUB_STATE/claude-next"; printf '%s' "$n" > "$STUB_STATE/claude-version";;
*) exit 2;;
esac`,
  );
}

/** The akm-cli Codex's plugin cache holds for an installed plugin version (omitted: no package). */
function writeCodexEngine(plugin: string, engine?: string): void {
  const dir = path.join(
    world.root,
    "codex-home",
    "plugins",
    "cache",
    "akm-plugins",
    "akm",
    plugin,
    "node_modules",
    "akm-cli",
  );
  fs.mkdirSync(dir, { recursive: true });
  if (engine) fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "akm-cli", version: engine }));
}

function stubCodex(opts: { from: string; to: string; installed?: boolean }): void {
  setState("codex-version", opts.from);
  setState("codex-next", opts.to);
  const installed =
    opts.installed === false
      ? '{"installed":[],"available":[]}'
      : '{"installed":[{"pluginId":"akm@akm-plugins","version":"%s"}],"available":[]}';
  stub(
    "codex",
    `case "$*" in
"plugin list --marketplace akm-plugins --json") read v < "$STUB_STATE/codex-version"; printf '${installed}\\n' "$v";;
"plugin marketplace upgrade akm-plugins") read n < "$STUB_STATE/codex-next"; printf '%s' "$n" > "$STUB_STATE/codex-version";;
*) exit 2;;
esac`,
  );
}

/** Codex's config.toml, as `codex plugin marketplace add` writes the akm-plugins entry. */
function writeCodexConfig(ref?: string): void {
  const dir = path.join(world.root, "codex-home");
  fs.mkdirSync(dir, { recursive: true });
  const refLine = ref ? `ref = "${ref}"\n` : "";
  fs.writeFileSync(
    path.join(dir, "config.toml"),
    `[marketplaces.other]\nref = "other"\n\n[marketplaces.akm-plugins]\nsource_type = "git"\n${refLine}\n[features]\nx = true\n`,
  );
}

function cacheDir(tag = "latest"): string {
  return path.join(world.cache, "opencode", "packages", `akm-opencode@${tag}`);
}

function writeCachedOpenCode(version: string, tag = "latest"): void {
  const dir = path.join(cacheDir(tag), "node_modules", "akm-opencode");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "akm-opencode", version }));
}

/**
 * `npm view akm-opencode@latest ...` answers `latest`/`pin`; `opencode debug config`
 * re-creates the cache at `latest`; `pgrep` reports OpenCode running or not;
 * `trash-put` moves its argument into the stub trash.
 */
function stubOpenCode(opts: { latest: string; pin: string; running: boolean; npmFails?: boolean }): void {
  stub(
    "npm",
    opts.npmFails
      ? 'echo "registry unreachable" >&2; exit 1'
      : `printf '{"version":"${opts.latest}","dependencies.akm-cli":"${opts.pin}"}\\n'`,
  );
  const pkgDir = path.join(cacheDir(), "node_modules", "akm-opencode");
  stub(
    "opencode",
    `case "$*" in
"--version") echo 1.0.0;;
"debug config") pwd >> "$STUB_LOG"; /bin/mkdir -p "${pkgDir}"; printf '{"version":"${opts.latest}"}' > "${pkgDir}/package.json";;
*) exit 2;;
esac`,
  );
  stub("pgrep", opts.running ? `echo ${process.pid}` : "exit 1");
  stub("trash-put", `/bin/mkdir -p "$STUB_STATE/trash" && /bin/mv "$1" "$STUB_STATE/trash/"`);
}

function commands(): string[] {
  return fs.readFileSync(world.log, "utf8").split("\n").filter(Boolean);
}

const MUTATING = [
  "claude plugin marketplace update",
  "claude plugin update",
  "codex plugin marketplace upgrade",
  "trash-put",
  "opencode debug config",
];

function mutations(): string[] {
  return commands().filter((line) => MUTATING.some((m) => line.startsWith(m)));
}

function fakeDeps(
  latest: string,
  current = "0.9.20",
): UpgradeRunDependencies & {
  upgradeCalls: UpgradeCheckResponse[];
  channels: string[];
  targets: Array<string | undefined>;
} {
  const upgradeCalls: UpgradeCheckResponse[] = [];
  const channels: string[] = [];
  const targets: Array<string | undefined> = [];
  return {
    upgradeCalls,
    channels,
    targets,
    checkForUpdate: async (_version, channel) => {
      channels.push(channel);
      return {
        currentVersion: current,
        latestVersion: latest,
        updateAvailable: current !== latest,
        installMethod: "npm",
      };
    },
    performUpgrade: async (check, opts): Promise<UpgradeResponse> => {
      upgradeCalls.push(check);
      targets.push(opts.targetVersion);
      return {
        currentVersion: check.currentVersion,
        newVersion: check.latestVersion,
        upgraded: check.updateAvailable,
        installMethod: check.installMethod,
        migration: { status: "current" },
      };
    },
  };
}

const UPGRADE = { check: false, force: false, skipPostUpgrade: true };
const CHECK = { check: true, force: false, skipPostUpgrade: true };

async function upgrade(args = UPGRADE, deps = fakeDeps("0.9.28", "0.9.28")) {
  return withEnv(world.env, () => runUpgrade(args, "0.9.28", deps));
}

function entry(run: Awaited<ReturnType<typeof upgrade>>, harness: string) {
  const found = run.result.plugins.find((p) => p.harness === harness);
  if (!found) throw new Error(`no ${harness} entry`);
  return found;
}

posixOnly("akm upgrade: plugin step", () => {
  test("a package manager that installs the wrong version makes the upgrade incomplete", async () => {
    stubClaude({ from: "0.9.26", to: "0.9.27" });
    const deps = fakeDeps("0.9.29", "0.9.28");
    deps.performUpgrade = async (check) => ({
      currentVersion: check.currentVersion,
      newVersion: check.latestVersion,
      upgraded: false,
      installationFailed: true,
      installMethod: check.installMethod,
      message: "npm install succeeded, but akm still reports v0.9.28",
      migration: { status: "current" },
    });

    const run = await upgrade(UPGRADE, deps);

    expect(run.mode === "upgrade" && run.failed).toBe(true);
    expect(run.result.plugins).toEqual([]);
    expect(mutations()).toEqual([]);
  });

  test("every harness absent: all skipped, nothing run, exit clean", async () => {
    const run = await upgrade();
    expect(run.result.plugins.map((p) => p.outcome)).toEqual(["skipped", "skipped", "skipped"]);
    expect(entry(run, "claude-code").message).toContain("not on PATH");
    expect(mutations()).toEqual([]);
    expect(run.mode === "upgrade" && run.failed).toBe(false);
  });

  describe("Claude Code", () => {
    test("refreshes the marketplace, then the plugin, and reports the version move", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27" });
      const run = await upgrade();
      expect(entry(run, "claude-code")).toMatchObject({ outcome: "updated", from: "0.9.26", to: "0.9.27" });
      expect(mutations()).toEqual([
        "claude plugin marketplace update akm-plugins",
        "claude plugin update akm@akm-plugins",
      ]);
    });

    test("current when the refresh changes nothing", async () => {
      stubClaude({ from: "0.9.27", to: "0.9.27" });
      const run = await upgrade();
      expect(entry(run, "claude-code")).toMatchObject({ outcome: "current", from: "0.9.27", to: "0.9.27" });
    });

    test("skipped, and nothing run, when the akm-plugins marketplace is not configured", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27", marketplace: false });
      const run = await upgrade();
      expect(entry(run, "claude-code")).toMatchObject({ outcome: "skipped" });
      expect(mutations()).toEqual([]);
    });

    test("skipped, and never installed, when the akm plugin is not installed", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27", installed: false });
      const run = await upgrade();
      expect(entry(run, "claude-code")).toMatchObject({ outcome: "skipped" });
      expect(mutations()).toEqual([]);
    });

    test("the engine-skew note after an upgrade names the plugin's new bundled akm-cli, not the one it replaced", async () => {
      const pluginsRoot = path.join(world.root, "claude-plugins");
      fs.mkdirSync(path.join(pluginsRoot, "cache"), { recursive: true });
      for (const [version, pin] of [
        ["0.9.26", "0.9.20"],
        ["0.9.27", "0.9.25"],
      ]) {
        const dir = path.join(world.root, `claude-plugin-${version}`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { "akm-cli": pin } }));
      }
      setState("claude-version", "0.9.26");
      setState("claude-next", "0.9.27");
      stub(
        "claude",
        `case "$*" in
"plugin marketplace list --json") printf '%s\\n' '[{"name":"akm-plugins"}]';;
"plugin list --json") read v < "$STUB_STATE/claude-version"; printf '[{"id":"akm@akm-plugins","version":"%s","folderVersion":"%s","readFromFolder":"${world.root}/claude-plugin-%s","scope":"user","enabled":true}]\\n' "$v" "$v" "$v";;
"plugin marketplace update akm-plugins") :;;
"plugin update akm@akm-plugins") read n < "$STUB_STATE/claude-next"; printf '%s' "$n" > "$STUB_STATE/claude-version";;
*) exit 2;;
esac`,
      );
      const run = await withEnv({ ...world.env, AKM_CLAUDE_PLUGINS_DIR: pluginsRoot }, () =>
        runUpgrade(UPGRADE, "0.9.28", fakeDeps("0.9.28", "0.9.28")),
      );
      expect(entry(run, "claude-code")).toMatchObject({ outcome: "updated", from: "0.9.26", to: "0.9.27" });
      expect(entry(run, "claude-code").message).toContain("bundles akm-cli 0.9.25, older than the running CLI 0.9.28");
      expect(entry(run, "claude-code").message).not.toContain("0.9.20");
    });

    test("a failing refresh is captured on the entry and fails the run without losing the CLI step", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27", failOn: "marketplace" });
      const deps = fakeDeps("0.9.28");
      const run = await withEnv(world.env, () => runUpgrade(UPGRADE, "0.9.20", deps));
      expect(entry(run, "claude-code")).toMatchObject({ outcome: "failed" });
      expect(entry(run, "claude-code").message).toContain("git fetch failed");
      expect(deps.upgradeCalls).toHaveLength(1);
      expect(run.mode === "upgrade" && run.failed).toBe(true);
    });
  });

  describe("Codex", () => {
    test("upgrades the marketplace, which refreshes the installed plugin", async () => {
      stubCodex({ from: "0.9.26", to: "0.9.27" });
      const run = await upgrade();
      expect(entry(run, "codex")).toMatchObject({ outcome: "updated", from: "0.9.26", to: "0.9.27" });
      expect(mutations()).toEqual(["codex plugin marketplace upgrade akm-plugins"]);
    });

    test("current when nothing moved", async () => {
      stubCodex({ from: "0.9.27", to: "0.9.27" });
      expect(entry(await upgrade(), "codex").outcome).toBe("current");
    });

    test("skipped, and nothing run, when the plugin is not installed from akm-plugins", async () => {
      stubCodex({ from: "0.9.26", to: "0.9.27", installed: false });
      const run = await upgrade();
      expect(entry(run, "codex").outcome).toBe("skipped");
      expect(mutations()).toEqual([]);
    });
  });

  describe("OpenCode", () => {
    test("moves the stale cache to the trash and prefetches the latest from a temp dir", async () => {
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: false });
      const run = await upgrade();
      expect(entry(run, "opencode")).toMatchObject({ outcome: "updated", from: "0.9.26", to: "0.9.27" });
      const log = commands();
      expect(log).toContain(`trash-put ${cacheDir()}`);
      expect(fs.existsSync(path.join(world.state, "trash", "akm-opencode@latest"))).toBe(true);
      const prefetchAt = log.indexOf("opencode debug config");
      expect(prefetchAt).toBeGreaterThan(log.indexOf(`trash-put ${cacheDir()}`));
      // `pwd` ran in a temp dir, not the test's cwd.
      expect(log[prefetchAt + 1]).toContain("akm-opencode-prefetch-");
      expect(fs.existsSync(log[prefetchAt + 1] as string)).toBe(false);
    });

    test("deferred while OpenCode is running: the cache is untouched", async () => {
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: true });
      const run = await upgrade();
      expect(entry(run, "opencode")).toMatchObject({ outcome: "deferred", from: "0.9.26", to: "0.9.27" });
      expect(entry(run, "opencode").message).toContain("running");
      expect(mutations()).toEqual([]);
      expect(fs.existsSync(cacheDir())).toBe(true);
      expect(run.mode === "upgrade" && run.failed).toBe(false);
    });

    test("deferred when the matched process cannot be inspected: no way to rule it out", async () => {
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: false });
      stub("pgrep", "echo 999999999");
      const run = await upgrade();
      expect(entry(run, "opencode").outcome).toBe("deferred");
      expect(mutations()).toEqual([]);
    });

    test("current when the cache already holds npm's latest: no process probe, no trash", async () => {
      writeCachedOpenCode("0.9.27");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: true });
      const run = await upgrade();
      expect(entry(run, "opencode").outcome).toBe("current");
      expect(commands().some((c) => c.startsWith("pgrep"))).toBe(false);
      expect(mutations()).toEqual([]);
    });

    test("skipped, and npm never asked, when OpenCode has no cached akm-opencode", async () => {
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: false });
      const run = await upgrade();
      expect(entry(run, "opencode").outcome).toBe("skipped");
      expect(commands().some((c) => c.startsWith("npm"))).toBe(false);
    });

    test("an unreachable npm fails the OpenCode entry only", async () => {
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: false, npmFails: true });
      stubClaude({ from: "0.9.27", to: "0.9.27" });
      const run = await upgrade();
      expect(entry(run, "opencode")).toMatchObject({ outcome: "failed" });
      expect(entry(run, "claude-code").outcome).toBe("current");
    });
  });

  describe("the CLI target does not depend on the plugin", () => {
    test("with the OpenCode plugin present the CLI target is the newest akm, whatever the plugin pins", async () => {
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: true });
      const deps = fakeDeps("0.9.28", "0.9.25");
      const run = await withEnv(world.env, () => runUpgrade(UPGRADE, "0.9.25", deps));
      expect(deps.upgradeCalls[0]).toMatchObject({ latestVersion: "0.9.28", updateAvailable: true });
      expect(formatUpgradePlain(run.result as unknown as Record<string, unknown>) ?? "").not.toContain("held");
    });

    test("npm failing to answer for the plugin fails its entry only; the CLI still upgrades", async () => {
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: true, npmFails: true });
      const deps = fakeDeps("0.9.28", "0.9.25");
      const run = await withEnv(world.env, () => runUpgrade(UPGRADE, "0.9.25", deps));
      expect(deps.upgradeCalls[0]).toMatchObject({ latestVersion: "0.9.28", updateAvailable: true });
      expect(entry(run, "opencode").outcome).toBe("failed");
      expect(run.mode === "upgrade" && run.failed).toBe(true);
    });

    test("a plain upgrade names no install version", async () => {
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: true });
      const deps = fakeDeps("0.9.28", "0.9.25");
      await withEnv(world.env, () => runUpgrade(UPGRADE, "0.9.25", deps));
      expect(deps.targets).toEqual([undefined]);
    });

    test("without the OpenCode plugin the CLI goes to the newest release", async () => {
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: false });
      const deps = fakeDeps("0.9.28", "0.9.25");
      await withEnv(world.env, () => runUpgrade(UPGRADE, "0.9.25", deps));
      expect(deps.upgradeCalls[0]?.latestVersion).toBe("0.9.28");
    });
  });

  describe("--next", () => {
    const NEXT = { check: false, force: false, skipPostUpgrade: true, next: true };
    const NEXT_CHECK = { check: true, force: false, skipPostUpgrade: true, next: true };

    function writeConfig(plugin: unknown[], file = "opencode.json"): void {
      const dir = path.join(world.root, "xdg-config", "opencode");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, file), `// comments are fine\n${JSON.stringify({ plugin })}`);
    }

    /** `npm view akm-opencode@<tag>` answers per tag; a tag set to null fails like an unpublished one. */
    function stubNpm(tags: { latest: [string, string?]; next: [string, string?] | null }): void {
      const answer = (t: [string, string?] | null) =>
        t === null
          ? 'echo "E404 no such tag" >&2; exit 1'
          : `printf '${JSON.stringify(t[1] ? { version: t[0], "dependencies.akm-cli": t[1] } : { version: t[0] })}\\n'`;
      stub(
        "npm",
        `case "$2" in
akm-opencode@next) ${answer(tags.next)};;
akm-opencode@latest) ${answer(tags.latest)};;
*) exit 2;;
esac`,
      );
    }

    /** `opencode debug config` re-creates the @next cache at `version`. */
    function stubOpenCodeNext(version: string, running = false): void {
      const pkgDir = path.join(cacheDir("next"), "node_modules", "akm-opencode");
      stub(
        "opencode",
        `case "$*" in
"--version") echo 1.0.0;;
"debug config") /bin/mkdir -p "${pkgDir}"; printf '{"version":"${version}"}' > "${pkgDir}/package.json";;
*) exit 2;;
esac`,
      );
      stub("pgrep", running ? `echo ${process.pid}` : "exit 1");
      stub("trash-put", `/bin/mkdir -p "$STUB_STATE/trash" && /bin/mv "$1" "$STUB_STATE/trash/"`);
    }

    test("asks for the next channel, names the exact version to the install step, and reports the channel", async () => {
      const deps = fakeDeps("0.9.27-rc.1", "0.9.26");
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.26", deps));
      expect(deps.channels).toEqual(["next"]);
      expect(deps.targets).toEqual(["0.9.27-rc.1"]);
      expect(run.result.channel).toBe("next");
    });

    test("the default run asks for latest and names no version", async () => {
      const deps = fakeDeps("0.9.28", "0.9.26");
      const run = await withEnv(world.env, () => runUpgrade(UPGRADE, "0.9.26", deps));
      expect(deps.channels).toEqual(["latest"]);
      expect(deps.targets).toEqual([undefined]);
      expect(run.result.channel).toBe("latest");
    });

    test("with the config naming akm-opencode@next: the cache refresh follows @next", async () => {
      writeConfig(["akm-opencode@next"]);
      writeCachedOpenCode("0.9.27-rc.1", "next");
      stubNpm({ latest: ["0.9.26", "0.9.26"], next: ["0.9.27-rc.2", "0.9.27-rc.2"] });
      stubOpenCodeNext("0.9.27-rc.2");
      const deps = fakeDeps("0.9.27-rc.3", "0.9.27-rc.1");
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.27-rc.1", deps));
      expect(deps.targets).toEqual(["0.9.27-rc.3"]);
      expect(entry(run, "opencode")).toMatchObject({ outcome: "updated", from: "0.9.27-rc.1", to: "0.9.27-rc.2" });
      expect(commands()).toContain(`trash-put ${cacheDir("next")}`);
      expect(fs.existsSync(cacheDir("latest"))).toBe(false);
    });

    test("a [spec, options] plugin entry in a .jsonc config counts", async () => {
      writeConfig([["akm-opencode@next", { x: 1 }]], "opencode.jsonc");
      writeCachedOpenCode("0.9.27-rc.2", "next");
      stubNpm({ latest: ["0.9.26", "0.9.26"], next: ["0.9.27-rc.2", "0.9.27-rc.2"] });
      stubOpenCodeNext("0.9.27-rc.2");
      const run = await withEnv(world.env, () =>
        runUpgrade(NEXT, "0.9.27-rc.2", fakeDeps("0.9.27-rc.2", "0.9.27-rc.2")),
      );
      expect(entry(run, "opencode")).toMatchObject({ outcome: "current", to: "0.9.27-rc.2" });
    });

    test("with both opencode.json and opencode.jsonc naming the plugin, the .jsonc spec is the effective one", async () => {
      writeConfig(["akm-opencode"]);
      writeConfig(["akm-opencode@next"], "opencode.jsonc");
      const found = await withEnv(world.env, async () => openCodeConfigSpec(OPENCODE_V1));
      expect(found).toMatchObject({
        spec: "akm-opencode@next",
        file: path.join(world.root, "xdg-config", "opencode", "opencode.jsonc"),
      });
    });

    test("a bare akm-opencode in the config: the entry is skipped with the line to add", async () => {
      writeConfig(["akm-opencode"]);
      writeCachedOpenCode("0.9.26");
      stubNpm({ latest: ["0.9.26", "0.9.26"], next: ["0.9.27-rc.2", "0.9.27-rc.2"] });
      stubOpenCodeNext("0.9.27-rc.2");
      const deps = fakeDeps("0.9.27-rc.2", "0.9.25");
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", deps));
      expect(entry(run, "opencode").outcome).toBe("skipped");
      expect(entry(run, "opencode").message).toContain('"plugin": ["akm-opencode@next"]');
      expect(deps.targets).toEqual(["0.9.27-rc.2"]);
      expect(mutations()).toEqual([]);
      expect(commands().some((c) => c.startsWith("npm view akm-opencode@next"))).toBe(false);
    });

    test("a plain run with the config naming akm-opencode@next refreshes @next, the cache OpenCode re-creates, and leaves @latest alone (#1115)", async () => {
      writeConfig(["akm-opencode@next"]);
      writeCachedOpenCode("0.9.26");
      writeCachedOpenCode("0.9.27-rc.2", "next");
      stubNpm({ latest: ["0.9.27", "0.9.27"], next: ["0.9.28-rc.1", "0.9.28-rc.1"] });
      stubOpenCodeNext("0.9.28-rc.1");
      const run = await withEnv(world.env, () =>
        runUpgrade(UPGRADE, "0.9.28-rc.1", fakeDeps("0.9.28-rc.1", "0.9.28-rc.1")),
      );
      expect(entry(run, "opencode")).toMatchObject({ outcome: "updated", from: "0.9.27-rc.2", to: "0.9.28-rc.1" });
      expect(commands()).toContain(`trash-put ${cacheDir("next")}`);
      expect(commands()).not.toContain(`trash-put ${cacheDir("latest")}`);
      expect(fs.existsSync(cacheDir("latest"))).toBe(true);
    });

    test("a config pinning an exact akm-opencode version is left alone on any run (#1117)", async () => {
      writeConfig(["akm-opencode@0.8.0"]);
      writeCachedOpenCode("0.9.26");
      writeCachedOpenCode("0.9.27-rc.2", "next");
      stubNpm({ latest: ["0.9.27", "0.9.27"], next: ["0.9.28-rc.1", "0.9.28-rc.1"] });
      stubOpenCodeNext("0.9.28-rc.1");
      for (const args of [UPGRADE, NEXT]) {
        const run = await withEnv(world.env, () => runUpgrade(args, "0.9.27", fakeDeps("0.9.28", "0.9.27")));
        expect(entry(run, "opencode").outcome).toBe("skipped");
        expect(entry(run, "opencode").message).toContain('OpenCode loads "akm-opencode@0.8.0"');
      }
      expect(mutations()).toEqual([]);
      expect(commands().some((c) => c.startsWith("npm view akm-opencode"))).toBe(false);
      expect(fs.existsSync(cacheDir("latest"))).toBe(true);
      expect(fs.existsSync(cacheDir("next"))).toBe(true);
    });

    test("no OpenCode config at all behaves like a bare one", async () => {
      writeCachedOpenCode("0.9.26");
      stubNpm({ latest: ["0.9.26", "0.9.26"], next: ["0.9.27-rc.2", "0.9.27-rc.2"] });
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", fakeDeps("0.9.27-rc.2", "0.9.25")));
      expect(entry(run, "opencode").outcome).toBe("skipped");
    });

    test("akm-opencode@next pinning an older akm-cli than @latest is still followed: --next asked for the prerelease channel", async () => {
      writeConfig(["akm-opencode@next"]);
      writeCachedOpenCode("0.9.26-rc.1", "next");
      stubNpm({ latest: ["0.9.26", "0.9.26"], next: ["0.9.26-rc.2", "0.9.26-rc.2"] });
      stubOpenCodeNext("0.9.26-rc.2");
      const deps = fakeDeps("0.9.27-rc.1", "0.9.25");
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", deps));
      expect(deps.upgradeCalls[0]).toMatchObject({ latestVersion: "0.9.27-rc.1", updateAvailable: true });
      expect(entry(run, "opencode")).toMatchObject({ outcome: "updated", to: "0.9.26-rc.2" });
      expect(commands().some((c) => c.startsWith("npm view akm-opencode@latest"))).toBe(false);
    });

    test("real version shapes: a prerelease plugin build is not behind the stable one, the pins decide (#1089)", async () => {
      writeConfig(["akm-opencode@next"]);
      writeCachedOpenCode("0.9.28-alpha.8.202610071200", "next");
      // By semver the dotted prerelease sorts below the concatenated-patch stable build.
      stubNpm({
        latest: ["0.9.27202610072331", "0.9.27"],
        next: ["0.9.28-alpha.8.202610081938", "0.9.28-alpha.8"],
      });
      stubOpenCodeNext("0.9.28-alpha.8.202610081938");
      const deps = fakeDeps("0.9.28-alpha.8", "0.9.27");
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.27", deps));
      expect(deps.upgradeCalls[0]).toMatchObject({ latestVersion: "0.9.28-alpha.8", updateAvailable: true });
      expect(entry(run, "opencode")).toMatchObject({
        outcome: "updated",
        from: "0.9.28-alpha.8.202610071200",
        to: "0.9.28-alpha.8.202610081938",
      });
    });

    test("real version shapes: @next whose pin is older than @latest's pin is still followed", async () => {
      writeConfig(["akm-opencode@next"]);
      writeCachedOpenCode("0.9.26-alpha.1.202610010000", "next");
      stubNpm({
        latest: ["0.9.27202610072331", "0.9.27"],
        next: ["0.9.27-alpha.1.202610081938", "0.9.26"],
      });
      stubOpenCodeNext("0.9.27-alpha.1.202610081938");
      const deps = fakeDeps("0.9.28-alpha.8", "0.9.25");
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", deps));
      expect(entry(run, "opencode")).toMatchObject({ outcome: "updated", to: "0.9.27-alpha.1.202610081938" });
    });

    test("an @next cache that already holds npm's @next build is current: plugin versions are compared for equality only", async () => {
      writeConfig(["akm-opencode@next"]);
      writeCachedOpenCode("0.9.28-alpha.8.202610081938", "next");
      stubNpm({
        latest: ["0.9.27202610072331", "0.9.27"],
        next: ["0.9.28-alpha.8.202610081938", "0.9.28-alpha.8"],
      });
      stubOpenCodeNext("0.9.28-alpha.8.202610081938");
      const run = await withEnv(world.env, () =>
        runUpgrade(NEXT, "0.9.28-alpha.8", fakeDeps("0.9.28-alpha.8", "0.9.27")),
      );
      expect(entry(run, "opencode").outcome).toBe("current");
    });

    test("the stable cache is compared by equality with npm @latest: a concatenated-patch build is stale or current", async () => {
      writeCachedOpenCode("0.9.27202610062331");
      stubOpenCode({ latest: "0.9.27202610072331", pin: "0.9.27", running: false });
      const run = await upgrade();
      expect(entry(run, "opencode")).toMatchObject({
        outcome: "updated",
        from: "0.9.27202610062331",
        to: "0.9.27202610072331",
      });
    });

    test("a missing akm-opencode@next fails its entry; the CLI is unaffected", async () => {
      writeConfig(["akm-opencode@next"]);
      writeCachedOpenCode("0.9.26", "next");
      stubNpm({ latest: ["0.9.26", "0.9.26"], next: null });
      const deps = fakeDeps("0.9.27-rc.1", "0.9.25");
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", deps));
      expect(deps.upgradeCalls[0]).toMatchObject({ latestVersion: "0.9.27-rc.1", updateAvailable: true });
      expect(entry(run, "opencode").outcome).toBe("failed");
    });

    test("without the OpenCode plugin the CLI goes to the --next target", async () => {
      const deps = fakeDeps("0.9.27-rc.1", "0.9.25");
      await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", deps));
      expect(deps.upgradeCalls[0]?.latestVersion).toBe("0.9.27-rc.1");
    });

    test("Claude Code and Codex are refreshed as usual and the note names the prerelease ref they follow", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27", ref: "next" });
      stubCodex({ from: "0.9.27", to: "0.9.27" });
      writeCodexConfig("next");
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", fakeDeps("0.9.27-rc.1", "0.9.25")));
      expect(entry(run, "claude-code")).toMatchObject({ outcome: "updated" });
      expect(entry(run, "claude-code").message).toContain("follows ref next, the prerelease channel");
      expect(entry(run, "codex")).toMatchObject({ outcome: "current" });
      expect(entry(run, "codex").message).toContain("follows ref next, the prerelease channel");
      expect(mutations()).toEqual([
        "claude plugin marketplace update akm-plugins",
        "claude plugin update akm@akm-plugins",
        "codex plugin marketplace upgrade akm-plugins",
      ]);
    });

    test("a marketplace on the default branch is reported as stable, with how to switch", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27" });
      stubCodex({ from: "0.9.27", to: "0.9.27" });
      writeCodexConfig();
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", fakeDeps("0.9.27-rc.1", "0.9.25")));
      expect(entry(run, "claude-code").message).toContain("follows the default branch (stable)");
      expect(entry(run, "claude-code").message).toContain("akm upgrade --channel next");
      expect(entry(run, "codex").message).toContain("follows the default branch (stable)");
      expect(entry(run, "codex").message).toContain("akm upgrade --channel next");
    });

    test("another ref is named as it is", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27", ref: "v1" });
      const run = await withEnv(world.env, () => runUpgrade(NEXT, "0.9.25", fakeDeps("0.9.27-rc.1", "0.9.25")));
      expect(entry(run, "claude-code").message).toContain("follows ref v1");
    });

    test("without --next those entries carry no note", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27" });
      const run = await upgrade();
      expect(entry(run, "claude-code").message).toBeUndefined();
    });

    test("--check --next reports and changes nothing", async () => {
      writeConfig(["akm-opencode@next"]);
      writeCachedOpenCode("0.9.27-rc.1", "next");
      stubClaude({ from: "0.9.26", to: "0.9.27" });
      stubNpm({ latest: ["0.9.26", "0.9.26"], next: ["0.9.27-rc.2", "0.9.27-rc.2"] });
      stubOpenCodeNext("0.9.27-rc.2");
      const deps = fakeDeps("0.9.27-rc.3", "0.9.27-rc.1");
      const run = await withEnv(world.env, () => runUpgrade(NEXT_CHECK, "0.9.27-rc.1", deps));
      expect(run.mode).toBe("check");
      expect(run.result.channel).toBe("next");
      expect(entry(run, "opencode")).toMatchObject({ outcome: "pending", to: "0.9.27-rc.2" });
      expect(deps.upgradeCalls).toHaveLength(0);
      expect(mutations()).toEqual([]);
      expect(fs.existsSync(cacheDir("next"))).toBe(true);
      expect(fs.readFileSync(path.join(world.state, "claude-version"), "utf8")).toBe("0.9.26");
    });

    test("--check --next says to run `akm upgrade --next`", () => {
      const text = formatUpgradePlain({
        currentVersion: "0.9.25",
        latestVersion: "0.9.27-rc.1",
        updateAvailable: true,
        channel: "next",
      });
      expect(text).toContain("run 'akm upgrade --channel next' to install");
    });

    test("--check on a prerelease install says to run plain `akm upgrade`, which stays on next", () => {
      const text = formatUpgradePlain({
        currentVersion: "0.10.261130-beta.6",
        latestVersion: "0.10.261130-beta.7",
        updateAvailable: true,
        channel: "next",
        currentChannel: "next",
      });
      expect(text).toContain("run 'akm upgrade' to install");
    });
  });

  describe("--check", () => {
    test("reports each harness (unknown where the marketplace cannot be read) and changes nothing", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27" });
      stubCodex({ from: "0.9.26", to: "0.9.27" });
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: false });
      const deps = fakeDeps("0.9.28", "0.9.25");
      const run = await withEnv(world.env, () => runUpgrade(CHECK, "0.9.25", deps));
      expect(run.mode).toBe("check");
      expect(run.result.plugins.map((p) => [p.harness, p.outcome])).toEqual([
        ["claude-code", "unknown"],
        ["codex", "unknown"],
        ["opencode", "pending"],
      ]);
      expect(entry(run, "claude-code").message).toContain("build could not be read");
      expect(deps.upgradeCalls).toHaveLength(0);
      expect(mutations()).toEqual([]);
      expect(fs.existsSync(cacheDir())).toBe(true);
      expect(fs.readFileSync(path.join(world.state, "claude-version"), "utf8")).toBe("0.9.26");
    });

    test("an OpenCode that is running shows as deferred, a current cache as current", async () => {
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.27", running: true });
      expect(entry(await upgrade(CHECK), "opencode").outcome).toBe("deferred");
      writeCachedOpenCode("0.9.27");
      expect(entry(await upgrade(CHECK), "opencode").outcome).toBe("current");
    });
  });

  describe("idempotence", () => {
    test("a second run is current everywhere, moves nothing, and prints no plugin line", async () => {
      stubClaude({ from: "0.9.26", to: "0.9.27" });
      stubCodex({ from: "0.9.26", to: "0.9.27" });
      writeCachedOpenCode("0.9.26");
      stubOpenCode({ latest: "0.9.27", pin: "0.9.28", running: false });
      const deps = fakeDeps("0.9.28", "0.9.28");
      const first = await withEnv(world.env, () => runUpgrade(UPGRADE, "0.9.28", deps));
      expect(first.result.plugins.map((p) => p.outcome)).toEqual(["updated", "updated", "updated"]);

      fs.writeFileSync(world.log, "");
      const second = await withEnv(world.env, () => runUpgrade(UPGRADE, "0.9.28", deps));
      expect(second.result.plugins.map((p) => p.outcome)).toEqual(["current", "current", "current"]);
      expect(mutations().some((m) => m.startsWith("trash-put") || m.startsWith("opencode"))).toBe(false);
      expect(second.mode === "upgrade" && second.failed).toBe(false);
      expect(formatUpgradePlain({ ...second.result, upgraded: false } as never)).toBeNull();
    });
  });
});

posixOnly("mixed channels: stable CLI, plugins on next, OpenCode on another channel", () => {
  async function mixed(args = UPGRADE) {
    stubClaude({ from: "0.9.27", to: "0.9.27", ref: "next" });
    stubCodex({ from: "0.9.26", to: "0.9.27" });
    writeCodexConfig("next");
    const dir = path.join(world.root, "xdg-config", "opencode");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ plugin: ["akm-opencode@next"] }));
    writeCodexEngine("0.9.27", "0.9.20");
    writeCachedOpenCode("0.9.27-rc.2", "next");
    const engine = path.join(cacheDir("next"), "node_modules", "akm-cli");
    fs.mkdirSync(engine, { recursive: true });
    fs.writeFileSync(path.join(engine, "package.json"), JSON.stringify({ name: "akm-cli", version: "0.9.20" }));
    // npm's next tag is the build already cached, so OpenCode is current within the channel its config names.
    stub(
      "npm",
      `case "$2" in akm-opencode@next) printf '{"version":"0.9.27-rc.2","dependencies.akm-cli":"0.9.20"}\\n';; *) exit 2;; esac`,
    );
    stub("opencode", `case "$*" in "--version") echo 1.0.0;; *) exit 2;; esac`);
    stub("pgrep", "exit 1");
    return withEnv(world.env, () => runUpgrade(args, "0.9.28", fakeDeps("0.9.28", "0.9.28")));
  }

  test("each plugin says updated or current within the channel it is configured for; the channel stays as configured", async () => {
    const run = await mixed();
    expect(run.result.plugins).toMatchObject([
      { harness: "claude-code", outcome: "current", channel: "next", channelMismatch: true },
      { harness: "codex", outcome: "updated", channel: "next", channelMismatch: true, from: "0.9.26", to: "0.9.27" },
      { harness: "opencode", outcome: "current", channel: "next", channelMismatch: true },
    ]);
    expect(entry(run, "opencode").message).not.toContain("--channel next");
    expect(entry(run, "opencode").message).toContain(
      "engine skew: OpenCode's bundled akm-cli (akm-opencode@next) is v0.9.20, older than the running CLI v0.9.28",
    );
    expect(entry(run, "claude-code").message).toBeUndefined();
    expect(entry(run, "codex").message).toContain("engine skew:");
    expect(entry(run, "codex").message).toContain("bundles akm-cli 0.9.20, older than the running CLI 0.9.28");
    expect(mutations().some((m) => m.startsWith("trash-put") || m.startsWith("opencode"))).toBe(false);
    expect(formatUpgradePlain(run.result as never)?.split("\n")).toEqual([
      "Claude Code plugin current within its configured channel [channel next; differs from CLI]",
      `Codex plugin updated v0.9.26 → v0.9.27 [channel next; differs from CLI] (${entry(run, "codex").message})`,
      `OpenCode plugin current within its configured channel [channel next; differs from CLI] (${entry(run, "opencode").message})`,
    ]);
  });
});

posixOnly("akm upgrade --check output, as the plugin table must leave it", () => {
  const hidePaths = (text: string) => text.replace(/open '[^']*'/g, "open '<path>'");
  const render = (run: Awaited<ReturnType<typeof upgrade>>) => ({
    json: JSON.parse(hidePaths(JSON.stringify(shapeForCommand("upgrade", run.result as never, "normal")))),
    text: hidePaths(formatUpgradePlain(run.result as never) ?? ""),
  });

  test("with all four plugins present", async () => {
    stubClaude({ from: "0.9.26", to: "0.9.27", ref: "next" });
    stubCodex({ from: "0.9.26", to: "0.9.27" });
    writeCodexConfig("next");
    const config = path.join(world.root, "xdg-config", "opencode");
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(
      path.join(config, "opencode.json"),
      JSON.stringify({ plugin: ["akm-opencode@next"], plugins: ["akm-opencode-v2@next"] }),
    );
    writeCachedOpenCode("0.9.26-rc.1", "next");
    const v2 = path.join(world.cache, "opencode", "npm", "akm-opencode-v2@next", "1700000000000", "node_modules");
    fs.mkdirSync(path.join(v2, "akm-opencode-v2"), { recursive: true });
    fs.writeFileSync(path.join(v2, "akm-opencode-v2", "package.json"), JSON.stringify({ version: "0.9.26-rc.1" }));
    stub(
      "npm",
      `case "$2" in akm-opencode@next|akm-opencode-v2@next) printf '{"version":"0.9.27-rc.2"}\\n';; *) exit 2;; esac`,
    );
    stub("opencode", `case "$*" in "--version") echo 1.0.0;; *) exit 2;; esac`);
    stub("pgrep", "exit 1");
    expect(render(await upgrade(CHECK))).toMatchSnapshot();
  });

  test("with no plugin present", async () => {
    expect(render(await upgrade(CHECK))).toMatchSnapshot();
  });
});

describe("upgrade output shape", () => {
  test("the plugin fields pass through beside the existing ones", () => {
    const result = {
      currentVersion: "0.9.25",
      latestVersion: "0.9.27",
      updateAvailable: true,
      installMethod: "npm",
      plugins: [{ harness: "codex", outcome: "unknown" }],
    };
    expect(shapeForCommand("upgrade", result, "normal")).toMatchObject(result);
  });
});

describe("formatUpgradePlain", () => {
  test("a current install with current or skipped plugins prints no plugin lines", () => {
    const text = formatUpgradePlain({
      currentVersion: "0.9.28",
      latestVersion: "0.9.28",
      updateAvailable: false,
      plugins: [
        { harness: "claude-code", outcome: "current" },
        { harness: "codex", outcome: "skipped", message: "codex is not on PATH" },
      ],
    });
    expect(text).toBe("akm v0.9.28 is already the latest version");
  });

  test("an explicit channel check preserves the switch command and names downgrade consent", () => {
    expect(
      formatUpgradePlain({
        currentVersion: "0.10.1",
        latestVersion: "0.10.2-beta",
        updateAvailable: true,
        targetChannel: "next",
      }),
    ).toContain("akm upgrade --channel next");
    expect(
      formatUpgradePlain({
        currentVersion: "0.10.3-beta",
        latestVersion: "0.10.2",
        updateAvailable: false,
        targetChannel: "latest",
      }),
    ).toContain("akm upgrade --channel latest --allow-downgrade");
  });

  test("updated, deferred and failed plugins each get a line", () => {
    const text = formatUpgradePlain({
      upgraded: false,
      message: "akm v0.9.28 is already the latest version",
      plugins: [
        { harness: "claude-code", outcome: "updated", from: "0.9.26", to: "0.9.27" },
        { harness: "opencode", outcome: "deferred", message: "OpenCode is running" },
        { harness: "codex", outcome: "failed", message: "boom" },
      ],
    });
    expect(text).toContain("Claude Code plugin updated v0.9.26 → v0.9.27");
    expect(text).toContain("OpenCode plugin deferred (OpenCode is running)");
    expect(text).toContain("Codex plugin failed (boom)");
  });
});

posixOnly("moveToTrash", () => {
  test("with no trash tool the directory moves into the FreeDesktop trash with a restore record", async () => {
    const target = path.join(world.root, "victim");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "file"), "x");
    await withEnv(world.env, () => moveToTrash(target, []));
    expect(fs.existsSync(target)).toBe(false);
    const trash = path.join(world.root, "xdg-data", "Trash");
    expect(fs.readFileSync(path.join(trash, "files", "victim", "file"), "utf8")).toBe("x");
    expect(fs.readFileSync(path.join(trash, "info", "victim.trashinfo"), "utf8")).toContain(`Path=${target}`);
  });

  test("a tool that exits 0 without moving the directory is not believed", async () => {
    const target = path.join(world.root, "victim2");
    fs.mkdirSync(target);
    stub("trash-put", "exit 0");
    await withEnv(world.env, () => moveToTrash(target, [["trash-put"]]));
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.existsSync(path.join(world.root, "xdg-data", "Trash", "files", "victim2"))).toBe(true);
  });
});

describe("usesHostCache", () => {
  let proc: string;
  beforeEach(() => {
    proc = path.join(makeSandboxDir("akm-fake-proc").dir, "proc");
    fs.mkdirSync(path.join(proc, "self", "ns"), { recursive: true });
    fs.symlinkSync("mnt:[111]", path.join(proc, "self", "ns", "mnt"));
  });
  function fakeProcess(pid: string, mnt?: string, cgroup?: string): void {
    fs.mkdirSync(path.join(proc, pid, "ns"), { recursive: true });
    if (mnt) fs.symlinkSync(mnt, path.join(proc, pid, "ns", "mnt"));
    if (cgroup) fs.writeFileSync(path.join(proc, pid, "cgroup"), cgroup);
  }

  test("a process in akm's own mount namespace counts, even in a container-looking cgroup", () => {
    fakeProcess("10", "mnt:[111]", "0::/system.slice/docker-abc.scope\n");
    expect(usesHostCache("10", proc)).toBe(true);
  });

  test("a process in another mount namespace is ignored", () => {
    fakeProcess("11", "mnt:[222]", "0::/user.slice/session-1.scope\n");
    expect(usesHostCache("11", proc)).toBe(false);
  });

  test("with the namespace unreadable, a container cgroup is ignored and a host cgroup counts", () => {
    fakeProcess("12", undefined, "0::/system.slice/docker-abc.scope\n");
    fakeProcess("13", undefined, "0::/user.slice/user-1000.slice/session-3.scope\n");
    fakeProcess("14", undefined, "0::/machine.slice/libpod-abc.scope\n");
    expect(usesHostCache("12", proc)).toBe(false);
    expect(usesHostCache("13", proc)).toBe(true);
    expect(usesHostCache("14", proc)).toBe(false);
  });

  test("with nothing readable, the process counts", () => {
    fakeProcess("15");
    expect(usesHostCache("15", proc)).toBe(true);
    expect(usesHostCache("16", proc)).toBe(true);
  });
});

posixOnly("plugin state akm could not read is unknown or failed, with the reason (B10-43)", () => {
  const CLI = "0.10.261130";

  function writeOpenCodeConfig(text: string): void {
    const dir = path.join(world.root, "xdg-config", "opencode");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.json"), text);
  }

  function advisories(name: string) {
    return withEnv(world.env, async () =>
      collectPluginStalenessAdvisories({
        cliVersion: CLI,
        probe: false,
        pluginsRoot: path.join(world.root, "no-claude-plugins"),
        opencodeCacheRoot: path.join(world.cache, "opencode"),
      }).filter((c) => c.name === name),
    );
  }

  test("a failing claude CLI with a registered marketplace: upgrade reports failed with its error, not skipped", async () => {
    const plugins = path.join(world.root, "claude-plugins");
    fs.mkdirSync(plugins, { recursive: true });
    fs.writeFileSync(path.join(plugins, "known_marketplaces.json"), '{"akm-plugins":{}}');
    stub("claude", 'echo "Error: failed to read settings (EACCES)" >&2; exit 1');
    for (const args of [CHECK, UPGRADE]) {
      const run = await withEnv({ ...world.env, AKM_CLAUDE_PLUGINS_DIR: plugins }, () =>
        runUpgrade(args, "0.9.28", fakeDeps("0.9.28", "0.9.28")),
      );
      expect(entry(run, "claude-code")).toMatchObject({ outcome: "failed", channel: "unknown" });
      expect(entry(run, "claude-code").message).toContain("EACCES");
    }
  });

  test("an unparseable opencode.json: doctor row is unknown with the parse error; upgrade --check fails the entry", async () => {
    writeCachedOpenCode("0.10.261130-beta", "next");
    writeOpenCodeConfig("{ not json");
    const rows = await advisories("opencode-plugin-version");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "unknown", reason: "blocked" });
    expect(rows[0]?.message).toContain("could not parse");
    const run = await upgrade(CHECK, fakeDeps("0.9.28", "0.9.28"));
    expect(entry(run, "opencode").outcome).toBe("failed");
    expect(entry(run, "opencode").message).toContain("could not parse");
    expect(entry(run, "opencode").message).not.toContain("no cached");
  });

  test("an opencode.json that becomes unreadable while the CLI upgrades fails the switch with the read error", async () => {
    const dir = path.join(world.root, "xdg-config", "opencode");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ plugin: ["akm-opencode@next"] }));
    writeCachedOpenCode("0.9.20", "next");
    stub("npm", `printf '{"version":"0.9.30"}\\n'`);
    stub("opencode", 'case "$*" in "--version") echo 1.0.0;; *) exit 2;; esac');
    stub("pgrep", "exit 1");
    stub("trash-put", `/bin/mkdir -p "$STUB_STATE/trash" && /bin/mv "$1" "$STUB_STATE/trash/"`);
    const deps = fakeDeps("0.9.28", "0.9.28");
    const performUpgrade = deps.performUpgrade;
    deps.performUpgrade = async (check, opts) => {
      // The CLI step can take minutes; the config is read again after it.
      fs.writeFileSync(path.join(dir, "opencode.json"), "{ not json");
      return performUpgrade(check, opts);
    };
    const run = await withEnv(world.env, () => runUpgrade({ ...UPGRADE, channel: "latest" }, "0.9.28", deps));
    expect(entry(run, "opencode").outcome).toBe("failed");
    expect(entry(run, "opencode").message).toContain("could not parse");
    expect(entry(run, "opencode").message).not.toContain("disappeared");
  });

  test("an unparseable codex config.toml: doctor row is unknown; upgrade --check fails the entry with no invented channel", async () => {
    stubCodex({ from: "0.10.261130-beta", to: "0.10.261130-beta" });
    const dir = path.join(world.root, "codex-home");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "config.toml"), "[marketplaces.akm-plugins\nref = ");
    const rows = await advisories("codex-plugin-version");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "unknown", reason: "blocked" });
    expect(rows[0]?.message).toContain("config.toml");
    const run = await upgrade(CHECK, fakeDeps("0.9.28", "0.9.28"));
    expect(entry(run, "codex")).toMatchObject({ outcome: "failed", channel: "unknown" });
    expect(entry(run, "codex").channelMismatch).toBeUndefined();
    expect(entry(run, "codex").message).toContain("config.toml");
  });
});

posixOnly("--check reports the plan the run would carry out (B10-44)", () => {
  test("--check --channel latest leaves an OpenCode @next cache newer than npm's @latest where it is", async () => {
    const dir = path.join(world.root, "xdg-config", "opencode");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ plugin: ["akm-opencode@next"] }));
    writeCachedOpenCode("0.10.261130-beta", "next");
    stub(
      "npm",
      `case "$2" in
akm-opencode@latest) printf '{"version":"0.10.261017"}\\n';;
*) exit 2;;
esac`,
    );
    const run = await withEnv(world.env, () =>
      runUpgrade({ ...CHECK, channel: "latest" }, "0.10.261130-beta", fakeDeps("0.10.261017", "0.10.261130-beta")),
    );
    const opencode = entry(run, "opencode");
    expect(opencode).toMatchObject({ outcome: "current", from: "0.10.261130-beta", to: "0.10.261130-beta" });
    expect(opencode.message).toContain("has nothing newer");
    expect(opencode.backups).toBeUndefined();
    expect(fs.readFileSync(path.join(dir, "opencode.json"), "utf8")).toContain("akm-opencode@next");
    // The real run reports the same for OpenCode, and edits nothing.
    const real = await withEnv(world.env, () =>
      runUpgrade({ ...UPGRADE, channel: "latest" }, "0.10.261130-beta", fakeDeps("0.10.261017", "0.10.261130-beta")),
    );
    expect(entry(real, "opencode")).toEqual(opencode);
    expect(fs.readFileSync(path.join(dir, "opencode.json"), "utf8")).toContain("akm-opencode@next");
  });
});
