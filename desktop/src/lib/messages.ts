// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * AKM Desktop's words for what akm says to a terminal: the one place that turns an error or a tip into a sentence for a
 * person and, where there is one, the place to go next. akm's own text goes under "Technical details". A message that is
 * not here is shown as akm wrote it.
 */
export type Said = {
  message: string;
  /** Where the next step is, and the words of the link to it. */
  href?: string;
  action?: string;
  /** akm's own text, when `message` stands in for it. */
  original?: string;
};

const setUp = { message: "There is no library yet.", href: "/setup", action: "Set up your library" };
const noIndex = {
  message: "The library has no search index yet.",
  href: "/settings/bundles",
  action: "Open Bundles",
};
const busy = { message: "akm is busy with another run. Try again in a moment." };

const byCode: Record<string, Said> = {
  STASH_DIR_NOT_FOUND: setUp,
  INDEX_DB_CONTENDED: busy,
  STATE_DB_CONTENDED: busy,
  RUN_LEASE_HELD: busy,
  LLM_NOT_CONFIGURED: {
    message: "This needs a model, and no connection is set up.",
    href: "/settings/connections",
    action: "Open Connections",
  },
  AGENT_NOT_CONFIGURED: {
    message: "This needs an agent, and none is set up.",
    href: "/settings/connections",
    action: "Open Connections",
  },
  ASSET_CONTENT_CHANGED: { message: "This asset was changed somewhere else after you opened it." },
  PROPOSAL_STALE: {
    message: "The asset was changed after this change was suggested. Edit the asset, or reject the change.",
  },
  PROPOSAL_NOT_FOUND: {
    message: "This change no longer exists.",
    href: "/review",
    action: "All suggested changes",
  },
  PROPOSAL_NOT_PENDING: { message: "This suggested change was already decided." },
};
const byText: Array<[RegExp, Said]> = [
  [
    /^Stash asset not found for ref/,
    {
      message: "This asset no longer exists. It may have been renamed or archived.",
      href: "/library/search",
      action: "Search the library",
    },
  ],
  [
    /^asset content changed after proposal \S+ was accepted/,
    { message: "The asset was changed again after this change was accepted. Reverting would lose the newer text." },
  ],
  [/^No matching stash assets/, { message: "No assets match. Try other words." }],
  [/no search index for this library/i, noIndex],
  [/^(akm has no state database yet|The state database is absent)/, { message: "akm has not recorded anything yet." }],
  [
    /state database (needs a migration|is behind on migrations)/i,
    {
      message: "akm's records are from an older version and need an update first.",
      href: "/settings/software",
      action: "Open Software",
    },
  ],
  [/^(Failed to fetch|NetworkError|Load failed|fetch failed)/, { message: "AKM Desktop did not answer." }],
  [/^Bundle \S+ is read-only: akm does not write to it/, { message: "This bundle is read only." }],
  [
    /^An asset is retired, not deleted/,
    { message: "An asset is archived and not deleted, so that you can restore it from Review." },
  ],
  [/^akm returned an invalid/, { message: "AKM Desktop gave an answer that could not be read." }],
];

/** What to show for a failure, or for a text akm returned. */
export function explain(error: unknown): Said {
  const original = error instanceof Error ? error.message : String(error ?? "");
  const code =
    error !== null && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
  const said = byCode[code] ?? byText.find(([text]) => text.test(original))?.[1];
  return said ? { ...said, original } : { message: original || "No reason was given." };
}
