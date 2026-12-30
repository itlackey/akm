// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { ask, shown } from "../../../lib/answers.svelte";
import { appHref } from "../../../lib/client";
import { isDecided, LIST_FILTERS, proposalHref, proposalPath, REVIEW } from "../../../lib/review-model";
import { askPending, askQueue } from "../../../lib/state/proposals";
import type { PageLoad } from "./$types";

/** The list the address asks for, and the change that is open beside it: the one it names, else the first. */
export const load: PageLoad = async ({ params, url, depends }) => {
  depends(REVIEW);
  const query = url.searchParams;
  const recent = query.get("status") === "recent";
  const queue = askQueue(recent, Object.fromEntries(LIST_FILTERS.map((key) => [key, query.get(key) ?? ""])));
  const list = { queue, pending: askPending() };
  if (params.id) {
    const detail = ask(proposalPath(params.id));
    await shown(queue, detail);
    // An address that names a change opens the tab the change is in, with its row marked.
    if (detail.current && isDecided(detail.current) !== recent) {
      const there = new URLSearchParams(query);
      for (const key of ["status", ...LIST_FILTERS]) there.delete(key);
      if (!recent) there.set("status", "recent");
      redirect(307, appHref(proposalHref(params.id, there)));
    }
    return { ...list, open: params.id, detail };
  }
  await shown(queue);
  const open = queue.current?.proposals[0]?.id ?? "";
  if (!open) return { ...list, open };
  const detail = ask(proposalPath(open));
  await shown(detail);
  return { ...list, open, detail };
};
