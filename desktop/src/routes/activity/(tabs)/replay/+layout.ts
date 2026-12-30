// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../../../../lib/answers.svelte";
import type { LayoutLoad } from "./$types";

/** The library the events are drawn on. It is here, and not in the page's load, so that another period reads only its events. */
export const load: LayoutLoad = async () => {
  const graph = ask("/graph", { links: "false" });
  await shown(graph);
  return { graph };
};
