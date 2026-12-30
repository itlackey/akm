// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../../../../lib/answers.svelte";
import { askView } from "../../../../lib/library-load";
import { searchQuery } from "../../../../lib/library-search";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ url, parent }) => {
  const query = url.searchParams;
  if (query.get("ref")) return { view: await askView(query, async () => (await parent()).document) };
  // `compare` is in the address while two assets are chosen: once and empty, then the first, then both.
  const pair = query.getAll("compare").filter(Boolean).slice(0, 2);
  if (pair.length === 2) {
    const compared = pair.map((ref) => ask("/asset", { ref }));
    await shown(...compared);
    return { compared };
  }
  if (query.get("tab") === "misses") {
    const misses = ask("/search/misses", { since: "30d" });
    await shown(misses);
    return { misses };
  }
  const results = ask("/search", searchQuery(query));
  await shown(results);
  return { results };
};
