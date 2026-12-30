// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Raise when a release gives a file that did not change another row: another type or ref, other search text, more
 * fields. The next `akm index` then reads every directory again, once. It covers directories only: a store (a keyring,
 * a vault) has no directory, and is listed whole at every index.
 * 1 (0.10.261214): a note in a nested `skills` folder has its own ref, every file under `secrets/` is a secret, and
 * Markdown is read by a parser with the links in its text.
 */
export const INDEX_CONTENT_VERSION = 1;

/**
 * What this akm records as having filed a directory of a bundle of `bundleVariant`, before the stat of a file that
 * describes the directory (`directoryVariant`, indexer/passes/dir-staleness.ts).
 */
export function filingVariant(bundleVariant: string): string {
  return `${bundleVariant}+index${INDEX_CONTENT_VERSION}`;
}

/** Whether `indexVariant`, a directory's, is one this akm writes for a bundle of `bundleVariant`. */
export function filedByThisAkm(indexVariant: string, bundleVariant: string): boolean {
  const own = filingVariant(bundleVariant);
  return indexVariant === own || indexVariant.startsWith(`${own}+`);
}
