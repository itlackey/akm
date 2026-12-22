// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Leaf git locator parsing and the legacy mirror's cache path, shared by the checkout finder and the git operations.
 * Keep it free of config, providers and adapters, so low-level source resolution can import it.
 */

import { createHash } from "node:crypto";
import path from "node:path";
import { ConfigError, UsageError } from "../core/errors";
import { getRegistryIndexCacheDir } from "../core/paths";
import { redactUrlCredentials } from "../core/redaction";
import { sanitizeString } from "../core/sanitize-string";

export interface ParsedRepoUrl {
  cloneUrl: string;
  ref: string | null;
  canonicalUrl: string;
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
    throw new ConfigError(`Git provider URL is not valid: "${redactUrlCredentials(rawUrl)}"`);
  }

  // GitHub web URLs: extract a clean clone URL and optional ref from #<ref> or /tree/<ref>
  if (parsed.hostname === "github.com" && parsed.protocol === "https:") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) {
      throw new ConfigError(`Git provider URL must point to a repository, got "${redactUrlCredentials(rawUrl)}"`);
    }

    const owner = sanitizeString(segments[0]);
    const repo = sanitizeString(segments[1]!.replace(/\.git$/i, ""));

    if (!owner || !repo || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new ConfigError(`Unsupported repository URL: "${redactUrlCredentials(rawUrl)}"`);
    }

    // A `#<ref>` wins over `/tree/<ref>`; the registry parser reads a pasted address the same way.
    let rawRef = "";
    try {
      rawRef = parsed.hash
        ? decodeURIComponent(parsed.hash.slice(1))
        : segments[2] === "tree" && segments.length >= 4
          ? segments.slice(3).join("/")
          : "";
    } catch {
      throw new ConfigError(`Git provider URL has an unusable ref: "${redactUrlCredentials(rawUrl)}"`);
    }
    let ref: string | null = null;
    if (rawRef) {
      ref = sanitizeString(rawRef, 255);
      if (!ref || !isUsableRef(ref)) {
        throw new ConfigError(
          `Git provider URL has an unusable ref "${rawRef}": "${redactUrlCredentials(rawUrl)}"`,
          "INVALID_CONFIG_FILE",
          "A ref is a branch, tag or full commit hash of letters, digits and . _ - / @ +, not starting with '-' and with no '..'.",
        );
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

/** A ref git takes as a branch, tag or commit and never as an option: no whitespace, `~^:?*[\`, `..` or `@{`. */
function isUsableRef(ref: string): boolean {
  return /^[A-Za-z0-9._/@+-]+$/.test(ref) && !ref.startsWith("-") && !ref.includes("..");
}

/** A non-GitHub locator's `#<ref>` suffix (`akm bundle add git+<url>#<ref>` stores it so): git cannot clone it as part of the URL. */
function withRef(rawUrl: string): { cloneUrl: string; ref: string | null } {
  const hash = rawUrl.indexOf("#");
  if (hash < 0) return { cloneUrl: rawUrl, ref: null };
  return { cloneUrl: rawUrl.slice(0, hash), ref: rawUrl.slice(hash + 1) || null };
}

/**
 * Validate that a URL is safe to pass to git.
 * Allowlists https:, http:, ssh:, git: schemes and git@ SSH shorthand.
 * Rejects git protocol helpers (ext::, fd::) that can execute arbitrary commands.
 */
export function validateGitUrl(url: string): void {
  // git@ SSH shorthand: git@host:path
  if (/^git@[^:]+:.+$/.test(url)) return;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UsageError(`Invalid git URL: ${redactUrlCredentials(url)}`);
  }

  const allowed = ["https:", "http:", "ssh:", "git:"];
  if (!allowed.includes(parsed.protocol)) {
    throw new UsageError(
      `Unsafe git URL scheme "${parsed.protocol}" in "${redactUrlCredentials(url)}". Allowed: https, http, ssh, git, git@host:path`,
    );
  }
}
