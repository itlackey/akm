// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { ask, shown } from "../../../lib/answers.svelte";
import { appHref } from "../../../lib/client";
import { isDecided, LIST_FILTERS, proposalPath, tabHref } from "../../../lib/review-model";
import { askPending, askQueue } from "../../../lib/state/proposals";
import type { PageLoad } from "./$types";

/** The list the address asks for, and the change it names. */
export const load: PageLoad = async ({ params, url }) => {
  const query = url.searchParams;
  const recent = query.get("status") === "recent";
  const queue = askQueue(recent, Object.fromEntries(LIST_FILTERS.map((key) => [key, query.get(key) ?? ""])));
  const pending = askPending();
  const detail = params.id ? ask(proposalPath(params.id)) : undefined;
  await shown(queue, ...(detail ? [detail] : []));
  // An address that names a change opens the tab the change is in, with its row marked. What was kept of the change does
  // not say which: it may have been decided since, and the page moves once akm has answered.
  if (params.id && detail?.current && !detail.loading && isDecided(detail.current) !== recent)
    redirect(307, appHref(tabHref(params.id, query, !recent)));
  return { queue, pending, detail };
};
