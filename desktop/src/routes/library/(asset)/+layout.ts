// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../../../lib/answers.svelte";
import type { LayoutLoad } from "./$types";

// The asset an address names, for the three pages that show one. Only another asset is read: a change of view is not.
export const load: LayoutLoad = async ({ url }) => {
  const ref = url.searchParams.get("ref");
  if (!ref) return { document: undefined, improve: undefined };
  const document = ask("/desktop/document", { ref });
  const improve = ask("/asset/improve", { ref });
  await shown(document);
  return { document, improve };
};
