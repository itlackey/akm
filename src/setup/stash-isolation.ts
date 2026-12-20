// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { isTransientStashPath, withSetupBundleDir } from "../core/paths";
import { warnOnce } from "../core/warn";

/**
 * Warn when an explicit `--dir /tmp/...` is persisted as the default bundle
 * path — `akm setup --dir $(mktemp -d)` resolves under this family on every
 * macOS machine (`/var/folders/...`). The OS may reap the directory at any time, so the
 * operator is told up front; `applyStashIsolationToEnv` below still pre-sets
 * `AKM_BUNDLE_DIR` so the `getConfigDir` / `getCacheDir` isolation rules
 * (`core/paths.ts`) route config + cache writes into `$stashDir/.akm/`
 * instead of the user's host `~/.config/akm`, which is what actually
 * protects the host config (the 2026-05-23 setup-clobbers-user-config
 * incident this guard traces to).
 */
export function assertSetupSandbox(stashDir: string, dirExplicitlyProvided: boolean): void {
  if (!dirExplicitlyProvided) return;
  if (!isTransientStashPath(stashDir)) return;
  warnOnce(
    `setup-tmp-stash:${stashDir}`,
    `\`akm setup --dir ${stashDir}\` targets a transient/sandbox directory the OS may reap at any time; ` +
      `the next run would then point at a deleted bundle. Config and cache writes are isolated into ` +
      `${stashDir}/.akm/ so the host config is unaffected, but treat this stash as disposable.`,
  );
}

/**
 * Propagate the explicit `--dir <stashDir>` choice to the env so that the
 * `getConfigDir` / `getCacheDir` isolation rules in `src/core/paths.ts`
 * actually fire for the duration of this setup run. Without this, a CLI
 * caller who passes `--dir /tmp/X` but doesn't pre-export `AKM_BUNDLE_DIR`
 * would still write config to the host `~/.config/akm/config.json`. We
 * only set the env var when:
 *   - `--dir` was explicitly provided (we have an operator-stated stash), AND
 *   - `AKM_BUNDLE_DIR` is not already set (caller's explicit env wins).
 * The set is process-wide; for the CLI that's the right scope (the process
 * is about to do all its work against this stash). For tests, each test
 * already isolates env via beforeEach/afterEach so there is no leak.
 */
export function applyStashIsolationToEnv(stashDir: string, dirExplicitlyProvided: boolean): void {
  if (!dirExplicitlyProvided) return;
  if (process.env.AKM_BUNDLE_DIR?.trim()) return;
  process.env.AKM_BUNDLE_DIR = stashDir;
}

/** Apply defaults against the explicit bundle without changing a long-running host's environment. */
export function withIsolatedSetupDir<T>(dir: string | undefined, preserveEnvironment: boolean, run: () => T): T {
  if (!dir) return run();
  assertSetupSandbox(dir, true);
  if (preserveEnvironment) return withSetupBundleDir(dir, run);
  applyStashIsolationToEnv(dir, true);
  return run();
}
