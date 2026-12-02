// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { type AkmConfig, getSources, loadConfig, type SourceConfigEntry } from "../../core/config/config";
import { NotFoundError, UsageError } from "../../core/errors";
import { appendEvent } from "../../core/events";
import { findGitRepoRoot } from "../../core/git-path-safety";
import { getCacheDir } from "../../core/paths";
import { resolveWritable } from "../../core/write-source";
import { gitCredentialEnvironment } from "../../registry/resolve";
import { publishBundle, saveGitStash } from "../../sources/providers/git";
import { gitBundleCheckout, gitCredentialFor } from "../../sources/providers/git-checkout";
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
  const target = args.name === undefined ? undefined : bundle;
  const result = saveGitStash(target, args.message, bundle && resolveWritable(bundle), { push: args.push !== false });
  appendEvent({
    eventType: "sync",
    metadata: { name: args.name ?? null, message: args.message ?? null },
  });
  return result;
}

/**
 * Bare `akm sync`: {@link akmSync} for the primary bundle, then publish every other enabled writable git bundle
 * ({@link publishBundle}), each on its own: one that throws is listed under `bundles` with its `error`, and the rest
 * still go. With no other bundle, it is {@link akmSync}.
 */
export function akmSyncAll(args: { message?: string }) {
  const config = loadConfig();
  const others = otherWritableGitBundles(config);
  if (others.length === 0) return akmSync(args);
  const [primary, ...rest] = [
    attempt(config.defaultBundle, () => akmSync(args)),
    ...others.map((other) => attempt(other.name, () => publishOther(other))),
  ];
  const bundles = [primary, ...rest].map((entry) => ("error" in entry ? entry : { name: entry.name, ...entry.result }));
  return { ...("result" in primary ? primary.result : {}), bundles };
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

/** Every enabled writable git bundle but the primary one. */
function otherWritableGitBundles(config: AkmConfig): SourceConfigEntry[] {
  return getSources(config).filter(
    (entry) =>
      entry.type === "git" && entry.enabled !== false && resolveWritable(entry) && entry.name !== config.defaultBundle,
  );
}

/**
 * Publish a bundle other than the primary: what akm's write boundaries committed there, and people's commits on its
 * branch. Nothing is committed in it.
 */
function publishOther(bundle: SourceConfigEntry) {
  const name = bundle.name ?? "";
  const repoDir = findGitRepoRoot(gitBundleCheckout(bundle)?.repoDir ?? "", getCacheDir());
  if (!repoDir) throw new UsageError(`Git bundle "${name}" has no checkout; run \`akm bundle update ${name}\`.`);
  return publishBundle({ name, repoDir, writable: true, env: gitCredentialEnvironment(gitCredentialFor(bundle)) });
}
