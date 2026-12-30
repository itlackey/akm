// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `bundle-checkouts` for `akm doctor`: the git checkouts bare `akm sync` covers (every git bundle, the primary bundle,
 * and each path bundle marked `writable: true`) holding work that is on this machine only, or a state akm's pull
 * refuses: a git bundle on another branch than the one it follows, commits origin does not have, files not committed
 * in a bundle with a remote to push to, a merge or rebase in progress. Reads git only; it fetches nothing.
 */

import { toErrorMessage } from "../../core/common";
import { type AkmConfig, getSources, loadConfig } from "../../core/config/config";
import { ConfigError } from "../../core/errors";
import { findGitRepoRoot, isGitBackedStash, operationInProgress } from "../../core/git-path-safety";
import { getCacheDir } from "../../core/paths";
import { parseGitRepoUrl } from "../../sources/git-url";
import { gitBundleCheckout } from "../../sources/providers/entry-content";
import { followedBranch } from "../../sources/providers/git-pull";
import { readBundleGitStatus } from "../../sources/providers/git-read";
import type { HealthCheckResult } from "./types";

export async function collectBundleCheckoutsCheck(
  readConfig: () => AkmConfig = loadConfig,
): Promise<HealthCheckResult> {
  const base = { name: "bundle-checkouts", kind: "deterministic", confidence: "high" } as const;
  let config: AkmConfig;
  try {
    config = readConfig();
  } catch (error) {
    return {
      ...base,
      status: "unknown",
      reason: "blocked",
      message: `The config could not be read, so the bundles' checkouts were not checked: ${toErrorMessage(error)}`,
    };
  }
  let unreadable = 0;
  const read = async (bundle: ReturnType<typeof getSources>[number]): Promise<string[]> => {
    if (bundle.enabled === false) return [];
    const { name } = bundle;
    const git = bundle.type === "git";
    if (git) {
      try {
        parseGitRepoUrl(bundle.url ?? "");
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        unreadable++;
        return [`${name}: its git address cannot be read (${toErrorMessage(error)})`];
      }
    }
    const covered = git || name === config.defaultBundle || (bundle.type === "filesystem" && bundle.writable === true);
    // A git bundle's checkout can sit below its repository's top level (a legacy lock row); a path bundle counts only
    // where its own directory is the repository, since one inside a larger repository is not what sync commits.
    const dir = git ? gitBundleCheckout(bundle)?.repoDir : bundle.type === "filesystem" ? bundle.path : undefined;
    const repoDir = covered && dir ? (git ? findGitRepoRoot(dir, getCacheDir()) : dir) : undefined;
    if (!repoDir || !isGitBackedStash(repoDir)) return [];
    const found: string[] = [];
    const operation = operationInProgress(repoDir);
    if (operation) found.push(`${name}: ${operation}`);
    const status = await readBundleGitStatus(repoDir);
    const follows = git ? followedBranch({ repoDir, ref: parseGitRepoUrl(bundle.url ?? "").ref }) : undefined;
    if (follows && status?.branch && status.branch !== follows) {
      found.push(`${name}: on branch ${status.branch}, but the bundle follows ${follows}`);
    }
    if (status?.ahead) found.push(`${name}: ${status.ahead} commit(s) not on ${status.upstream}`);
    if (status?.upstream && status.uncommitted) found.push(`${name}: ${status.uncommitted} file(s) not committed`);
    return found;
  };
  // Each checkout is another repository: git reads them at the same time.
  const findings = (await Promise.all(getSources(config).map(read))).flat();
  if (findings.length === 0) {
    return {
      ...base,
      status: "pass",
      message: "Every bundle checkout akm syncs is on its branch, with its work on origin.",
    };
  }
  // `akm sync` names what blocks a checkout, not an address it cannot read.
  const advice = findings.length > unreadable ? " Run `akm sync`; it names what blocks a bundle." : "";
  return {
    ...base,
    status: "warn",
    message: `${findings.length} bundle checkout finding(s): ${findings.join("; ")}.${advice}`,
    evidence: { findings },
  };
}
