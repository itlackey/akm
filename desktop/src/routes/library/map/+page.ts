// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../../../lib/answers.svelte";
import type { PageLoad } from "./$types";

export const load: PageLoad = async () => {
  const graph = ask("/graph");
  await shown(graph);
  return { graph };
};
