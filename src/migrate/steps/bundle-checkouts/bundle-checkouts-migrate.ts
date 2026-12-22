// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `bundleCheckouts` step: every configured git bundle akm cloned lives at `$DATA/bundles/<name>`. A git bundle an
 * older akm kept in its cache is brought there: a checkout (a registry install's, or the mirror of one with no lock
 * row) is moved, its top-level directory renamed into place; a read-only snapshot with no `.git` is cloned again, into
 * `$DATA/bundles/.<name>.akm-tmp` and then renamed. A bundle whose rename or clone fails is reported with the reason
 * and left as it was, for the next run. Then the bundle's lock row is deleted and the index rebuilt. FLOOR(0.11.0).
 */

import fs from "node:fs";
import path from "node:path";
import { resolveStashDir, toErrorMessage } from "../../../core/common";
import { bundlesToSourceEntries, loadConfig, mutateConfig, resetConfigCache } from "../../../core/config/config";
import { findGitRepoRoot } from "../../../core/git-path-safety";
import { readOptionalHead } from "../../../core/git-run";
import { withAssetMutationLease } from "../../../core/index-writer-lock";
import { bundleCheckoutDir, getCacheDir } from "../../../core/paths";
import { warn } from "../../../core/warn";
import { buildIndex } from "../../../indexer/index-build";
import { removeLockEntry } from "../../../integrations/lockfile";
import { gitBundleCheckout } from "../../../sources/providers/entry-content";
import { cloneBundle } from "../../../sources/providers/git-checkout";
import { detectStashRoot } from "../../../sources/providers/provider-utils";

export interface BundleCheckoutMove {
  bundleId: string;
  /** `move`: the checkout's top-level directory is renamed to `to`. `clone`: a snapshot with no `.git` is cloned again. */
  action: "move" | "clone";
  from: string;
  to: string;
  /** Present after a real apply: done, or why not (the OS's or git's own reason). */
  outcome?: "done" | { failed: string };
}

export interface BundleCheckoutsSummary {
  schemaVersion: 1;
  changed: number;
  bundles: BundleCheckoutMove[];
  message: string;
}

export interface BundleCheckoutsMigrationStatus {
  schemaVersion: 1;
  status: "current" | "ready" | "blocked";
  blockers?: string[];
  bundleCheckouts: BundleCheckoutsSummary;
}

interface PlannedMove extends BundleCheckoutMove {
  /** The bundle's content below `from`, which becomes its config `root` (with the `root` it had) once moved. */
  contentDir: string;
  root?: string;
  entry: { name: string; url?: string; credential?: string };
}

function plan(): PlannedMove[] {
  resetConfigCache();
  const config = loadConfig();
  const moves: PlannedMove[] = [];
  for (const entry of bundlesToSourceEntries(config) ?? []) {
    if (entry.type !== "git") continue;
    const to = bundleCheckoutDir(entry.name);
    let legacy: ReturnType<typeof gitBundleCheckout>;
    try {
      legacy = fs.existsSync(to) ? undefined : gitBundleCheckout(entry);
    } catch (err) {
      warn(`Git bundle "${entry.name}" is left as it is: ${toErrorMessage(err)}`);
      continue;
    }
    if (!legacy) continue;
    const top = findGitRepoRoot(legacy.repoDir, getCacheDir());
    const root = config.bundles?.[entry.name]?.root;
    moves.push({
      bundleId: entry.name,
      action: top ? "move" : "clone",
      from: top ?? legacy.contentRoot,
      to,
      contentDir: path
        .relative(top ?? legacy.contentRoot, legacy.contentRoot)
        .split(path.sep)
        .join("/"),
      ...(root ? { root } : {}),
      entry,
    });
  }
  return moves;
}

function summarize(moves: BundleCheckoutMove[]): BundleCheckoutsSummary {
  const done = moves.filter((move) => move.outcome === "done").length;
  const applied = moves.some((move) => move.outcome !== undefined);
  const message = applied
    ? `git bundle checkouts: ${done} of ${moves.length} brought to $DATA/bundles`
    : `git bundle checkouts: ${moves.length} to bring to $DATA/bundles`;
  return {
    schemaVersion: 1,
    changed: moves.length,
    bundles: moves.map(({ bundleId, action, from, to, outcome }) => ({
      bundleId,
      action,
      from,
      to,
      ...(outcome ? { outcome } : {}),
    })),
    message,
  };
}

/** Read-only: the git bundles `apply` would bring to `$DATA/bundles`. */
export function inspectBundleCheckoutsMigration(): BundleCheckoutsMigrationStatus {
  const moves = plan();
  return { schemaVersion: 1, status: moves.length > 0 ? "ready" : "current", bundleCheckouts: summarize(moves) };
}

/** Bring each git bundle's checkout to `$DATA/bundles/<name>` under the asset-mutation lease, then reindex. */
export async function applyBundleCheckoutsMigration(): Promise<BundleCheckoutsMigrationStatus> {
  const moves = plan();
  if (moves.length === 0) return inspectBundleCheckoutsMigration();
  await withAssetMutationLease("migrate-bundle-checkouts", async () => {
    for (const move of moves) {
      try {
        await bringCheckout(move);
        move.outcome = "done";
      } catch (error) {
        move.outcome = { failed: error instanceof Error ? error.message : String(error) };
      }
    }
  });
  if (moves.some((move) => move.outcome === "done")) await buildIndex({ stashDir: resolveStashDir() });
  const blockers = moves.flatMap((move) =>
    typeof move.outcome === "object"
      ? [`git bundle "${move.bundleId}" was not brought to ${move.to}: ${move.outcome.failed}`]
      : [],
  );
  return {
    schemaVersion: 1,
    status: blockers.length > 0 ? "blocked" : "current",
    ...(blockers.length > 0 ? { blockers } : {}),
    bundleCheckouts: summarize(moves),
  };
}

async function bringCheckout(move: PlannedMove): Promise<void> {
  if (move.action === "move") {
    fs.mkdirSync(path.dirname(move.to), { recursive: true });
    moveCheckout(move.from, move.to);
  } else {
    cloneBundle(move.entry);
  }
  const contentDir =
    move.action === "move"
      ? move.contentDir
      : path.relative(move.to, detectStashRoot(move.to)).split(path.sep).join("/");
  const root = [contentDir, move.root ?? ""].filter(Boolean).join("/");
  if (root !== (move.root ?? "")) {
    mutateConfig((current) => ({
      ...current,
      bundles: { ...current.bundles, [move.bundleId]: { ...current.bundles![move.bundleId]!, root } },
    }));
  }
  await removeLockEntry(move.bundleId);
}

/**
 * Rename a checkout into place. Where the cache and data directories are different mounts the rename fails with
 * EXDEV: the checkout, `.git` included, is copied instead, checked to be a git work tree at the same HEAD, and only
 * then removed from the cache. A copy that fails is removed, leaving the cache checkout as it was for the next run.
 */
function moveCheckout(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
  }
  try {
    fs.cpSync(from, to, {
      recursive: true,
      errorOnExist: true,
      force: false,
      preserveTimestamps: true,
      verbatimSymlinks: true,
    });
    const head = readOptionalHead(from);
    if (!head || findGitRepoRoot(to) !== to || readOptionalHead(to) !== head)
      throw new Error(`the copy of ${from} at ${to} is not a git work tree at HEAD ${head ?? "(none)"}`);
  } catch (error) {
    fs.rmSync(to, { recursive: true, force: true });
    throw error;
  }
  fs.rmSync(from, { recursive: true, force: true });
}
