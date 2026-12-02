// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { type AkmConfig, getSources, loadConfig } from "../../core/config/config";
import { NotFoundError, UsageError } from "../../core/errors";
import { appendEvent } from "../../core/events";
import { resolveWritable } from "../../core/write-source";
import { saveGitStash } from "../../sources/providers/git";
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
  const target = args.name === undefined ? undefined : bundle;
  const result = saveGitStash(target, args.message, bundle && resolveWritable(bundle), { push: args.push !== false });
  appendEvent({
    eventType: "sync",
    metadata: { name: args.name ?? null, message: args.message ?? null },
  });
  return result;
}

/**
 * Bare `akm sync`: {@link akmSync} for the primary bundle, then for every other enabled bundle marked `writable: true`, each on its
 * own: one that throws is listed under `bundles` with its `error`, and the rest still go. With no other bundle, it is
 * {@link akmSync}.
 */
export function akmSyncAll(args: { message?: string }) {
  const config = loadConfig();
  const others = otherWritableBundles(config);
  if (others.length === 0) return akmSync(args);
  const [primary, ...rest] = [
    attempt(config.defaultBundle, () => akmSync(args)),
    ...others.map((name) => attempt(name, () => akmSync({ name, message: args.message }))),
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
