// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../lib/answers.svelte";
import { askHealth } from "../lib/state/health.svelte";
import { Runs } from "../lib/state/runs.svelte";
import type { PageLoad } from "./$types";

/** As many as fit one window together. */
const CHANGES = "10";

export const load: PageLoad = async () => {
  const health = askHealth(),
    queue = ask("/proposals", { status: "pending", limit: CHANGES }),
    runs = new Runs("7d");
  // The first checks of a newly installed app take seconds; what else the page shows does not wait for them.
  await shown(queue, runs);
  return { health, queue, runs };
};
