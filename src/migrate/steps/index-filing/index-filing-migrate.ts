// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `indexFiling` step: an older akm filed some files differently from this one (`INDEX_FILING` lists how), and the
 * next incremental `akm index` keeps those rows, because the files did not change. This step rebuilds, once, an
 * index that no full build by an akm that files as this one has written. The build records it only when it scanned
 * every source, as it records `builtAt`: until then the step stays `ready`.
 */

import { resolveStashDir } from "../../../core/common";
import { buildIndex } from "../../../indexer/index-build";
import { isFiledAsNow } from "../../../indexer/index-filing";
import { readUsableIndex } from "../../../indexer/index-readiness";
import { getEntryCount } from "../../../storage/repositories/index-entries-repository";

export interface IndexFilingStatus {
  schemaVersion: 1;
  status: "current" | "ready";
  indexFiling: { changed: number; message: string };
}

/** Read-only: whether the index holds rows that an older akm may have filed. */
export function inspectIndexFiling(): IndexFilingStatus {
  const changed = readUsableIndex((db) => (isFiledAsNow(db) || getEntryCount(db) === 0 ? 0 : 1), 0);
  return {
    schemaVersion: 1,
    status: changed > 0 ? "ready" : "current",
    indexFiling: { changed, message: "index: rebuild once, to file what an older akm indexed as this akm does" },
  };
}

/** Rebuild the index once when {@link inspectIndexFiling} finds it filed by an older akm. */
export async function applyIndexFiling(): Promise<IndexFilingStatus> {
  if (inspectIndexFiling().status === "ready") await buildIndex({ stashDir: resolveStashDir(), full: true });
  return inspectIndexFiling();
}
