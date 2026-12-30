// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Database } from "../storage/database";
import { getMeta, setMeta } from "../storage/repositories/index-meta-repository";

/**
 * How this akm files a file that did not change, counted up when a release files one differently. 1 (0.10.261214): a
 * note in a nested `skills` folder has its own ref, every file under `secrets/` is a secret, and Markdown is read by
 * a parser with the links in its text.
 *
 * An incremental index leaves an unchanged directory alone, so the count is no part of a directory's freshness: an
 * older akm that shares the index would scan every directory again, and this akm after it. A full build records the
 * count, and the `indexFiling` migration step rebuilds an index that records a lower one.
 */
export const INDEX_FILING = 1;

const INDEX_FILING_META = "filing";

/** Whether the index was last built in full by an akm that files as this one does. */
export function isFiledAsNow(db: Database): boolean {
  return Number(getMeta(db, INDEX_FILING_META) ?? 0) >= INDEX_FILING;
}

/** Record that a full build by this akm filed every row. */
export function recordFiling(db: Database): void {
  setMeta(db, INDEX_FILING_META, String(INDEX_FILING));
}
