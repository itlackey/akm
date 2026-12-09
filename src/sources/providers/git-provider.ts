// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";
import path from "node:path";
import type { SourceConfigEntry } from "../../core/config/config";
import { ConfigError, UsageError } from "../../core/errors";
import { getRegistryIndexCacheDir } from "../../core/paths";
import { validateGitUrl } from "../../registry/resolve";
import type { SourceProvider } from "../provider";
import { gitBundleCheckout } from "./git-checkout";
import { sanitizeString } from "./provider-utils";

export interface ParsedRepoUrl {
  cloneUrl: string;
  ref: string | null;
  canonicalUrl: string;
}

/**
 * Git source provider: where a configured git bundle's checkout is ({@link gitBundleCheckout}). It never clones or
 * fetches: `akm bundle add`, `akm bundle update` and `akm setup` do.
 */
export class GitSourceProvider implements SourceProvider {
  readonly kind = "git" as const;
  readonly name: string;
  readonly #config: SourceConfigEntry;

  constructor(config: SourceConfigEntry) {
    this.#config = config;
    this.name = config.name ?? "git";
  }

  path(): string {
    const checkout = gitBundleCheckout(this.#config);
    if (!checkout) {
      throw new ConfigError(`Git bundle "${this.name}" has no checkout; run \`akm bundle update ${this.name}\`.`);
    }
    return checkout.contentRoot;
  }
}

/** TODO(0.11:reader-conversions): the mirror an older akm cloned a lockless git bundle into, keyed by its URL. */
export function getCachePaths(repoUrl: string): { rootDir: string; repoDir: string } {
  const key = createHash("sha256").update(repoUrl).digest("hex").slice(0, 16);
  const rootDir = path.join(getRegistryIndexCacheDir(), `git-${key}`);
  return { rootDir, repoDir: path.join(rootDir, "repo") };
}

export function parseGitRepoUrl(rawUrl: string): ParsedRepoUrl {
  if (!rawUrl) {
    throw new ConfigError("Git provider requires a repository URL");
  }

  // SSH shorthand: git@host:path — valid as-is, delegated to system git credentials
  if (/^git@[^:]+:.+$/.test(rawUrl)) {
    return { ...withRef(rawUrl), canonicalUrl: rawUrl };
  }

  // Validate URL scheme is safe before parsing
  try {
    validateGitUrl(rawUrl);
  } catch (err) {
    if (err instanceof UsageError) throw new ConfigError(err.message);
    throw err;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigError(`Git provider URL is not valid: "${rawUrl}"`);
  }

  // GitHub web URLs: extract a clean clone URL and optional branch from /tree/<ref>
  if (parsed.hostname === "github.com" && parsed.protocol === "https:") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) {
      throw new ConfigError(`Git provider URL must point to a repository, got "${rawUrl}"`);
    }

    const owner = sanitizeString(segments[0]);
    const repo = sanitizeString(segments[1]!.replace(/\.git$/i, ""));

    if (!owner || !repo || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new ConfigError(`Unsupported repository URL: "${rawUrl}"`);
    }

    let ref: string | null = null;
    if (segments[2] === "tree" && segments.length >= 4) {
      const rawRef = sanitizeString(segments.slice(3).join("/"), 255);
      if (rawRef && !rawRef.includes("..") && /^[A-Za-z0-9._/-]+$/.test(rawRef)) {
        ref = rawRef;
      }
    }

    const cloneUrl = `https://github.com/${owner}/${repo}`;
    const canonicalUrl = ref ? `${cloneUrl}/tree/${ref}` : cloneUrl;
    return { cloneUrl, ref, canonicalUrl };
  }

  // Any other valid git URL: use as-is for cloning, but strip embedded credentials
  // from canonicalUrl so secrets don't leak into cache keys or warning messages.
  let canonicalUrl = rawUrl;
  try {
    const u = new URL(rawUrl);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    canonicalUrl = u.toString();
  } catch {
    // URL failed to parse — fall back to raw (validateGitUrl already accepted it)
  }
  return { ...withRef(rawUrl), canonicalUrl };
}

/** A non-GitHub locator's `#<ref>` suffix (`akm bundle add git+<url>#<ref>` stores it so): git cannot clone it as part of the URL. */
function withRef(rawUrl: string): { cloneUrl: string; ref: string | null } {
  const hash = rawUrl.indexOf("#");
  if (hash < 0) return { cloneUrl: rawUrl, ref: null };
  return { cloneUrl: rawUrl.slice(0, hash), ref: rawUrl.slice(hash + 1) || null };
}
