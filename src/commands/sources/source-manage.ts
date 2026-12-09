// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { detectBundleAdapter } from "../../core/assets/gate";
import { validateExplicitBundleName } from "../../core/bundle-id";
import { isRemoteUrl } from "../../core/common";
import type { AkmConfig, BundleConfigEntry, SourceConfigEntry } from "../../core/config/config";
import { bundleEntryToSourceEntry, bundlesToSourceEntries, getSources, mutateConfig } from "../../core/config/config";
import { ConfigError, UsageError } from "../../core/errors";
import { readLockfile } from "../../integrations/lockfile";
import { parseRegistryRef } from "../../registry/resolve";
import { parseGitRepoUrl } from "../../sources/providers/git-provider";
import {
  type BundleInsertPosition,
  bundleKeyForPath,
  bundleKeyForUrl,
  nextBundleKey,
  placeBundle,
  removeBundleFromConfig,
} from "./bundle-config-ops";

// ── Types ───────────────────────────────────────────────────────────────────

export interface SourceAddResult {
  sources: SourceConfigEntry[];
  added: boolean;
  entry?: SourceConfigEntry;
  message?: string;
}

export interface SourceRemoveResult {
  sources: SourceConfigEntry[];
  removed: boolean;
  entry?: SourceConfigEntry;
  message?: string;
}

// ── Operations ──────────────────────────────────────────────────────────────

/**
 * Add a stash source (filesystem path or remote provider URL) to config.
 *
 * Filesystem paths are auto-detected when `target` does not start with
 * `http://` or `https://`. URL sources require a `providerType` option
 * (e.g. "website", "git").
 */
export function addStash(
  opts: {
    target: string;
    name?: string;
    providerType?: string;
    options?: Record<string, unknown>;
    writable?: boolean;
    credential?: string;
  } & BundleInsertPosition,
): SourceAddResult {
  const { target, name, providerType, options: providerOptions, writable, credential, before, after } = opts;
  if (providerType === "openviking") {
    throw new ConfigError("openviking is not supported in akm v1.", "INVALID_CONFIG_FILE");
  }
  assertSourceOptionsSupported({
    writable,
    credential,
    git: providerType === "git",
    filesystem: !providerType || providerType === "filesystem",
  });
  let result: SourceAddResult | undefined;

  const targetIsUrl = isRemoteUrl(target);
  if (targetIsUrl && !providerType) {
    throw new UsageError("--provider is required for URL sources (e.g. --provider git --provider website)");
  }
  // `--provider npm` names an npm package SPEC (e.g. "lodash",
  // "@scope/pkg@^2"), never a URL — a tarball URL is not installable as a
  // package spec and would only fail much later, at first sync, with a
  // confusing "Invalid npm package name" error. Reject it loudly here instead.
  if (providerType === "npm" && targetIsUrl) {
    throw new UsageError(
      `--provider npm expects a package spec (e.g. "lodash" or "@scope/pkg@^2"), not a URL: "${target}". ` +
        "Drop --provider npm and re-run `akm bundle add <package>` to add an npm source.",
    );
  }
  // A bare (non-URL) target with --provider npm is a declarative npm source
  // add — the same "locator, not a URL" descriptor path used for git/website
  // URL sources below. Without this, a non-URL target fell through to the
  // filesystem branch below and `--provider npm` was silently ignored,
  // creating a bogus filesystem bundle for the current working directory
  //.
  const useDescriptorPath = targetIsUrl || providerType === "npm";
  mutateConfig((config) => {
    const bundles: Record<string, BundleConfigEntry> = { ...(config.bundles ?? {}) };
    let key: string;
    if (useDescriptorPath) {
      const existingKey = bundleKeyForUrl(config, target);
      if (name !== undefined) validateExplicitBundleName(bundles, name, existingKey);
      if (existingKey) {
        const already = targetIsUrl ? "Source URL already configured" : "Source already configured";
        result = { sources: getSources(config), added: false, message: already };
        return config;
      }
      key = nextBundleKey(bundles, name, target);
      const entry = urlBundleDescriptor(providerType as string, target, providerOptions, writable === true, credential);
      const nextBundles = placeBundle(bundles, key, entry, { before, after });
      const next = { ...config, bundles: nextBundles };
      result = {
        sources: bundlesToSourceEntries(next) ?? [],
        added: true,
        entry: bundleEntryToSourceEntry(key, entry) as SourceConfigEntry,
      };
      return next;
    } else {
      const resolvedPath = path.resolve(target);
      const existingKey = bundleKeyForPath(config, resolvedPath);
      if (name !== undefined) validateExplicitBundleName(bundles, name, existingKey);
      if (existingKey) {
        result = { sources: getSources(config), added: false, message: "Source path already configured" };
        return config;
      }
      key = nextBundleKey(bundles, name, resolvedPath);
      const entry: BundleConfigEntry = {
        path: resolvedPath,
        adapter: detectBundleAdapter(resolvedPath),
        writable: writable ?? true,
      };
      const nextBundles = placeBundle(bundles, key, entry, { before, after });
      const next = { ...config, bundles: nextBundles };
      result = {
        sources: bundlesToSourceEntries(next) ?? [],
        added: true,
        entry: bundleEntryToSourceEntry(key, entry) as SourceConfigEntry,
      };
      return next;
    }
  });
  return result as SourceAddResult;
}

/**
 * Build the bundle descriptor for a declarative (non-filesystem) source.
 * `locator` is a URL for git/website; for npm it is a bare
 * package spec (e.g. "lodash", "@scope/pkg@^2") — never a URL (rejected
 * earlier in {@link addStash}).
 */
function urlBundleDescriptor(
  providerType: string,
  locator: string,
  options: Record<string, unknown> | undefined,
  writable: boolean,
  credential?: string,
): BundleConfigEntry {
  if (providerType === "website") {
    // Website provider options ride on the (passthrough) website descriptor and
    // round-trip back to `entry.options` via bundleEntryToSourceEntry.
    return {
      website: { url: locator, ...(options ?? {}) },
      adapter: "website-snapshot",
      writable: false,
    };
  }
  if (providerType === "npm") return { npm: locator };
  if (providerType === "git") {
    return { git: locator, ...(writable ? { writable: true } : {}), ...(credential ? { credential } : {}) };
  }
  throw new ConfigError(
    `unsupported source type "${providerType}"; expected filesystem, git, website, or npm`,
    "INVALID_CONFIG_FILE",
  );
}

/** `writable` needs a filesystem or git source and `credential` a git one; anything else is refused. */
export function assertSourceOptionsSupported(opts: {
  writable?: boolean;
  credential?: string;
  git: boolean;
  filesystem: boolean;
}): void {
  if (opts.writable === true && !opts.git && !opts.filesystem) {
    throw new ConfigError("writable: true is only supported on filesystem and git sources", "INVALID_CONFIG_FILE");
  }
  if (opts.credential && !opts.git) {
    throw new ConfigError("credential is only supported on git sources", "INVALID_CONFIG_FILE");
  }
}

/**
 * The configured bundle an `akm bundle update`, `akm bundle remove` or `akm sync` target names, or undefined. The first
 * tier any bundle matches wins: its name (bundle key or registry id); its lock ref; the registry id the target parses
 * to, or its configured git, website or npm locator (a git URL also as normalized and canonical, or as GitHub
 * shorthand); its path (filesystem path or lock root).
 */
export function resolveBundleTarget(config: AkmConfig, target: string): string | undefined {
  const bundles = Object.entries(config.bundles ?? {});
  const locks = new Map(readLockfile().map((entry) => [entry.id, entry]));
  const parsedId = parsedRegistryId(target);
  const resolvedPath = isRemoteUrl(target) ? undefined : path.resolve(target);
  const tiers: ((key: string, bundle: BundleConfigEntry) => boolean)[] = [
    (key, bundle) => key === target || bundle.registryId === target,
    (key) => locks.get(key)?.ref === target,
    (key, bundle) => (locks.has(key) && (bundle.registryId ?? key) === parsedId) || locatorMatches(key, bundle, target),
    (key, bundle) =>
      [bundle.path, locks.get(key)?.localRoot].some((root) => root && path.resolve(root) === resolvedPath),
  ];
  for (const matches of tiers) {
    const hit = bundles.find(([key, bundle]) => matches(key, bundle));
    if (hit) return hit[0];
  }
  return undefined;
}

function parsedRegistryId(target: string): string | undefined {
  try {
    return parseRegistryRef(target).id;
  } catch {
    return undefined;
  }
}

function locatorMatches(key: string, bundle: BundleConfigEntry, target: string): boolean {
  if (bundle.git === target || bundle.website?.url === target || bundle.npm === target) return true;
  const url = bundle.git ? bundleEntryToSourceEntry(key, bundle)?.url : undefined;
  if (!url) return false;
  try {
    const { cloneUrl, canonicalUrl, ref } = parseGitRepoUrl(url);
    // GitHub shorthand `[github:]owner/repo`, alone or with the bundle's own `#ref`.
    const shorthand = `https://github.com/${target.replace(/^github:/, "")}`;
    const aliases = [cloneUrl, ref ? `${cloneUrl}#${ref}` : cloneUrl];
    return url === target || canonicalUrl === target || aliases.includes(shorthand);
  } catch {
    // A malformed URL names nothing; the provider reports it when the bundle syncs.
    return false;
  }
}

/** Remove a configured bundle by any target {@link resolveBundleTarget} accepts. */
export function removeStash(target: string): SourceRemoveResult {
  let result: SourceRemoveResult | undefined;
  mutateConfig((config) => {
    const key = resolveBundleTarget(config, target);
    if (!key) {
      result = { sources: getSources(config), removed: false, message: "No matching source found" };
      return config;
    }
    const removed = bundleEntryToSourceEntry(key, config.bundles?.[key] ?? {}) as SourceConfigEntry;
    const next = removeBundleFromConfig(config, key);
    result = { sources: bundlesToSourceEntries(next) ?? [], removed: true, entry: removed };
    return next;
  });
  return result as SourceRemoveResult;
}
