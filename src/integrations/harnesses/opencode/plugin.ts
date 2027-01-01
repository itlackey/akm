// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * OpenCode's akm plugins, one for each major. OpenCode's plugin is the package spec its global config names,
 * cached in a folder named after that spec: the spec says which channel it follows and the cache says which build is
 * installed.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { existingFileMode, IS_WINDOWS, parseJsonc, toErrorMessage, writeFileAtomic } from "../../../core/common";
import { moveToTrash } from "../../../core/trash";
import { warnOnce } from "../../../core/warn";
import { sleepSync } from "../../../runtime";
import type { UpgradeChannel } from "../../../sources/types";
import {
  type HarnessPlugin,
  type PluginHostAccess,
  type PluginInstallPlan,
  type PluginRead,
  type PluginState,
  READ_TIMEOUT_MS,
  runCommand,
} from "../plugin";
import { OPENCODE_V1, OPENCODE_V2, type OpenCodeFlavor, readPackageVersion } from "./plugin-layout";
import { opencodeCacheDir, opencodeConfigDir } from "./roots";
import { detectOpencodeMajor, isOpencode2, OPENCODE_BIN, resolveOpencodeBin } from "./version";

const namesPackage = (spec: string, pkg: string) => spec === pkg || spec.startsWith(`${pkg}@`);

interface OpenCodeConfigSpec {
  spec: string;
  key: string;
  file: string;
  jsonPath: (string | number)[];
}

/**
 * The user's global OpenCode config files that exist, parsed, highest precedence first: `$OPENCODE_CONFIG` (OpenCode
 * loads it after the global config, so it wins), then `opencode.jsonc` and `opencode.json` in the config directory
 * (OpenCode loads `.jsonc` after `.json`). A file that exists and cannot be read or parsed yields its error. Project
 * configs are not read: akm does not know which project OpenCode runs in.
 */
function* globalOpenCodeConfigs(
  env: NodeJS.ProcessEnv,
  withExplicit: boolean,
): Generator<{ file: string; config: Record<string, unknown> } | { error: string }> {
  const configDir = opencodeConfigDir(env);
  const files = [
    withExplicit ? env.OPENCODE_CONFIG?.trim() : undefined,
    path.join(configDir, "opencode.jsonc"),
    path.join(configDir, "opencode.json"),
  ];
  for (const file of files) {
    if (!file) continue;
    let text: string;
    try {
      // asset-io: install
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      yield { error: `could not read ${file}: ${toErrorMessage(error)}` };
      return;
    }
    try {
      const parsed = parseJsonc(text);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
      yield { file, config: parsed as Record<string, unknown> };
    } catch (error) {
      yield { error: `could not parse ${file}: ${toErrorMessage(error)}` };
      return;
    }
  }
}

/**
 * The `small_model` the user's global OpenCode config names (`provider/model`, OpenCode's own format: "Small model to
 * use for tasks like title generation"), or `undefined` when none does. A config OpenCode could not read either is
 * reported and counts as none.
 */
export function openCodeSmallModel(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const read of globalOpenCodeConfigs(env, true)) {
    if ("error" in read) {
      warnOnce(`opencode-small-model:${read.error}`, `[akm] OpenCode's small_model is not used: ${read.error}.`);
      return undefined;
    }
    const model = read.config.small_model;
    if (typeof model === "string" && model.trim()) return model.trim();
  }
  return undefined;
}

/**
 * Reads the user's global OpenCode config for the plugin spec it names for this flavor's package (bare, `@latest`,
 * `@next`, an exact version, ...), with the config key it sits under. A config file that exists and cannot be read or
 * parsed is `error`, not an absent spec. A plugin key that holds something other than a list is skipped, and its key is
 * reported as `notList` when it was met before the answer was found. OpenCode caches each spec in its own folder, so the
 * spec says which cache it loads. Project configs are not looked at (akm does not know which project OpenCode runs in).
 */
function scanOpenCodeConfig(
  flavor: OpenCodeFlavor,
  env: NodeJS.ProcessEnv,
): { found?: OpenCodeConfigSpec; error?: string; notList?: string } {
  const explicit = flavor.globalConfigOnly ? undefined : env.OPENCODE_CONFIG?.trim();
  let notList: string | undefined;
  for (const read of globalOpenCodeConfigs(env, !flavor.globalConfigOnly)) {
    if ("error" in read) return { error: read.error };
    const { file, config } = read;
    let setsList = false;
    for (const key of flavor.configKeys) {
      const entries = config[key];
      if (!Array.isArray(entries)) {
        if (entries !== undefined) notList ??= key;
        continue;
      }
      setsList = true;
      for (const [index, entry] of entries.entries()) {
        // A plugin entry is a spec string, a `[spec, options]` pair or `{ package: spec, options }`.
        const at = Array.isArray(entry) ? 0 : entry !== null && typeof entry === "object" ? "package" : undefined;
        const spec = at === undefined ? entry : entry[at];
        const within = at === undefined ? [] : [at];
        if (typeof spec === "string" && namesPackage(spec, flavor.pkg))
          return { found: { spec, key, file, jsonPath: [key, index, ...within] }, notList };
      }
    }
    // OpenCode 1: a global file's plugin list replaces the earlier one, so a list that omits the package means it
    // is not loaded. OpenCode 2's handling of `plugin`/`plugins` across files is not measured, so it keeps looking.
    if (setsList && file !== explicit && flavor.major === 1) return { notList };
  }
  return { notList };
}

const CONTAINER_CGROUP = /docker|containerd|podman|libpod|lxc/;

/**
 * Whether the process could use this host's OpenCode cache. A process in another mount namespace (a container's
 * `opencode serve`) has its own cache; when that cannot be read, a container cgroup says the same. Anything
 * unreadable counts as a host process, so the answer errs towards deferring.
 */
export function usesHostCache(pid: string, procRoot = "/proc"): boolean {
  try {
    return fs.readlinkSync(`${procRoot}/${pid}/ns/mnt`) === fs.readlinkSync(`${procRoot}/self/ns/mnt`);
  } catch {
    // not readable (another user's process, or no such namespace file): look at the cgroup instead
  }
  try {
    // asset-io: host process table
    return !CONTAINER_CGROUP.test(fs.readFileSync(`${procRoot}/${pid}/cgroup`, "utf8"));
  } catch {
    return true;
  }
}

/**
 * Whether the process is OpenCode 2 or later, which keeps its plugins in another folder: the program it runs says so
 * itself. Only this user's processes are asked, by the full path the process gives, and anything else counts as
 * OpenCode 1.
 */
function runsOpencode2(pid: string): boolean {
  try {
    // asset-io: host process table
    if (fs.statSync(`/proc/${pid}`).uid !== process.getuid?.()) return false;
    const exe = fs.readlinkSync(`/proc/${pid}/exe`);
    // asset-io: host process table
    const argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    // A Node-wrapped OpenCode is a script of that name, run by its full path as the interpreter's first argument.
    const script = argv[1] ?? "";
    const program =
      path.basename(exe) === "opencode"
        ? exe
        : path.isAbsolute(script) && path.basename(script) === "opencode"
          ? script
          : undefined;
    return program !== undefined && isOpencode2(program);
  } catch {
    return false;
  }
}

/** Whether an OpenCode 1 is running (its plugin cache would be replaced under it). `undefined` when that cannot be told. */
function openCode1Running(): boolean | undefined {
  if (IS_WINDOWS) {
    const tasks = runCommand("tasklist", ["/FI", "IMAGENAME eq opencode.exe", "/NH"], READ_TIMEOUT_MS);
    return tasks.ok ? /opencode\.exe/i.test(tasks.stdout) : undefined;
  }
  const linux = process.platform === "linux";
  // Linux can tell which cache a process uses and which OpenCode it is; elsewhere any OpenCode counts.
  const uses = (pid: string) => !linux || (usesHostCache(pid) && !runsOpencode2(pid));
  // `-f` because a Node-wrapped opencode shows up as `node …/opencode`; the
  // pattern needs `opencode` to be a whole path segment so `akm-opencode`
  // in some other command's arguments does not match.
  const pgrep = runCommand("pgrep", ["-f", "(^|/)opencode( |$)"], READ_TIMEOUT_MS);
  if (pgrep.ok) return pgrep.stdout.split(/\s+/).some((pid) => /^\d+$/.test(pid) && uses(pid));
  if (pgrep.status === 1) return false; // nothing matched
  // A `pgrep` that failed did not say; with none, Linux has the process table itself.
  if (!pgrep.missing || !linux) return undefined;
  try {
    // asset-io: host process table
    return fs.readdirSync("/proc").some((pid) => {
      if (!/^\d+$/.test(pid) || Number(pid) === process.pid) return false;
      try {
        // asset-io: host process table
        const argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
        return argv.slice(0, 2).some((arg) => path.basename(arg) === "opencode") && uses(pid);
      } catch {
        return false;
      }
    });
  } catch {
    return undefined;
  }
}

const PREFETCH_TIMEOUT_MS = 180_000;

/**
 * Why OpenCode 1's plugin cannot change now: its cache would be replaced under a running OpenCode 1. When akm cannot
 * tell whether one is running, quitting OpenCode would not change that, so it is a failure and not a wait.
 */
function busy(): string | undefined {
  const running = openCode1Running();
  if (running === undefined)
    throw new Error("akm could not tell whether OpenCode is running, so it left the plugin's cache as it is");
  return running ? "OpenCode is running" : undefined;
}

/** Sets one key of OpenCode's config file, keeping its comments and every other setting. */
async function writeJsonKey(file: string, keys: (string | number)[], value: unknown): Promise<void> {
  // Loaded here: every akm command loads this file, and only a channel switch needs the editor.
  const { applyEdits, modify } = await import("jsonc-parser");
  // asset-io: install harness plugin settings
  const text = fs.readFileSync(file, "utf8");
  const edits = modify(text, keys, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
  // asset-io: install harness plugin settings
  writeFileAtomic(file, applyEdits(text, edits), existingFileMode(file));
}

function read(flavor: OpenCodeFlavor): PluginRead {
  const { found: configured, error } = scanOpenCodeConfig(flavor, process.env);
  // akm keeps current the plugin OpenCode's global config names: that is the one OpenCode fetches when akm asks it to.
  if (error === undefined && !configured) return undefined;
  // OpenCode 2 may sit beside an OpenCode 1 `opencode` as `opencode2`; OpenCode 1 is only ever `opencode`.
  const bin = flavor.major === 2 ? resolveOpencodeBin() : OPENCODE_BIN;
  const { runnable, reportedMajor } = detectOpencodeMajor(bin);
  // The other major's plugin is not this one. An OpenCode that prints no version counts as OpenCode 1.
  if (runnable && (reportedMajor === undefined ? flavor.major === 2 : reportedMajor !== flavor.major)) return undefined;
  // A config that cannot be read is the failure of the OpenCode that is installed, not of the other major too. With no
  // OpenCode to run, nothing says the plugin is there, and nothing could update it.
  if (!configured) return runnable ? { error: error as string } : undefined;
  const { pkg } = flavor;
  const { spec } = configured;
  // OpenCode resolves a bare name to `@latest`.
  const folder = path.join(opencodeCacheDir(), flavor.cacheFolder(spec === pkg ? `${pkg}@latest` : spec));
  // asset-io: install
  const cached = fs.existsSync(folder);
  const modules = cached ? flavor.nodeModulesDir(folder) : undefined;
  const skip = !runnable
    ? `\`${bin}\` is not on PATH or does not start, and only OpenCode can update its plugin`
    : flavor.globalConfigOnly && configured.key !== flavor.configKeys[0]
      ? `OpenCode loads "${spec}" from the "${configured.key}" key of its config; move it to "${flavor.configKeys[0]}"`
      : undefined;
  const installed = {
    version: modules && readPackageVersion(path.join(modules, pkg, "package.json")),
    channel: spec === pkg || spec === `${pkg}@latest` ? "latest" : spec === `${pkg}@next` ? "next" : "pinned",
  } as const;
  if (skip) return { skip, ...installed };
  return {
    ...installed,
    ...(flavor.replacesCache ? { busy } : {}),
    // The one spec string in OpenCode's config; its comments, options and every other setting stay.
    follow: async (channel) => {
      await writeJsonKey(configured.file, configured.jsonPath, channel === "next" ? `${pkg}@next` : pkg);
      return undefined;
    },
    update: () => update(flavor, bin, spec, folder),
  };
}

/** OpenCode 1 never refreshes a cached spec, so its cache is moved to the trash for OpenCode to fetch again; OpenCode 2 has `plugin update`. */
function update(flavor: OpenCodeFlavor, bin: string, spec: string, folder: string): string | undefined {
  // asset-io: install
  const replaced = flavor.replacesCache && fs.existsSync(folder);
  if (replaced) {
    try {
      moveToTrash(folder);
    } catch (error) {
      return `could not move ${folder} to the trash: ${toErrorMessage(error)}. Delete that folder; OpenCode fetches the newest build when it next starts`;
    }
  }
  // From a temp dir, so no project's opencode.json is read.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "akm-opencode-prefetch-"));
  try {
    let refresh = runCommand(bin, flavor.refresh(spec), PREFETCH_TIMEOUT_MS, { cwd: workDir });
    // OpenCode 2's background service answers "Plugin is not configured" until it has loaded the config as it is
    // now, which takes it a few seconds after a start or an edit, and it has no command that waits. Ask again.
    for (
      let asked = 1;
      !refresh.ok && flavor.major === 2 && asked < 6 && /not configured/.test(refresh.error);
      asked++
    ) {
      sleepSync(3000);
      refresh = runCommand(bin, flavor.refresh(spec), PREFETCH_TIMEOUT_MS, { cwd: workDir });
    }
    const kept = replaced ? " (the old cache is in the trash)" : "";
    if (!refresh.ok) return `${refresh.error}${kept}`;
    // asset-io: install
    return fs.existsSync(folder)
      ? undefined
      : `OpenCode did not fetch the plugin; it fetches it the next time it starts${kept}`;
  } finally {
    // asset-io: install
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function openCodePlugin(flavor: OpenCodeFlavor): HarnessPlugin {
  return {
    id: flavor.harness,
    label: flavor.major === 2 ? "OpenCode 2" : "OpenCode",
    pkg: flavor.pkg,
    npm: true,
    major: flavor.major,
    read: async () => read(flavor),
    /** The plugin the config names, `missing` when none does; rejects when the config cannot be read or has a plugin key that is not a list. */
    state: async ({ env }: PluginHostAccess): Promise<PluginState> => {
      const { found, error, notList } = scanOpenCodeConfig(flavor, env);
      if (error !== undefined) throw new Error(error);
      if (notList !== undefined) throw new Error(`OpenCode's "${notList}" setting is not a list.`);
      return found ? { state: "configured", spec: found.spec, file: found.file } : { state: "missing" };
    },
    installPlan: async (_access: PluginHostAccess, channel: UpgradeChannel): Promise<PluginInstallPlan> => ({
      steps: [flavor.install(`${flavor.pkg}@${channel}`)],
      keepsMarketplace: false,
    }),
  };
}

export const openCodePlugins: readonly HarnessPlugin[] = [openCodePlugin(OPENCODE_V1), openCodePlugin(OPENCODE_V2)];
