// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { ask, shown } from "../../../../lib/answers.svelte";
import { appHref } from "../../../../lib/client";
import { replayPeriod } from "../../../../lib/replay-model";
import { replay } from "../../../../lib/state/replay";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ url, untrack }) => {
  // The playhead and the drawing are in the address too, and change nothing here.
  if (replay.left && untrack(() => !url.search)) redirect(307, appHref(`/activity/replay?${replay.left}`));
  const events = ask("/events", { since: replayPeriod(url.searchParams) });
  await shown(events);
  return { events };
};
