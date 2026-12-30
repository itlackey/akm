// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { windowIn } from "../../../../lib/activity-address";
import { shown } from "../../../../lib/answers.svelte";
import { Runs } from "../../../../lib/state/runs.svelte";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ url }) => {
  const runs = new Runs(windowIn(url.searchParams, "7d"));
  await shown(runs);
  return { runs };
};
