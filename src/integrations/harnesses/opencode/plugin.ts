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
import { IS_WINDOWS, parseJsonc, toErrorMessage } from "../../../core/common";
import { moveToTrash } from "../../../core/trash";
import { sleepSync } from "../../../runtime";
import type { UpgradeChannel } from "../../../sources/types";
import {
  type HarnessPlugin,
  notOnPath,
  type PluginHostAccess,
  type PluginInstallPlan,
  type PluginRead,
  type PluginState,
  READ_TIMEOUT_MS,
  readIfPresent,
  runCommand,
  writeJsonKey,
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
  const configDir = opencodeConfigDir(env);
  const explicit = flavor.globalConfigOnly ? undefined : env.OPENCODE_CONFIG?.trim();
  const files = [
    explicit,
    // OpenCode loads opencode.jsonc after opencode.json, so its plugin list wins.
    path.join(configDir, "opencode.jsonc"),
    path.join(configDir, "opencode.json"),
  ];
  let notList: string | undefined;
  for (const file of files) {
    if (!file) continue;
    let text: string;
    try {
      // asset-io: install
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      return { error: `could not read ${file}: ${toErrorMessage(error)}` };
    }
    let config: Record<string, unknown>;
    try {
      const parsed = parseJsonc(text);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
      config = parsed as Record<string, unknown>;
    } catch (error) {
      return { error: `could not parse ${file}: ${toErrorMessage(error)}` };
    }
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
    // A Node-wrapped OpenCode is a script of that name, run by its full path.
    const program =
      path.basename(exe) === "opencode"
        ? exe
        : argv.find((arg) => path.isAbsolute(arg) && path.basename(arg) === "opencode");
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
  if (!pgrep.missing) return false; // pgrep exits 1 when nothing matched
  if (!linux) return undefined;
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

/** Why OpenCode 1's plugin cannot change now: its cache would be replaced under a running OpenCode 1. */
function busy(): string | undefined {
  const running = openCode1Running();
  if (running === false) return undefined;
  return running ? "OpenCode is running" : "akm could not tell whether OpenCode is running";
}

function read(flavor: OpenCodeFlavor): PluginRead {
  const { found: configured, error } = scanOpenCodeConfig(flavor, process.env);
  if (error !== undefined) return { error };
  // akm keeps current the plugin OpenCode's global config names: that is the one OpenCode fetches when akm asks it to.
  if (!configured) return undefined;
  const { pkg } = flavor;
  const { spec } = configured;
  // OpenCode resolves a bare name to `@latest`.
  const folder = path.join(opencodeCacheDir(), flavor.cacheFolder(spec === pkg ? `${pkg}@latest` : spec));
  // OpenCode 2 may sit beside an OpenCode 1 `opencode` as `opencode2`; OpenCode 1 is only ever `opencode`.
  const bin = flavor.major === 2 ? resolveOpencodeBin() : OPENCODE_BIN;
  const { runnable, reportedMajor } = detectOpencodeMajor(bin);
  // The other major's leftovers are not this plugin. OpenCode 1 has always been assumed when the version is unreadable.
  if (runnable && (reportedMajor === undefined ? flavor.major === 2 : reportedMajor !== flavor.major)) return undefined;
  // asset-io: install
  const cached = fs.existsSync(folder);
  const modules = cached ? flavor.nodeModulesDir(folder) : undefined;
  const skip = !runnable
    ? notOnPath(bin, "OpenCode")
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
    follow: (channel) => {
      const text = readIfPresent(configured.file);
      if (text === undefined) return `${configured.file} is gone`;
      writeJsonKey(configured.file, text, configured.jsonPath, channel === "next" ? `${pkg}@next` : pkg);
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
      return `could not move ${folder} to the trash: ${toErrorMessage(error)}`;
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
    pkg: flavor.pkg,
    npm: true,
    major: flavor.major,
    read: () => read(flavor),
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
