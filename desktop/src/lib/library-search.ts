// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The filters under "More filters": who made an asset, as akm records it. */
export const SCOPES = [
  { key: "scope_user", label: "Made by user" },
  { key: "scope_agent", label: "Made by agent" },
  { key: "scope_run", label: "Made in run" },
  { key: "scope_channel", label: "Made in channel" },
];
/** The address also names a project when the search was opened from one: only what that project reads is searched. */
export const FILTERS = ["project", "bundle", "type", "belief", ...SCOPES.map((scope) => scope.key)];
/** "Show more" adds this many to what the search asks for, and akm answers with at most `SEARCH_MAX`. */
export const SEARCH_STEP = 50;
export const SEARCH_MAX = 200;

/** What akm is asked for the search in an address. */
export function searchQuery(address: Pick<URLSearchParams, "get">): Record<string, string> {
  const asked: Record<string, string> = { belief: "current", limit: String(SEARCH_STEP) };
  for (const name of ["q", "limit", ...FILTERS]) {
    const value = address.get(name);
    if (value) asked[name] = value;
  }
  return asked;
}
