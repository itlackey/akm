// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Where each OpenCode major installs the akm plugin (#1049). `akm upgrade`
 * (`commands/sources/plugin-upgrade.ts`) refreshes these caches and `akm health`
 * (`commands/health/plugin-staleness.ts`) reads the akm-cli bundled in them, so
 * the layout is written down once, here.
 *
 * OpenCode 1 and OpenCode 2 share `~/.config/opencode` and `~/.cache/opencode`
 * but lay both out differently, and each major only loads its own package, so a
 * host is handled per flavor and a flavor never touches the other's package,
 * cache or config entry.
 */

import fs from "node:fs";
import path from "node:path";
import { tryParseJson } from "../../../core/common";
import { isExactSemver } from "../../../registry/semver";
import type { PluginHarness } from "../../../sources/types";

export interface OpenCodeFlavor {
  harness: Extract<PluginHarness, "opencode" | "opencode-v2">;
  /** The npm package (and the name OpenCode uses in its config and cache). */
  pkg: "akm-opencode" | "akm-opencode-v2";
  /** The OpenCode major whose binary can re-create this plugin's cache. */
  major: 1 | 2;
  /** Config keys that name plugins, in the order they are read. */
  configKeys: readonly string[];
  /**
   * Read only the global config files. OpenCode 2's updater is `opencode plugin update`, which acts on
   * the global config, so it is only run for a spec that file already names.
   */
  globalConfigOnly: boolean;
  /** Where the cache of a spec (`<pkg>@<tag>`) lives under `<cacheHome>/opencode`. */
  cacheFolder: (spec: string) => string;
  /** The `node_modules` holding the installed plugin and its bundled akm-cli, inside a cache folder. */
  nodeModulesDir: (folder: string) => string | undefined;
  /** The `opencode` arguments that bring the cache of `spec` up to date. */
  refresh: (spec: string) => string[];
  /** The `opencode` arguments that install the plugin as `spec` where OpenCode has none. */
  install: (spec: string) => string[];
  /** The `name` of the `akm health` advisory about this plugin's bundled akm-cli. */
  advisory: string;
  /** How that advisory words the plugin. */
  label: string;
  /** The update remedy that advisory names. */
  remedy: string;
  /** The cache folders to read under the OpenCode cache root, with the spec each holds when the layout has one. */
  bundledFolders: (
    cacheRoot: string,
    named: string | undefined,
  ) => { spec?: string; pinned?: string; folder: string }[];
  /**
   * Whether `refresh` re-creates a cache that was moved away first (OpenCode 1, which must not be running: its
   * cache is replaced under it). Otherwise `refresh` installs the new build beside the old one and the running
   * OpenCode keeps the old build until it restarts (OpenCode 2's `plugin update`), so nothing is moved or deferred.
   */
  replacesCache: boolean;
}

/** The newest numbered build folder (`<epoch-ms>`) under an OpenCode 2 cache folder. */
export function newestBuildDir(folder: string): string | undefined {
  try {
    const builds = fs.readdirSync(folder).filter((name) => /^\d+$/.test(name));
    builds.sort((a, b) => Number(b) - Number(a));
    return builds[0] ? path.join(folder, builds[0]) : undefined;
  } catch {
    return undefined;
  }
}

/** A package.json's `version`, or undefined when the file is missing, unreadable or has none. */
export function readPackageVersion(file: string): string | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const pkg = tryParseJson(text) as { version?: unknown } | undefined;
  return typeof pkg?.version === "string" ? pkg.version : undefined;
}

export const OPENCODE_V1: OpenCodeFlavor = {
  harness: "opencode",
  pkg: "akm-opencode",
  major: 1,
  configKeys: ["plugin"],
  globalConfigOnly: false,
  // OpenCode 1: <cache>/opencode/packages/<spec>/node_modules/<pkg>
  cacheFolder: (spec) => path.join("packages", spec),
  nodeModulesDir: (folder) => path.join(folder, "node_modules"),
  // Any OpenCode command that resolves the config installs the plugin again.
  refresh: () => ["debug", "config"],
  install: (spec) => ["plugin", spec, "--global"],
  advisory: "opencode-plugin-version",
  label: "OpenCode's",
  remedy: "update the OpenCode plugin",
  // <cache>/packages/<spec>/node_modules/akm-cli, the one spec the global config names. Cache residue is not an
  // installation: only a configured bare name may use the legacy bare cache.
  bundledFolders: (cacheRoot, named) => {
    const pkg = "akm-opencode";
    const bare = { folder: path.join(cacheRoot, OPENCODE_V1.cacheFolder(pkg)) };
    if (named === undefined) return [];
    const spec = named === pkg ? `${pkg}@latest` : named;
    const folder = path.join(cacheRoot, OPENCODE_V1.cacheFolder(spec));
    if (!fs.existsSync(folder)) return named === pkg ? [bare] : [];
    const version = spec.slice(pkg.length + 1);
    return [{ spec, folder, ...(isExactSemver(version) ? { pinned: version } : {}) }];
  },
  replacesCache: true,
};

export const OPENCODE_V2: OpenCodeFlavor = {
  harness: "opencode-v2",
  pkg: "akm-opencode-v2",
  major: 2,
  // OpenCode 2.0.26 reads both keys; its own `plugin add` writes `plugins`.
  configKeys: ["plugins", "plugin"],
  globalConfigOnly: true,
  // OpenCode 2: <cache>/opencode/npm/<spec>/<epoch-ms>/node_modules/<pkg>
  cacheFolder: (spec) => path.join("npm", spec),
  nodeModulesDir: (folder) => {
    const build = newestBuildDir(folder);
    return build ? path.join(build, "node_modules") : undefined;
  },
  // `plugin update <spec>` (the spec as the config names it) installs the new build into a fresh
  // `<epoch-ms>` folder and leaves the old ones; the running service stays on the old build until it restarts.
  refresh: (spec) => ["plugin", "update", spec],
  install: (spec) => ["plugin", "add", spec],
  advisory: "opencode-v2-plugin-version",
  label: "OpenCode 2's akm-opencode-v2",
  remedy: "update the akm-opencode-v2 plugin",
  // <cache>/npm/akm-opencode-v2@<spec>/<epoch-ms>/node_modules/akm-cli, newest build per spec.
  bundledFolders: (cacheRoot, named) => {
    const pkg = "akm-opencode-v2";
    if (named === undefined) return [];
    const loaded = named === pkg ? `${pkg}@latest` : named;
    return [{ spec: loaded, folder: path.join(cacheRoot, OPENCODE_V2.cacheFolder(""), loaded) }];
  },
  replacesCache: false,
};
