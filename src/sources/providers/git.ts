// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Barrel for the git source provider, split by responsibility:
//   - git-provider.ts — the SourceProvider, repo-URL parsing
//   - git-install.ts  — the local-work guard and clone-failure messages
//   - git-stash.ts     — stash save/commit/push
//
// Re-exported here so every consumer (and every `spyOn(gitProvider, …)` test)
// keeps importing from a single module namespace.

export { isGitBackedStash, listGitChangedPaths } from "../../core/git-path-safety";
export { runGit } from "../../core/git-run";
export { classifyCloneFailure } from "./git-install";
export {
  GitSourceProvider,
  getCachePaths,
  type ParsedRepoUrl,
  parseGitRepoUrl,
} from "./git-provider";
export {
  _setGitExactCommitHookForTests,
  type GitExactCommitPoint,
  GitStashPushError,
  listIgnoredExactPaths,
  publishBundle,
  type SaveGitStashResult,
  saveGitStash,
} from "./git-stash";
