// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { ask, shown } from "../../../lib/answers.svelte";
import { appHref } from "../../../lib/client";
import { SEMANTIC_SEARCH } from "../../../lib/settings-presenter";
import { askHealth } from "../../../lib/state/health.svelte";
import { askSoftware } from "../../../lib/state/software.svelte";
import { askBundles } from "../../../lib/state/workspace.svelte";
import type { PageLoad } from "./$types";

/** What each section shows; a check of the connections takes seconds and has a line of its own to arrive in. */
export const load: PageLoad = async ({ params, url }) => {
  if (params.section === "config") moved(url.searchParams.get("section") ?? "");
  switch (params.section) {
    case "software": {
      const software = askSoftware();
      await shown(software);
      return { software };
    }
    case "connections": {
      const connections = { config: ask("/config"), health: askHealth() };
      await shown(connections.config);
      return connections;
    }
    case "config": {
      const config = ask("/config");
      await shown(config, askBundles());
      return { config };
    }
    default: {
      // The shell's list leaves out what git says of each bundle, and stands in until this one is there.
      const listing = ask("/bundles");
      await shown(listing);
      return { listing };
    }
  }
};

/** Links from before the move: connection groups, Add connection, Projects and the search model now live elsewhere. */
function moved(section: string) {
  if (section.startsWith("connection-"))
    redirect(307, appHref(`/settings/connections?name=${encodeURIComponent(section.slice("connection-".length))}`));
  if (section === "add-connection") redirect(307, appHref("/settings/connections?add"));
  if (section === "embedding-settings") redirect(307, appHref(`/settings/config?section=${SEMANTIC_SEARCH}`));
  if (section === "projects") redirect(307, appHref("/projects"));
}
