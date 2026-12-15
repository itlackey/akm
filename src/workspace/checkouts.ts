// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { isWithin } from "../core/common";
import { loadConfig } from "../core/config/config";
import { UsageError } from "../core/errors";
import { findGitRepoRoot, operationInProgress } from "../core/git-path-safety";
import { runGit } from "../core/git-run";
import { bundleCheckoutDir, getBundlesDir, workingBundleDir } from "../core/paths";
import { readBundleGitStatus } from "./git-read";
import { interactive } from "./lease";
import { tryStashDir } from "./readers";

/** Only names found on disk may select a directory for removal. Never follow a link or a linked worktree. */
function managedNames(): string[] {
  const root = getBundlesDir();
  // asset-io: install managed checkout directory
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  // asset-io: install retained checkout inventory
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        // asset-io: install Git metadata directory
        fs.lstatSync(path.join(root, entry.name, ".git"), { throwIfNoEntry: false })?.isDirectory(),
    )
    .map((entry) => entry.name);
}

function registeredPaths() {
  const paths = Object.entries(loadConfig().bundles ?? {}).map(([name, entry]) => workingBundleDir(name, entry));
  return [...paths, tryStashDir()].filter((dir): dir is string => Boolean(dir));
}

function inspect(name: string, paths: string[]) {
  const dir = bundleCheckoutDir(name);
  const registered = paths.some((root) => isWithin(root, dir) || isWithin(dir, root));
  return {
    name,
    path: dir,
    registered,
    blocker: registered ? "This checkout is still registered or active." : removalBlocker(dir),
  };
}

function removalBlocker(dir: string): string | null {
  if (findGitRepoRoot(dir, dir) !== dir) return "Cannot verify the checkout root.";
  const operation = operationInProgress(dir);
  if (operation) return operation;
  // asset-io: install Git worktree metadata
  if (["worktrees", "modules"].some((child) => fs.existsSync(path.join(dir, ".git", child))))
    return "This checkout owns linked worktrees or submodules.";
  // A clean status misses assume-unchanged and skip-worktree files.
  const tracked = runGit(["-C", dir, "ls-files", "-v", "-z"]);
  if (tracked.status !== 0 || tracked.stdout.split("\0").some((entry) => /^[a-zS] /.test(entry)))
    return "Cannot rule out edits hidden from Git status.";
  const status = runGit([
    "-C",
    dir,
    "status",
    "--porcelain",
    "--ignored",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  if (status.status !== 0) return "Cannot inspect the checkout.";
  if (status.stdout) return `Uncommitted or ignored files remain: ${status.stdout.trim()}`;
  // Include detached HEAD, side branches and stashes. Only cached origin refs count as published.
  const local = runGit(["-C", dir, "rev-list", "-1", "HEAD", "--all", "--not", "--remotes=origin"]);
  if (local.status !== 0) return "Cannot verify the checkout's history.";
  return local.stdout ? "Commits are missing from the last fetched origin." : null;
}

/** Include retained checkouts even after their bundle registrations have gone. */
export async function checkouts() {
  const paths = registeredPaths();
  return Promise.all(
    managedNames().map(async (name) => {
      const item = inspect(name, paths);
      return { ...item, git: await readBundleGitStatus(item.path) };
    }),
  );
}

/** Recheck under the write lease. Removing a registration alone still keeps writable files. */
export async function removeCheckout(input: { bundle: string; confirm: boolean }) {
  if (input.confirm !== true) throw new UsageError("Confirm removal of this checkout first.");
  return interactive("ui-checkout-remove", async () => {
    if (!managedNames().includes(input.bundle)) throw new UsageError("No such managed checkout.");
    const item = inspect(input.bundle, registeredPaths());
    if (item.blocker) throw new UsageError(item.blocker);
    // asset-io: install
    fs.rmSync(item.path, { recursive: true });
    return { removed: item.path };
  });
}
