// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** A git bundle's address: its repository URL, and the branch, tag or commit when one is named. */
export interface GitLocator {
  readonly url: string;
  readonly ref?: string;
}

const GITHUB = "https://github.com/";

/**
 * Read a stored `bundles.<name>.git` value. Three spellings are stored: `github:<owner>/<repo>#<ref>`, GitHub's web
 * URL `https://github.com/<owner>/<repo>/tree/<ref>`, and `<url>#<ref>` on any host. A `git+` prefix is dropped.
 */
export function parseGitLocator(value: string): GitLocator {
  const raw = value.startsWith("git+") ? value.slice("git+".length) : value;
  const hash = raw.indexOf("#");
  const base = hash < 0 ? raw : raw.slice(0, hash);
  const ref = hash < 0 ? undefined : raw.slice(hash + 1) || undefined;
  if (base.startsWith("github:")) {
    return withRef(`${GITHUB}${base.slice("github:".length).replace(/\.git$/i, "")}`, ref);
  }
  const tree =
    ref === undefined && base.startsWith(GITHUB)
      ? /^([^/]+\/[^/]+)\/tree\/(.+)$/.exec(base.slice(GITHUB.length))
      : null;
  return tree ? withRef(`${GITHUB}${tree[1]}`, tree[2]) : withRef(base, ref);
}

/** The spelling akm stores for `locator`: GitHub's web URL for a github.com repository, `<url>#<ref>` elsewhere. */
export function formatGitLocator(locator: GitLocator): string {
  if (!locator.ref) return locator.url;
  return locator.url.startsWith(GITHUB) ? `${locator.url}/tree/${locator.ref}` : `${locator.url}#${locator.ref}`;
}

function withRef(url: string, ref: string | undefined): GitLocator {
  return ref ? { url, ref } : { url };
}
