// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../lib/answers.svelte";
import { hosted } from "../lib/client";
import { askPending } from "../lib/state/proposals";
import { askBundles, askDesktop, askPreferences } from "../lib/state/workspace.svelte";
import type { LayoutLoad } from "./$types";

// Desktop is a single-page application: every view loads its data from the local API after the shell starts.
export const ssr = false;

/** What the shell shows around every page. It uses nothing of the address, so Kit runs it once. */
export const load: LayoutLoad = async () => {
  const shell = {
    bundles: askBundles(),
    desktop: askDesktop(),
    preferences: askPreferences(),
    pending: askPending(),
    // The app that hosts the page has its own login.
    session: hosted ? undefined : ask("/session"),
  };
  // Kit draws nothing before this has settled, which `shown` limits: the frame does not wait for a slow server.
  await shown(shell.bundles, shell.desktop, shell.preferences);
  return shell;
};
