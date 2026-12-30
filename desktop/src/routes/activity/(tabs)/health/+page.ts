// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { shown } from "../../../../lib/answers.svelte";
import { askHealth } from "../../../../lib/state/health.svelte";
import { Runs } from "../../../../lib/state/runs.svelte";
import type { PageLoad } from "./$types";

export const load: PageLoad = async () => {
  const health = askHealth(),
    runs = new Runs("7d");
  // The first checks of a newly installed app take seconds; the page opens and says that they run.
  await shown(runs);
  return { health, runs };
};
