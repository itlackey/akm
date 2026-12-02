// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { type AkmConfig, getSources, loadConfig } from "../../core/config/config";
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
 * it is writable with a remote configured. Bare, it also publishes every other writable git bundle (`bundles`). The CLI
 * and the workspace's bundle commit both run this.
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
  const push = args.push !== false;
  const target = args.name === undefined ? undefined : bundle;
  // The primary goes first: when it fails, sync stops before pushing any other, so nothing pushed goes unreported.
  const result = saveGitStash(target, args.message, bundle && resolveWritable(bundle), { push });
  const bundles = args.name === undefined && push ? publishOtherBundles(config, key) : [];
  appendEvent({
    eventType: "sync",
    metadata: { name: args.name ?? null, message: args.message ?? null },
  });
  return bundles.length > 0 ? { ...result, bundles } : result;
}

/**
 * Publish every enabled writable git bundle but the primary one ({@link publishBundle}): what akm's write boundaries
 * committed there, and people's commits on its branch. Nothing is committed in them. One that fails says why, and the
 * others still go.
 */
function publishOtherBundles(config: AkmConfig, primary: string | undefined) {
  const writableGit = getSources(config).filter(
    (entry) => entry.type === "git" && entry.enabled !== false && resolveWritable(entry) && entry.name !== primary,
  );
  return writableGit.map((bundle) => {
    const name = bundle.name ?? "";
    try {
      const repoDir = findGitRepoRoot(gitBundleCheckout(bundle)?.repoDir ?? "", getCacheDir());
      if (!repoDir) throw new UsageError(`Git bundle "${name}" has no checkout; run \`akm bundle update ${name}\`.`);
      const env = gitCredentialEnvironment(gitCredentialFor(bundle));
      return { name, ...publishBundle({ name, repoDir, writable: true, env }) };
    } catch (error) {
      return { name, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
