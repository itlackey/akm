// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * AKM Desktop's words for what akm says to a terminal: the one place that turns an error or a tip into a sentence for a
 * person and, where there is one, the place to go next. akm's own text stands under it, quietly. A message that is
 * not here is shown as akm wrote it.
 */
export type Said = {
  message: string;
  /** What the person typed that is wrong, so that a form can say it at that field: "location", "name" or a setting's key. */
  about?: string;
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

const notALocation = {
  about: "location",
  message: "This is not a folder, a Git address, an npm package or a website.",
};
/** What a setting takes, from akm's reason for refusing a value. */
function valueWanted(why: string): string {
  const [, limit, number] = /expected number to be ([<>]=?)(-?[\d.]+)/.exec(why) ?? [];
  if (limit === ">=") return `Enter ${number} or more.`;
  if (limit === "<=") return `Enter ${number} or less.`;
  if (limit) return `Enter a number ${limit === ">" ? "above" : "below"} ${number}.`;
  if (/expected (a )?number/.test(why)) return "Enter a number.";
  if (/expected int/.test(why)) return "Enter a whole number.";
  return "akm does not accept this value.";
}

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
  UNSAFE_STASH_DIR: { about: "location", message: "akm cannot use this folder. Enter one inside your home folder." },
  REGISTRY_UNREACHABLE: { message: "The registry did not answer. Check your network." },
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
const byText: Array<[RegExp, Said | ((found: RegExpExecArray) => Said)]> = [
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
  [/^Local path not found: (.+)/, ([, folder]) => ({ about: "location", message: `There is no folder at ${folder}.` })],
  [/^dir must be an absolute path/, { about: "location", message: "Enter the whole path of the folder." }],
  [/^Local add path must be a directory/, { about: "location", message: "This is a file. Enter a folder." }],
  [
    /^(Invalid (npm|GitHub|git|registry) |Unsupported repository URL|Git provider URL (is not valid|must point to))/,
    notALocation,
  ],
  [
    /^Bundle name "([^"]+)" already exists/,
    ([, name]) => ({ about: "name", message: `A bundle called “${name}” already exists.` }),
  ],
  [/^Failed to clone .*'git' is not installed/, { message: "Git is not installed on this computer." }],
  [
    /^Failed to clone .*repository not found/i,
    { message: "No repository was found at this address, or it is private." },
  ],
  [/^Failed to clone .*branch\/tag does not exist/, { message: "The repository does not have this branch or tag." }],
  [/^Failed to clone /, { message: "The repository could not be downloaded. Check the address and your network." }],
  // Said after a move or a rename, whose file akm could not pair with the asset it was.
  [
    /^\[index\] (could not carry over the history|\d+ moved file\(s\) not paired)/,
    { message: "Its history stays with the old name." },
  ],
  // Why commits stay here, from `akm sync` ("not pushed: …") and from a push alone ("git push failed: …").
  [
    /^not pushed: (.+) is not on origin/,
    ([, branch]) => ({ message: `origin has no branch “${branch}” yet. Try again creates it.` }),
  ],
  [
    /git push failed: .*(fetch first|non-fast-forward)/,
    { message: "origin has newer commits. Try again gets them first, then pushes." },
  ],
  [
    /merging the upstream conflicts in (.+); the branch was left/,
    ([, files]) => ({ message: `Newer commits on origin conflict with yours in ${files}. Merge them with Git.` }),
  ],
  [
    /(could not fetch origin|git push failed: )[\s\S]*(denied|error: 40[13]|Authentication failed|could not read (Username|Password))/,
    { message: "origin refused access. Check how Git signs in on this computer." },
  ],
  [
    /could not fetch origin|git push failed: ([\s\S]*fatal: |unknown error)/,
    { message: "origin could not be reached." },
  ],
  [/^(not pushed|git push failed): /, { message: "Git could not push the commits." }],
  [/^Invalid value for ([\w.-]+):([\s\S]+)/, ([, about, why = ""]) => ({ about, message: valueWanted(why) })],
  // akm's check of a text, beside the editor.
  [/^missing ref: (\S+) \(.*moved to (\S+)\)$/, ([, ref, now]) => ({ message: `${ref} is now ${now}.` })],
  [/^missing ref: (\S+)/, ([, ref]) => ({ message: `There is no asset ${ref}.` })],
  [/^akm returned an invalid/, { message: "AKM Desktop gave an answer that could not be read." }],
];

/** What to show for a failure, or for a text akm returned. */
export function explain(error: unknown): Said {
  const original = error instanceof Error ? error.message : String(error ?? "");
  const code =
    error !== null && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
  if (byCode[code]) return { ...byCode[code], original };
  for (const [text, said] of byText) {
    const found = text.exec(original);
    if (found) return { ...(typeof said === "function" ? said(found) : said), original };
  }
  return { message: original || "No reason was given." };
}
