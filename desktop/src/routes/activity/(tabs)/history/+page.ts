// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { HISTORY_LIMIT } from "../../../../lib/activity-address";
import { ask, shown } from "../../../../lib/answers.svelte";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ url }) => {
  const bundle = url.searchParams.get("bundle") ?? "";
  const changes = ask("/changes", { limit: String(HISTORY_LIMIT), ...(bundle && { bundle }) });
  await shown(changes);
  return { changes };
};
