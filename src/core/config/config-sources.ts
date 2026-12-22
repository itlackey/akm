// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Runtime helpers that derive provider-ready and {@link ConfiguredSource}
 * values from the current bundle map in an {@link AkmConfig}.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { lockContentRootFor } from "../../integrations/lockfile";
import { ConfigError } from "../errors";
import { bundleCheckoutDir, workingBundleDir } from "../paths";
import type {
  AkmConfig,
  BundleConfigEntry,
  ConfiguredSource,
  SourceConfigEntry,
  SourceKind,
  SourceSpec,
} from "./config-types";

/**
 * A bundle's true identity: its configured `path` plus its
 * `root` (default `"."`), fully resolved. Two bundle entries whose bare
 * `path` differs (relative vs. absolute, trailing slash, `~` vs. expanded)
 * can still resolve to this same directory — this is the identity akm
 * compares before registering or reconciling a bundle (issue #870).
 */
export function bundleContentRoot(entryPath: string, root?: string): string {
  return path.resolve(entryPath, root ?? ".");
}

/**
 * Physical identity for an already materialized filesystem bundle.
 *
 * Configuration may spell the same directory through relative paths or
 * symbolic links. Those spellings are not distinct sources: treating them as
 * distinct would make ownership, default-source trust, and scheduler grants
 * depend on syntax instead of the directory the OS will actually read.
 */
export function bundlePhysicalContentRoot(entryPath: string, root?: string): string {
  const resolved = bundleContentRoot(entryPath, root);
  try {
    return fs.realpathSync.native(resolved);
  } catch (cause) {
    // Cache-backed sources can be configured before they are materialized.
    // Their source descriptor remains the identity until a real path exists.
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return resolved;
    throw new ConfigError(
      `Unable to resolve physical bundle root ${JSON.stringify(resolved)}: ${cause instanceof Error ? cause.message : String(cause)}`,
      "INVALID_CONFIG_FILE",
    );
  }
}

/** Whether a configured bundle participates in reads, writes, and execution. */
export function isBundleEnabled(config: AkmConfig, bundleId: string): boolean {
  const bundle = config.bundles?.[bundleId];
  return bundle !== undefined && bundle.enabled !== false;
}

/**
 * Stable identity of the origin currently installed under a bundle id.
 *
 * This deliberately excludes mutable policy (`enabled`, `writable`,
 * credentials, adapter selection) and bundle contents. Ordinary updates and
 * adapter auto-detection for the same origin keep their grant; changing the
 * locator or root does not.
 */
export function bundleSourceId(config: AkmConfig, bundleId: string): string {
  const bundle = config.bundles?.[bundleId];
  if (!bundle) {
    throw new ConfigError(`Bundle ${JSON.stringify(bundleId)} is not configured.`, "INVALID_CONFIG_FILE");
  }
  let source: Readonly<Record<string, unknown>>;
  if (bundle.path !== undefined) {
    source = { kind: "filesystem", locator: bundlePhysicalContentRoot(bundle.path, bundle.root) };
  } else if (bundle.git !== undefined) {
    source = { kind: "git", locator: normalizeInstalledGitRef("git", bundle.git) };
  } else if (bundle.website !== undefined) {
    // Crawl/refresh settings are mutable fetch policy, not source identity.
    // Changing them must not silently revoke a user's scheduling decision for
    // the same website origin.
    source = { kind: "website", url: bundle.website.url };
  } else if (bundle.npm !== undefined) {
    source = { kind: "npm", locator: bundle.npm };
    // asset-io: config the config entry's kind, described
  } else if (bundle.location !== undefined) {
    source = { kind: "location", locator: bundle.location };
  } else {
    throw new ConfigError(`Bundle ${JSON.stringify(bundleId)} has no source descriptor.`, "INVALID_CONFIG_FILE");
  }
  return hashBundleSourceIdentity({
    version: 1,
    source,
    registryId: bundle.registryId ?? null,
    root: bundle.root ?? ".",
  });
}

/** Identity for an environment-only filesystem bundle not persisted in config. */
export function filesystemBundleSourceId(contentRoot: string): string {
  return hashBundleSourceIdentity({
    version: 1,
    source: { kind: "filesystem", locator: bundlePhysicalContentRoot(contentRoot) },
    registryId: null,
    root: ".",
  });
}

function hashBundleSourceIdentity(identity: Readonly<Record<string, unknown>>): string {
  return `sha256:${createHash("sha256")
    .update("akm.bundle-source\0v1\0")
    .update(JSON.stringify(identity))
    .digest("hex")}`;
}

/**
 * The working bundle's filesystem path or managed Git checkout, including its configured root.
 */
export function primaryBundlePath(config: AkmConfig): string | undefined {
  const bundles = config.bundles;
  const key = config.defaultBundle;
  if (!bundles || !key) return undefined;
  const entry = bundles[key];
  const dir = workingBundleDir(key, entry);
  if (!dir) return undefined;
  const root = entry?.root;
  const bundleRoot = path.resolve(dir);
  if (!root || root === ".") return bundleRoot;
  const resolved = path.resolve(bundleRoot, root);
  const relative = path.relative(bundleRoot, resolved);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ConfigError(`Root "${root}" escapes bundle "${key}".`, "INVALID_CONFIG_FILE");
  }
  return resolved;
}

/**
 * Every configured filesystem bundle's id paired with its resolved content
 * root. Used to detect two bundle ids that resolve to the same directory
 * (issue #870) and to find the id that already owns a given root before a
 * new one is registered.
 */
export function bundleContentRoots(config: AkmConfig): { id: string; contentRoot: string }[] {
  const bundles = config.bundles ?? {};
  const out: { id: string; contentRoot: string }[] = [];
  for (const [id, entry] of Object.entries(bundles)) {
    if (typeof entry.path !== "string" || entry.path.length === 0) continue;
    out.push({ id, contentRoot: bundlePhysicalContentRoot(entry.path, entry.root) });
  }
  return out;
}

/** Two configured bundles whose content overlaps: the same directory (or location), or one directory inside the other. */
export interface BundleOverlap {
  /** The two bundle ids, in configured order. */
  readonly bundles: readonly [string, string];
  /** `same`, or `nested` with `inner` the bundle whose root is inside the other's. */
  readonly kind: "same" | "nested";
  readonly inner?: string;
  /** What each of the two ids resolves to (a real path, or `<adapter>:<location>`), in the same order. */
  readonly roots: readonly [string, string];
}

/**
 * Every pair of bundles that overlap: path bundles by real content root (equal, or one inside the other), location
 * bundles by adapter and location (equal only: a location is no directory). The one place overlap is decided: config
 * load refuses equal roots, a config write refuses any new overlap, `akm doctor` reports the nested pairs.
 */
export function bundleOverlaps(config: AkmConfig): BundleOverlap[] {
  const entries = Object.entries(config.bundles ?? {}).flatMap(([id, entry]) => {
    if (typeof entry.path === "string" && entry.path.length > 0) {
      return [{ id, root: bundlePhysicalContentRoot(entry.path, entry.root), location: false }];
    }
    if (typeof entry.location === "string") {
      return [{ id, root: `${entry.adapter ?? ""}:${entry.location}`, location: true }];
    }
    return [];
  });
  const inside = (inner: string, outer: string): boolean => {
    const relative = path.relative(outer, inner);
    return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const overlaps: BundleOverlap[] = [];
  for (const [index, first] of entries.entries()) {
    for (const second of entries.slice(index + 1)) {
      // asset-io: config two config entries naming one location
      if (first.location !== second.location) continue;
      const bundles = [first.id, second.id] as const;
      const roots = [first.root, second.root] as const;
      if (first.root === second.root) overlaps.push({ bundles, kind: "same", roots });
      else if (first.location) continue;
      else if (inside(first.root, second.root)) overlaps.push({ bundles, kind: "nested", inner: first.id, roots });
      else if (inside(second.root, first.root)) overlaps.push({ bundles, kind: "nested", inner: second.id, roots });
    }
  }
  return overlaps;
}

/**
 * The configured bundle at the directory `dir`: the one whose content root is `dir` (a directory bundle's `path` and
 * `root`, a git bundle's clone at `$DATA/bundles/<name>` and `root`, else a git or npm install's lock root), compared
 * by real path, the default bundle first and then in configured order. A location bundle has no directory, so none is
 * at `dir`. The one root-to-bundle lookup (§4.3); it asks no adapter.
 */
export function bundleAtDir(config: AkmConfig, dir: string): string | undefined {
  const physical = physicalPath(dir);
  for (const entry of bundlesToSourceEntries(config) ?? []) {
    const bundle = config.bundles?.[entry.name ?? ""];
    const clone = entry.type === "git" ? bundleCheckoutDir(entry.name) : undefined;
    const root =
      clone && fs.existsSync(clone)
        ? bundlePhysicalContentRoot(clone, bundle?.root)
        : (lockContentRootFor(entry.name, entry.type) ??
          (bundle?.path !== undefined && bundle.path.length > 0
            ? bundlePhysicalContentRoot(bundle.path, bundle.root)
            : undefined));
    if (root !== undefined && physicalPath(root) === physical) return entry.name;
  }
  return undefined;
}

function physicalPath(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    // Compare the unresolved absolute locator when the directory is not yet materialized.
    return resolved;
  }
}

/**
 * Convert the current `bundles` map into its ordered provider projection:
 * `defaultBundle` first, then map insertion order. Each entry's `name` is its
 * bundle key. Returns `undefined` when no bundles map is configured.
 */
export function bundlesToSourceEntries(config: AkmConfig): (SourceConfigEntry & { name: string })[] | undefined {
  const bundles = config.bundles;
  if (!bundles) return undefined;
  const keys = Object.keys(bundles);
  const defaultKey = config.defaultBundle && config.defaultBundle in bundles ? config.defaultBundle : undefined;
  const ordered = defaultKey ? [defaultKey, ...keys.filter((k) => k !== defaultKey)] : keys;
  const entries: (SourceConfigEntry & { name: string })[] = [];
  for (const key of ordered) {
    const entry = bundleEntryToSourceEntry(key, bundles[key]!, key === defaultKey);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * The kind a bundle entry is: the one source descriptor it carries (the schema allows exactly one), or undefined when
 * it carries none that is usable.
 */
export function bundleKind(bundle: BundleConfigEntry): SourceKind | undefined {
  if (typeof bundle.path === "string" && bundle.path.length > 0) return "filesystem";
  if (typeof bundle.git === "string" && bundle.git.length > 0) return "git";
  if (bundle.website && typeof bundle.website.url === "string") return "website";
  if (typeof bundle.npm === "string" && bundle.npm.length > 0) return "npm";
  if (typeof bundle.location === "string" && bundle.location.length > 0) return "location";
  return undefined;
}

/** Map one `bundles.<key>` entry to a runtime {@link SourceConfigEntry}. */
export function bundleEntryToSourceEntry(
  key: string,
  bundle: BundleConfigEntry,
  isPrimary = false,
): (SourceConfigEntry & { name: string }) | undefined {
  const base = {
    name: key,
    ...(bundle.writable !== undefined ? { writable: bundle.writable } : {}),
    ...(bundle.credential !== undefined ? { credential: bundle.credential } : {}),
    ...(bundle.enabled !== undefined ? { enabled: bundle.enabled } : {}),
    ...(isPrimary ? { primary: true } : {}),
  };
  switch (bundleKind(bundle)) {
    case "filesystem":
      return { type: "filesystem", path: bundle.path as string, ...base };
    case "git":
      return { type: "git", url: normalizeInstalledGitRef("", bundle.git as string), ...base };
    case "website": {
      // All non-`url` website-descriptor keys become provider options.
      const { url, ...rest } = bundle.website as NonNullable<BundleConfigEntry["website"]>;
      return {
        type: "website",
        url,
        ...(Object.keys(rest).length > 0 ? { options: rest } : {}),
        ...base,
      };
    }
    case "npm":
      // Today's npm source carries the package spec in `path` (see parseSourceSpec).
      return { type: "npm", path: bundle.npm as string, ...base };
    case "location":
      return { type: "location", location: bundle.location as string, ...base };
    case undefined:
      return undefined;
  }
}

/**
 * The bundle descriptor for a registry-installed source.
 * Maps the install source kind onto the ONE source descriptor a bundle entry
 * carries: git/github → a provider-ready clone URL, npm → `{ npm: ref }`,
 * everything else (local/filesystem) → `{ path: stashRoot }`.
 *
 * CRITICAL: the materialized cache root NEVER appears in the
 * descriptor for a git/npm bundle — the desired config carries only the source
 * descriptor; the install locator stays in `registryId` and the resolved root
 * belongs exclusively in the lock's `localRoot`. Callers layer
 * `registryId`/`writable` onto the result.
 */
export function installedSourceDescriptor(
  source: string,
  ref: string | undefined,
  stashRoot: string,
): BundleConfigEntry {
  switch (source) {
    case "git":
    case "github":
      if (ref) return { git: normalizeInstalledGitRef(source, ref) };
      break;
    case "npm":
      if (ref) return { npm: ref };
      break;
    default:
      break;
  }
  // local/filesystem installs reference a real on-disk path (no package-manager
  // cache to re-materialize), so the resolved root IS the desired path.
  return { path: stashRoot };
}

/** The spelling stored for an installed git ref: GitHub shorthand `[github:]<owner>/<repo>[#<ref>]` as its web URL. */
function normalizeInstalledGitRef(source: string, ref: string): string {
  if (ref.startsWith("git+")) return ref.slice(4);
  const bareShorthand = source === "github" && /^[^/:#]+\/[^/#]+(?:#.+)?$/.test(ref);
  const shorthand = ref.startsWith("github:") ? ref.slice("github:".length) : bareShorthand ? ref : undefined;
  if (shorthand === undefined) return ref;
  const [repo = "", branch] = shorthand.split(/#(.*)/s);
  const url = `https://github.com/${repo.replace(/\.git$/i, "")}`;
  return branch ? `${url}/tree/${branch}` : url;
}

/**
 * Convert a provider-ready {@link SourceConfigEntry} into the runtime
 * {@link SourceSpec} discriminated union. Returns `undefined` when the entry
 * is missing the fields its provider type requires (e.g. a `filesystem`
 * entry with no `path`); callers should drop or warn for those.
 */
export function parseSourceSpec(entry: SourceConfigEntry): SourceSpec | undefined {
  switch (entry.type) {
    case "filesystem":
      return entry.path ? { type: "filesystem", path: entry.path } : undefined;
    case "git":
      return entry.url ? { type: "git", url: entry.url } : undefined;
    case "website":
      return entry.url
        ? {
            type: "website",
            url: entry.url,
            ...(typeof entry.options?.maxPages === "number" ? { maxPages: entry.options.maxPages as number } : {}),
          }
        : undefined;
    case "npm":
      return entry.path ? { type: "npm", package: entry.path } : undefined;
    case "location":
      return entry.location ? { type: "location", location: entry.location } : undefined;
  }
}

/**
 * Build the full ordered list of runtime {@link ConfiguredSource} values from a
 * loaded {@link AkmConfig}, resolved from `bundles` + `defaultBundle` (spec
 * §10.1): the `defaultBundle` (primary) first, then map insertion order. The
 * retired `stashDir`/`sources[]`/`installed[]` trio is never read or normalized.
 *
 * Entries with `enabled: false` are still emitted — callers decide whether to
 * honour the flag. Entries that fail {@link parseSourceSpec} drop silently.
 * Returns `[]` when no bundles are configured.
 */
export function resolveConfiguredSources(config: AkmConfig): ConfiguredSource[] {
  const bundleEntries = bundlesToSourceEntries(config);
  if (!bundleEntries) return [];
  const out: ConfiguredSource[] = [];
  for (const persisted of bundleEntries) {
    const runtime = toConfiguredSource(persisted, persisted.primary === true);
    if (runtime) {
      const bundle = config.bundles?.[persisted.name ?? ""];
      out.push({
        ...runtime,
        ...(bundle?.adapter ? { adapterId: bundle.adapter } : {}),
        ...(bundle?.root ? { root: bundle.root } : {}),
      });
    }
  }
  return out;
}

/** Active sources in the same deterministic order as `resolveConfiguredSources`. */
export function resolveActiveConfiguredSources(config: AkmConfig): ConfiguredSource[] {
  return resolveConfiguredSources(config).filter((source) => source.enabled !== false);
}

function toConfiguredSource(
  persisted: SourceConfigEntry & { name: string },
  isPrimary: boolean,
): ConfiguredSource | undefined {
  const source = parseSourceSpec(persisted);
  if (!source) return undefined;
  return {
    name: persisted.name,
    type: persisted.type,
    source,
    ...(persisted.enabled !== undefined ? { enabled: persisted.enabled } : {}),
    ...(persisted.writable !== undefined ? { writable: persisted.writable } : {}),
    ...(isPrimary || persisted.primary ? { primary: true } : {}),
    ...(persisted.options ? { options: persisted.options } : {}),
  };
}
