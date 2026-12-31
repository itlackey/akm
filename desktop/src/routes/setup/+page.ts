// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../../lib/answers.svelte";
import { askSoftware } from "../../lib/state/software.svelte";
import { askBundles } from "../../lib/state/workspace.svelte";
import type { PageLoad } from "./$types";

/** What this computer has, for the first step it still needs. */
export const load: PageLoad = async () => {
  const setup = { detected: ask("/setup/detect"), software: askSoftware() };
  await shown(setup.detected, setup.software, askBundles());
  return setup;
};
