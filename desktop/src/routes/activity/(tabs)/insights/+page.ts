// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { insightsPeriod } from "../../../../lib/activity-address";
import { ask, shown } from "../../../../lib/answers.svelte";
import type { PageLoad } from "./$types";

// akm keeps 90 days of searches, so the longest period has none before it to compare with.
const TWICE = { "7d": "14d", "30d": "60d", "90d": "" };

export const load: PageLoad = async ({ url }) => {
  const since = insightsPeriod(url.searchParams);
  const answers = {
    misses: ask("/search/misses", { since }),
    ...(TWICE[since] && { twice: ask("/search/misses", { since: TWICE[since] }) }),
    trend: ask("/retrieval", { since }),
    impact: ask("/improve/impact", { since }),
  };
  await shown(...Object.values(answers));
  return answers;
};
