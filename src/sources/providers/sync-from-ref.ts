// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Materialize an install ref through the matching source implementation.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UsageError } from "../../core/errors";
import { parseRegistryRef } from "../../registry/resolve";
import type { ParsedGithubRef, ParsedGitRef, ParsedLocalRef } from "../../registry/types";
import { cloneRepository } from "./git-checkout";
import type { SourceLockData, SyncOptions } from "./install-types";
import { detectStashRoot } from "./provider-utils";

export async function syncFromRef(ref: string, options?: SyncOptions): Promise<SourceLockData> {
  const parsed = parseRegistryRef(ref);
  if (parsed.source === "local") {
    return syncLocalRef(parsed, options);
  }
  if (parsed.source === "npm") {
    const { syncNpmRef } = await import("./npm");
    return syncNpmRef(ref, options);
  }
  if (parsed.source === "git" || parsed.source === "github") {
    return cloneToTemp(parsed);
  }
  throw new UsageError(`No syncable provider for ref: ${ref}`);
}

/**
 * A git ref that is no configured bundle (`akm import <repo>//<asset>`): cloned into a new temporary directory, its
 * `cacheDir`, which the caller removes when it is done. A failed clone removes it here. A git bundle lives in
 * `$DATA/bundles` (`cloneBundle`).
 */
function cloneToTemp(parsed: ParsedGitRef | ParsedGithubRef): SourceLockData {
  const url = parsed.source === "git" ? parsed.url : `https://github.com/${parsed.owner}/${parsed.repo}.git`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "akm-import-"));
  const dir = path.join(tmp, "repo");
  try {
    cloneRepository(url, parsed.requestedRef ?? null, dir);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  return {
    id: parsed.id,
    source: parsed.source,
    ref: parsed.ref,
    artifactUrl: url,
    contentDir: detectStashRoot(dir),
    cacheDir: tmp,
    extractedDir: dir,
    syncedAt: new Date().toISOString(),
  };
}

function syncLocalRef(parsed: ParsedLocalRef, options?: SyncOptions): SourceLockData {
  const stashRoot = detectStashRoot(parsed.sourcePath);
  const syncedAt = new Date().toISOString();
  return {
    id: parsed.id,
    source: "local",
    ref: parsed.ref,
    artifactUrl: parsed.sourcePath,
    contentDir: stashRoot,
    cacheDir: parsed.sourcePath,
    extractedDir: parsed.sourcePath,
    writable: options?.writable,
    syncedAt,
  };
}
