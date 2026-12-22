// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Barrel for the git source provider, split by responsibility:
//   - git-provider.ts — the SourceProvider, repo-URL parsing
//   - git-install.ts  — the local-work guard and clone-failure messages
//   - git-policy.ts   — which repository a bundle is, and sync: commit then publish
//   - git-stash.ts    — the exact-path commit
//
// Re-exported here so every consumer (and every `spyOn(gitProvider, …)` test)
// keeps importing from a single module namespace.

export { isGitBackedStash, listGitChangedPaths } from "../../core/git-path-safety";
export { runGit } from "../../core/git-run";
export { classifyCloneFailure } from "./git-install";
export { type GitTarget, gitTargetAt, gitTargetOf, type SyncBundleResult, syncBundle } from "./git-policy";
export {
  GitSourceProvider,
  getCachePaths,
  type ParsedRepoUrl,
  parseGitRepoUrl,
} from "./git-provider";
export { GitStashPushError } from "./git-pull";
export {
  _setGitExactCommitHookForTests,
  commitBundle,
  type GitExactCommitPoint,
  listIgnoredExactPaths,
} from "./git-stash";
