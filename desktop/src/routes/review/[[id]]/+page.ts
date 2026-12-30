// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../../../lib/answers.svelte";
import { LIST_FILTERS, proposalPath } from "../../../lib/review-model";
import { askPending, askQueue } from "../../../lib/state/proposals";
import type { PageLoad } from "./$types";

/** The list the address asks for, and the change it names. */
export const load: PageLoad = async ({ params, url }) => {
  const query = url.searchParams;
  const queue = askQueue(
    query.get("status") === "recent",
    Object.fromEntries(LIST_FILTERS.map((key) => [key, query.get(key) ?? ""])),
  );
  const detail = params.id ? ask(proposalPath(params.id)) : undefined;
  await shown(queue, ...(detail ? [detail] : []));
  return { queue, pending: askPending(), detail };
};
