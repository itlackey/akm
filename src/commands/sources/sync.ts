// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { resolveStashDir, toErrorMessage } from "../../core/common";
import { type AkmConfig, getSources, loadConfig, type SourceConfigEntry } from "../../core/config/config";
import { NotFoundError, UsageError } from "../../core/errors";
import { warn } from "../../core/warn";
import { resolveWritable } from "../../core/write-source";
import { buildIndex, isSkippedIndexBuild } from "../../indexer/index-build";
import { gitTargetAt, gitTargetOf, syncBundle } from "../../sources/providers/git";
import { updateBundleCheckout } from "../../sources/providers/git-checkout";
import { appendEvent } from "../../storage/events";
import { INDEX_NOT_REFRESHED } from "./installed-stashes";
import { resolveBundleTarget } from "./source-manage";

/**
 * `akm sync`: commit every unignored change inside a git-backed bundle (the named one, or the primary bundle), and push when
 * it is writable with a remote configured. The CLI and the workspace's bundle commit both run this.
 */
export function akmSync(args: { name?: string; message?: string; push?: boolean }) {
  const config = loadConfig();
  // A name resolves as `bundle update` and `bundle remove` resolve theirs; without one, the primary bundle.
  const key = args.name === undefined ? config.defaultBundle : resolveBundleTarget(config, args.name);
  const bundle = getSources(config).find((entry) => entry.name === key);
  if (args.name !== undefined) {
    // NotFoundError (exit 1), not UsageError (exit 2): the argument is
    // well-formed, the bundle just isn't configured.
    if (bundle?.type !== "git" && bundle?.type !== "filesystem") {
      throw new NotFoundError(`No git-backed bundle found with name "${args.name}"`, "SOURCE_NOT_FOUND");
    }
    if (bundle.enabled === false) {
      throw new UsageError(`Bundle "${args.name}" is disabled and cannot be synced.`, "INVALID_FLAG_VALUE");
    }
  }
  // A commit in a read-only clone would make every later `bundle update` of it refuse (commits of its own).
  if (bundle?.type === "git" && !resolveWritable(bundle)) {
    throw new UsageError(`Git bundle "${bundle.name}" is read-only; only writable bundles are synced.`);
  }
  // A managed Git default can have a nested content root. Sync the checkout as a named sync would.
  const managedDefault = bundle?.type === "git" && !process.env.AKM_BUNDLE_DIR?.trim();
  const writable = bundle !== undefined && resolveWritable(bundle);
  const target =
    bundle && (args.name !== undefined || managedDefault)
      ? gitTargetOf(bundle, writable)
      : gitTargetAt(resolveStashDir(), writable);
  const result = syncBundle(target, { message: args.message, push: args.push !== false });
  appendEvent({
    eventType: "sync",
    metadata: { name: args.name ?? null, message: args.message ?? null },
  });
  return result;
}

/** Sync one selection and refresh the index after incoming commits. */
export async function syncOne(args: Parameters<typeof akmSync>[0]) {
  const result = akmSync(args);
  if (broughtCommits(result)) await rebuildIndex();
  return result;
}

/**
 * Bare `akm sync`, the one command that keeps every git bundle current: {@link akmSync} for the primary bundle, then
 * for every other enabled bundle marked `writable: true`, then every enabled read-only git bundle is pulled
 * ({@link updateBundleCheckout}), each on its own: one that throws is listed under `bundles` with its `error`, and the
 * rest still go. The index is built once when any of them brought commits in. With no other bundle, it is
 * {@link akmSync}.
 */
export async function akmSyncAll(args: { message?: string }) {
  const config = loadConfig();
  const others = otherWritableBundles(config);
  const readOnly = readOnlyGitBundles(config);
  if (others.length === 0 && readOnly.length === 0) {
    return syncOne(args);
  }
  const primaryReadOnly = readOnly.find((bundle) => bundle.name === config.defaultBundle);
  const [primary, ...rest] = [
    attempt(config.defaultBundle, () => (primaryReadOnly ? pullReadOnly(primaryReadOnly) : akmSync(args))),
    ...others.map((name) => attempt(name, () => akmSync({ name, message: args.message }))),
    ...readOnly
      .filter((bundle) => bundle !== primaryReadOnly)
      .map((bundle) => attempt(bundle.name, () => pullReadOnly(bundle))),
  ];
  if ([primary, ...rest].some((entry) => "result" in entry && broughtCommits(entry.result))) await rebuildIndex();
  const bundles = [primary, ...rest].map((entry) => ("error" in entry ? entry : { name: entry.name, ...entry.result }));
  return { ...("result" in primary ? primary.result : {}), bundles };
}

/** Pull a read-only git bundle, cloning it when it has no checkout yet. */
function pullReadOnly(bundle: SourceConfigEntry): { readOnly: true; outcome: string } {
  const updated = updateBundleCheckout(bundle, false);
  if (!updated) return { readOnly: true, outcome: "cloned" };
  return { readOnly: true, outcome: "outcome" in updated.pulled ? updated.pulled.outcome : "unchanged" };
}

function broughtCommits(result: object): boolean {
  return "outcome" in result && ["fast-forwarded", "merged", "cloned"].includes(String(result.outcome));
}

/** Build the index once, as `bundle update` does after its pulls; a build that cannot run now only warns. */
async function rebuildIndex(): Promise<void> {
  try {
    const built = await buildIndex({
      stashDir: resolveStashDir(),
      hydrateSources: false,
      persistDetectedAdapters: false,
    });
    if (isSkippedIndexBuild(built)) warn(INDEX_NOT_REFRESHED);
  } catch (error) {
    warn(`${INDEX_NOT_REFRESHED} ${toErrorMessage(error)}`);
  }
}

/** Run one bundle's sync, keeping what it threw as its `error`. */
function attempt<T>(
  name: string | undefined,
  run: () => T,
): { name?: string; result: T } | { name?: string; error: unknown } {
  try {
    return { name, result: run() };
  } catch (error) {
    return { name, error };
  }
}

/** Every enabled git bundle that is not writable. */
function readOnlyGitBundles(config: AkmConfig): SourceConfigEntry[] {
  return getSources(config).filter(
    (entry) => entry.type === "git" && entry.enabled !== false && !resolveWritable(entry),
  );
}

/** The names of every enabled git or path bundle marked `writable: true` but the primary one; a path bundle's default does not count. */
function otherWritableBundles(config: AkmConfig): string[] {
  return getSources(config)
    .filter(
      (entry) =>
        (entry.type === "git" || entry.type === "filesystem") &&
        entry.enabled !== false &&
        entry.writable === true &&
        entry.name !== config.defaultBundle,
    )
    .map((entry) => entry.name ?? "");
}
