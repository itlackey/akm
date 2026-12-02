// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Npm-source stash provider.
 *
 * `syncNpmRef` resolves the npm package tarball, downloads it, verifies its
 * integrity, extracts it securely (via `extractTarGzSecure`), and detects the
 * stash root inside the package. Cache hits short-circuit the fetch.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SourceConfigEntry } from "../../core/config/config";
import { ConfigError, UsageError } from "../../core/errors";
import { getRegistryCacheDir } from "../../core/paths";
import { parseRegistryRef, resolveRegistryArtifact } from "../../registry/resolve";
import type { ParsedNpmRef } from "../../registry/types";
import type { SourceProvider } from "../provider";
import { replaceDirectory } from "./git-install";
import type { SourceLockData, SyncOptions } from "./install-types";
import { buildInstallCacheDir, computeFileHash, detectStashRoot, downloadArchive, isDirectory } from "./provider-utils";
import { extractTarGzSecure, verifyArchiveIntegrity } from "./tar-utils";

/**
 * NPM source provider. It has no `sync()`: an npm bundle is installed and
 * refreshed only by `akm bundle add` and `akm bundle update`, through
 * `syncNpmRef` below, which returns the {@link SourceLockData} the lockfile
 * records.
 */
class NpmSourceProvider implements SourceProvider {
  readonly kind = "npm" as const;
  readonly name: string;

  constructor(config: SourceConfigEntry) {
    this.name = config.name ?? config.url ?? "npm";
  }

  /** A recorded npm package has no directory of its own: its extracted content is the lock's `localRoot`. */
  path(): string {
    throw new ConfigError(
      `npm source "${this.name}" has no resolved content path — run \`akm bundle update\` to sync it before indexing.`,
    );
  }
}

/**
 * Fetch and extract an npm tarball, returning a populated `SourceLockData`.
 *
 * Materializes npm sources by:
 *   - resolving the artifact URL and integrity from the npm registry
 *   - reuse cached extraction when present
 *   - download, verify, extract securely, then detect the stash root
 */
export async function syncNpmRef(ref: string, options?: SyncOptions): Promise<SourceLockData> {
  const parsed = parseRegistryRef(ref);
  if (parsed.source !== "npm") {
    throw new UsageError(`syncNpmRef requires an npm: ref, got "${ref}"`);
  }
  return doSyncNpm(parsed, options);
}

async function doSyncNpm(parsed: ParsedNpmRef, options?: SyncOptions): Promise<SourceLockData> {
  const resolved = await resolveRegistryArtifact(parsed);
  const syncedAt = new Date().toISOString();
  const cacheDir = buildInstallCacheDir(
    getRegistryCacheDir(),
    resolved.source,
    resolved.id,
    resolved.resolvedVersion ?? resolved.resolvedRevision,
  );
  const archivePath = path.join(cacheDir, "artifact.tar.gz");
  const extractedDir = path.join(cacheDir, "extracted");

  // Cache hit: extracted dir already valid → reuse it
  if (!options?.force && isDirectory(extractedDir)) {
    try {
      const cachedStashRoot = detectStashRoot(extractedDir);
      if (cachedStashRoot) {
        const integrity = fs.existsSync(archivePath) ? await computeFileHash(archivePath) : undefined;
        return {
          id: resolved.id,
          source: resolved.source,
          ref: resolved.ref,
          artifactUrl: resolved.artifactUrl,
          resolvedVersion: resolved.resolvedVersion,
          resolvedRevision: resolved.resolvedRevision,
          contentDir: cachedStashRoot,
          cacheDir,
          extractedDir,
          integrity,
          writable: options?.writable,
          syncedAt,
        };
      }
    } catch {
      // Cache invalid, re-download
    }
  }

  // Downloaded into a sibling and swapped in whole: a failed (re-)download leaves the cache as it was.
  const fetchDir = `${cacheDir}.fetch-${randomBytes(4).toString("hex")}`;
  fs.mkdirSync(fetchDir, { recursive: true });

  let integrity: string;
  let stashRoot: string;
  try {
    const fetchedArchive = path.join(fetchDir, "artifact.tar.gz");
    await downloadArchive(resolved.artifactUrl, fetchedArchive);
    verifyArchiveIntegrity(fetchedArchive, resolved.resolvedRevision, resolved.source);
    integrity = await computeFileHash(fetchedArchive);
    extractTarGzSecure(fetchedArchive, path.join(fetchDir, "extracted"));

    const detectedStashRoot = detectStashRoot(path.join(fetchDir, "extracted"));
    if (!detectedStashRoot) {
      throw new UsageError(`Unable to detect a stash root in extracted npm package: ${resolved.ref}`);
    }
    replaceDirectory(fetchDir, cacheDir);
    stashRoot = path.join(cacheDir, path.relative(fetchDir, detectedStashRoot));
  } catch (err) {
    try {
      fs.rmSync(fetchDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
    throw err;
  }

  return {
    id: resolved.id,
    source: resolved.source,
    ref: resolved.ref,
    artifactUrl: resolved.artifactUrl,
    resolvedVersion: resolved.resolvedVersion,
    resolvedRevision: resolved.resolvedRevision,
    contentDir: stashRoot,
    cacheDir,
    extractedDir,
    integrity,
    writable: options?.writable,
    syncedAt,
  };
}

export { NpmSourceProvider };
