// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Stand-ins for `claude`, `codex`, `opencode` and `opencode2` on a PATH that holds nothing else, so a test can run
 * akm's plugin step and read which of each agent's own commands it ran. Each stand-in answers the plugin commands as
 * the real program did when they were run in throwaway homes (Claude Code 2.1.283, Codex 0.159.3, OpenCode 1.18.25 and
 * 2.1.4, 2026-12-30): what each prints, what it refuses, and what it leaves on disk.
 *
 * The same file is the stand-in's own program: `makeAgentWorld` writes a launcher for each agent that runs `runStub`.
 */

import fs from "node:fs";
import path from "node:path";
import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser";
import { makeSandboxDir } from "./sandbox";

type Channel = "latest" | "next";

interface ClaudeInstall {
  version: string;
  scope?: string;
  projectPath?: string;
  enabled?: boolean;
}

export interface WorldState {
  /** The plugin build each channel publishes: what a stand-in installs when it updates. */
  releases: Record<Channel, string>;
  claude?: {
    /** The registered akm-plugins marketplace; none when Claude has other marketplaces only. */
    marketplace?: { source: "github" | "git" | "directory"; repo?: string; url?: string; ref?: string };
    installs: ClaudeInstall[];
    /** `plugin update` reports success and installs nothing. */
    stuck?: boolean;
    /** `plugin marketplace add` registers the marketplace without the ref it was asked for. */
    dropsRef?: boolean;
    /** `plugin update` reports success and leaves no installation. */
    loses?: boolean;
    /** `plugin list --json` prints something that is not a list: at once, or from the first `plugin update` or `plugin install` on. */
    garbled?: boolean | "after update" | "after install";
  };
  codex?: { installed?: string };
  opencode?: {
    version: string;
    /** `true`: the test runner counts as a running OpenCode. A number: the process with that id is what `pgrep` finds. `"unreadable"`: `pgrep` fails. */
    running?: boolean | number | "unreadable";
    notConfiguredAnswers?: number;
    /** OpenCode 1 loads its config and fetches no plugin, as it does with no network. */
    fetchesNothing?: boolean;
  };
  /** Commands that fail: any a command line starts with, or with a closing `$` any it equals. */
  fail?: string[];
  /** Commands that exit 0 and print something that is not JSON: any a command line starts with. */
  garble?: string[];
}

export interface AgentWorld {
  root: string;
  /** The environment the plugin step must run in: PATH holds the stand-ins only. */
  env: Record<string, string>;
  claudeDir: string;
  codexDir: string;
  /** OpenCode's global config folder and cache root. */
  opencodeConfigDir: string;
  opencodeCacheDir: string;
  state: () => WorldState;
  set: (change: (state: WorldState) => void) => void;
  /** Every command the stand-ins were run with, in order, since the last `clearLog`. */
  log: () => string[];
  /** The same commands, each with the folder it ran in. */
  logWithFolders: () => string[];
  clearLog: () => void;
  /** Registers the Claude marketplace and installations. */
  claude: (marketplace: NonNullable<WorldState["claude"]>["marketplace"], installs: ClaudeInstall[]) => void;
  /** Registers the Codex marketplace on a ref and, with `installed`, the plugin at that build. */
  codex: (ref: string | undefined, installed?: string) => void;
  /** Puts `opencode` (or `opencode2`) on PATH at a version. */
  opencode: (version: string, name?: "opencode" | "opencode2") => void;
  /** Writes one build of a plugin package into the OpenCode cache, as the matching major lays it out. */
  cached: (spec: string, version: string) => string;
  cleanup: () => void;
}

const MARKETPLACE = "akm-plugins";
const PLUGIN = `akm@${MARKETPLACE}`;

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function codexConfig(dir: string, marketplace?: { source: string; ref?: string }): void {
  const section = marketplace
    ? `\n[marketplaces.${MARKETPLACE}]\nsource_type = "git"\nsource = "${marketplace.source}"\n${marketplace.ref ? `ref = "${marketplace.ref}"\n` : ""}`
    : "";
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.toml"), `model = "kept"\n${section}`);
}

function codexMarketplace(dir: string): { source: string; ref?: string } | undefined {
  const text = fs.readFileSync(path.join(dir, "config.toml"), "utf8");
  const source = /\[marketplaces\.akm-plugins\][^[]*?source = "([^"]+)"/.exec(text)?.[1];
  const ref = /\[marketplaces\.akm-plugins\][^[]*?ref = "([^"]+)"/.exec(text)?.[1];
  return source ? { source, ref } : undefined;
}

const channelOfRef = (ref: string | undefined): Channel | undefined =>
  !ref || ref === "main" ? "latest" : ref === "next" ? "next" : undefined;

export function makeAgentWorld(releases: Record<Channel, string>): AgentWorld {
  const { dir: root, cleanup } = makeSandboxDir("akm-agents");
  const bin = path.join(root, "bin");
  const stateFile = path.join(root, "world.json");
  const logFile = path.join(root, "commands.log");
  const claudeDir = path.join(root, "claude");
  const codexDir = path.join(root, "codex");
  const opencodeConfigDir = path.join(root, "xdg-config", "opencode");
  const opencodeCacheDir = path.join(root, "xdg-cache", "opencode");
  for (const dir of [bin, claudeDir, codexDir, opencodeConfigDir, opencodeCacheDir])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(logFile, "");
  const state = () => readJson<WorldState>(stateFile);
  const save = (next: WorldState) => fs.writeFileSync(stateFile, JSON.stringify(next));
  save({ releases });
  const set: AgentWorld["set"] = (change) => {
    const next = state();
    change(next);
    save(next);
  };
  const lines = () => fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean);
  const launcher = (name: string) => {
    const file = path.join(bin, name);
    const source = `#!${process.execPath}\nimport { runStub } from ${JSON.stringify(import.meta.path)};\nrunStub(${JSON.stringify(name)});\n`;
    fs.writeFileSync(file, source);
    fs.chmodSync(file, 0o755);
  };
  // `pgrep` is how akm asks whether OpenCode is running.
  launcher("pgrep");
  return {
    root,
    claudeDir,
    codexDir,
    opencodeConfigDir,
    opencodeCacheDir,
    env: {
      PATH: bin,
      HOME: path.join(root, "home"),
      CLAUDE_CONFIG_DIR: claudeDir,
      CODEX_HOME: codexDir,
      XDG_CONFIG_HOME: path.join(root, "xdg-config"),
      XDG_CACHE_HOME: path.join(root, "xdg-cache"),
      XDG_DATA_HOME: path.join(root, "xdg-data"),
      OPENCODE_CONFIG: "",
      STUB_WORLD: stateFile,
      STUB_LOG: logFile,
    },
    state,
    set,
    log: () => lines().map((line) => line.replace(/ \[in .*\]$/, "")),
    logWithFolders: lines,
    clearLog: () => fs.writeFileSync(logFile, ""),
    claude: (marketplace, installs) => {
      launcher("claude");
      fs.mkdirSync(path.join(claudeDir, "plugins"), { recursive: true });
      fs.writeFileSync(path.join(claudeDir, "plugins", "known_marketplaces.json"), "{}");
      set((s) => {
        s.claude = { marketplace, installs };
      });
    },
    codex: (ref, installed) => {
      launcher("codex");
      codexConfig(codexDir, { source: `itlackey/${MARKETPLACE}`, ref });
      set((s) => {
        s.codex = { installed };
      });
    },
    opencode: (version, name = "opencode") => {
      launcher(name);
      set((s) => {
        s.opencode = { ...s.opencode, version };
      });
    },
    cached: (spec, version) => {
      const pkg = spec.replace(/(?<=.)@.*$/, "");
      const folder = pkg.endsWith("-v2")
        ? path.join(opencodeCacheDir, "npm", spec, String(Date.now()))
        : path.join(opencodeCacheDir, "packages", spec);
      const dir = path.join(folder, "node_modules", pkg);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: pkg, version }));
      return folder;
    },
    cleanup,
  };
}

// ── The stand-ins' own program ──────────────────────────────────────────────

function refuse(message: string, code = 1): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function claude(args: string, world: WorldState, save: () => void): void {
  const settingsFile = path.join(process.env.CLAUDE_CONFIG_DIR as string, "settings.json");
  const held = world.claude;
  if (!held) refuse("claude is not set up", 2);
  if (args === "plugin marketplace list --json") {
    const { marketplace } = held;
    console.log(JSON.stringify(marketplace ? [{ name: MARKETPLACE, ...marketplace }] : []));
  } else if (args === "plugin list --json") {
    if (held.garbled === true) console.log("Welcome to Claude Code");
    else console.log(JSON.stringify(held.installs.map((row) => ({ id: PLUGIN, enabled: true, ...row }))));
  } else if (args === `plugin marketplace update ${MARKETPLACE}`) {
    // Fetches the marketplace; the installed plugin moves only with `plugin update`.
  } else if (args.startsWith(`plugin update ${PLUGIN}`)) {
    const scope = / --scope (\S+)/.exec(args)?.[1];
    const channel = channelOfRef(held.marketplace?.ref);
    for (const row of held.stuck ? [] : held.installs)
      if ((!scope || row.scope === scope) && (!row.projectPath || row.projectPath === process.cwd()) && channel)
        row.version = world.releases[channel];
    if (held.loses) held.installs = [];
    if (held.garbled === "after update") held.garbled = true;
    save();
  } else if (args === `plugin marketplace remove ${MARKETPLACE}`) {
    // Claude uninstalls the marketplace's plugins with it, and takes its declaration out of the user's settings.
    held.marketplace = undefined;
    held.installs = [];
    save();
    if (fs.existsSync(settingsFile)) {
      const text = fs.readFileSync(settingsFile, "utf8");
      fs.writeFileSync(
        settingsFile,
        applyEdits(text, modify(text, ["extraKnownMarketplaces", MARKETPLACE], undefined, {})),
      );
    }
  } else if (args.startsWith("plugin marketplace add ")) {
    const source = args.slice("plugin marketplace add ".length);
    const at = /[@#][^@#/]+$/.exec(source);
    const where = at ? source.slice(0, at.index) : source;
    const ref = held.dropsRef ? undefined : at?.[0].slice(1);
    const declared = fs.existsSync(settingsFile)
      ? (parseJsonc(fs.readFileSync(settingsFile, "utf8")) as { extraKnownMarketplaces?: Record<string, unknown> })
          .extraKnownMarketplaces?.[MARKETPLACE]
      : undefined;
    // Claude refuses a source that differs from the one its settings declare for the name.
    if (declared !== undefined)
      refuse(`Marketplace '${MARKETPLACE}': its network source differs from the one declared for it in settings`);
    held.marketplace = where.includes("://")
      ? { source: "git", url: where, ...(ref ? { ref } : {}) }
      : { source: "github", repo: where, ...(ref ? { ref } : {}) };
    save();
    // Claude declares the marketplace it added in the user's settings, and keeps the rest of the file.
    const text = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, "utf8") : "{}";
    const declaration = { source: held.marketplace };
    fs.writeFileSync(
      settingsFile,
      applyEdits(text, modify(text, ["extraKnownMarketplaces", MARKETPLACE], declaration, {})),
    );
    console.log(`Successfully added marketplace: ${MARKETPLACE} (declared in user settings)`);
  } else if (args.startsWith(`plugin install ${PLUGIN}`) || args.startsWith(`plugin disable ${PLUGIN}`)) {
    const scope = / --scope (\S+)/.exec(args)?.[1] ?? "user";
    const projectPath = scope === "user" ? undefined : process.cwd();
    if (args.startsWith("plugin install")) {
      if (!held.marketplace) refuse(`Plugin "akm" not found in marketplace "${MARKETPLACE}"`);
      const { ref } = held.marketplace;
      const channel = channelOfRef(ref);
      // A ref that is one build installs that build.
      const version = channel ? world.releases[channel] : (ref as string).replace(/^v/, "");
      held.installs.push({ version, scope, ...(projectPath ? { projectPath } : {}) });
    } else {
      const row = held.installs.find((item) => item.scope === scope && item.projectPath === projectPath);
      if (!row) refuse(`Plugin "${PLUGIN}" is not installed in ${scope} scope`);
      row.enabled = false;
    }
    if (held.garbled === "after install") held.garbled = true;
    save();
  } else refuse(`unexpected: claude ${args}`, 2);
}

function codex(args: string, world: WorldState, save: () => void): void {
  const home = process.env.CODEX_HOME as string;
  const marketplace = codexMarketplace(home);
  if (args === `plugin list --marketplace ${MARKETPLACE} --json`) {
    const installed = world.codex?.installed;
    console.log(
      JSON.stringify({ installed: installed ? [{ pluginId: PLUGIN, version: installed, enabled: true }] : [] }),
    );
  } else if (args === `plugin marketplace upgrade ${MARKETPLACE}`) {
    const channel = channelOfRef(marketplace?.ref);
    if (world.codex?.installed && channel) world.codex.installed = world.releases[channel];
    save();
  } else if (args === `plugin marketplace remove ${MARKETPLACE}`) {
    // The marketplace goes; the installed plugin, its enabled state and its trusted hooks stay.
    codexConfig(home);
  } else if (args.startsWith("plugin marketplace add ")) {
    const [source = "", , ref] = args.slice("plugin marketplace add ".length).split(" ");
    if (marketplace && marketplace.ref !== ref)
      refuse(`marketplace '${MARKETPLACE}' is already added from a different source; remove it before adding`);
    codexConfig(home, { source, ref });
  } else refuse(`unexpected: codex ${args}`, 2);
}

/** The plugin specs OpenCode's global config names under `key`. */
function configured(key: string): string[] {
  const dir = path.join(process.env.XDG_CONFIG_HOME as string, "opencode");
  const files = [process.env.OPENCODE_CONFIG, path.join(dir, "opencode.jsonc"), path.join(dir, "opencode.json")];
  for (const file of files) {
    if (!file || !fs.existsSync(file)) continue;
    const entries = (parseJsonc(fs.readFileSync(file, "utf8")) as Record<string, unknown>)[key];
    if (Array.isArray(entries))
      return entries.map((entry) => (Array.isArray(entry) ? entry[0] : (entry?.package ?? entry)) as string);
  }
  return [];
}

function install(folder: string, pkg: string, version: string): void {
  const dir = path.join(folder, "node_modules", pkg);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: pkg, version }));
}

function opencode(args: string, world: WorldState, save: () => void): void {
  const held = world.opencode;
  if (!held) refuse("opencode is not set up", 2);
  const cache = path.join(process.env.XDG_CACHE_HOME as string, "opencode");
  const build = (spec: string) => world.releases[spec.endsWith("@next") ? "next" : "latest"];
  if (args === "--version") console.log(held.version);
  else if (held.version.startsWith("1.") && args === "debug config") {
    // OpenCode 1 fetches a spec it has no cache folder for, and never refreshes one it has.
    for (const spec of held.fetchesNothing ? [] : configured("plugin").filter((i) => i.startsWith("akm-opencode"))) {
      const folder = path.join(cache, "packages", spec.includes("@") ? spec : `${spec}@latest`);
      if (!fs.existsSync(folder)) install(folder, "akm-opencode", build(spec));
    }
  } else if (held.version.startsWith("2.") && args.startsWith("plugin update ")) {
    const spec = args.slice("plugin update ".length);
    // The background service answers this until it has loaded the config as it is now.
    if (held.notConfiguredAnswers) {
      held.notConfiguredAnswers--;
      save();
      refuse(`Error: Plugin is not configured: ${spec}\n    at <anonymous> (/$bunfs/root/chunk.js:2:1642)`);
    }
    if (!configured("plugins").includes(spec)) refuse(`Error: Plugin is not configured: ${spec}`);
    const folder = path.join(cache, "npm", spec.includes("@") ? spec : `${spec}@latest`);
    const last = fs.existsSync(folder) ? fs.readdirSync(folder).sort().pop() : undefined;
    const newest = last
      ? readJson<{ version: string }>(path.join(folder, last, "node_modules", "akm-opencode-v2", "package.json"))
          .version
      : undefined;
    if (newest === build(spec)) console.log("No plugin updates available");
    // A new build goes into a new folder beside the old ones.
    else install(path.join(folder, String(Date.now() + 1)), "akm-opencode-v2", build(spec));
  } else refuse(`unexpected: opencode ${args}`, 2);
}

/** What a stand-in does when akm runs it. */
export function runStub(name: string): void {
  const stateFile = process.env.STUB_WORLD as string;
  const world = readJson<WorldState>(stateFile);
  const args = process.argv.slice(2).join(" ");
  if (name === "pgrep") {
    // The test runner's own process: it shares this host's cache, so it counts as a running OpenCode.
    const running = world.opencode?.running;
    if (!running) process.exit(1);
    if (running === "unreadable") {
      console.error("pgrep: cannot read the process table");
      process.exit(3);
    }
    console.log(running === true ? process.ppid : running);
    return;
  }
  fs.appendFileSync(process.env.STUB_LOG as string, `${name} ${args} [in ${process.cwd()}]\n`);
  const line = `${name} ${args}`;
  if (world.fail?.some((command) => (command.endsWith("$") ? line === command.slice(0, -1) : line.startsWith(command))))
    refuse(`${name} could not do that`);
  if (world.garble?.some((command) => line.startsWith(command))) {
    console.log(`Welcome to ${name}`);
    return;
  }
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(world));
  if (name === "claude") claude(args, world, save);
  else if (name === "codex") codex(args, world, save);
  else opencode(args, world, save);
}
