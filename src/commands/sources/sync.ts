// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { getSources, loadConfig } from "../../core/config/config";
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
  const target = args.name === undefined ? undefined : bundle;
  const result = saveGitStash(target, args.message, bundle && resolveWritable(bundle), { push: args.push !== false });
  appendEvent({
    eventType: "sync",
    metadata: { name: args.name ?? null, message: args.message ?? null },
  });
  return result;
}
