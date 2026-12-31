// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { shown } from "../lib/answers.svelte";
import { askHealth } from "../lib/state/health.svelte";
import { askPending } from "../lib/state/proposals";
import { Runs } from "../lib/state/runs.svelte";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ parent }) => {
  // The shell reads it too, on a cold start at the same time.
  const queue = askPending();
  // On a first run the shell leads to Setup, and nothing else is asked for here.
  await parent();
  const health = askHealth(),
    runs = new Runs("7d");
  await shown(health, queue, runs);
  return { health, queue, runs };
};
