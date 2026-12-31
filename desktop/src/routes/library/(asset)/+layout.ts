// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../../../lib/answers.svelte";
import type { LayoutLoad } from "./$types";

// The document an address names, by its ref or by its place. Only another one is read: a change of view is not.
export const load: LayoutLoad = async ({ url }) => {
  const query = url.searchParams;
  const ref = query.get("ref");
  const file = ref || query.get("open") !== "1" ? null : query.get("file");
  if (!ref && !file) return { document: undefined, improve: undefined };
  // What the file is comes with it: akm gives no text of a protected one, or of one it cannot open.
  const document = ask("/desktop/document", ref ? { ref } : { bundle: query.get("bundle") ?? "", file: file ?? "" });
  const improve = ref ? ask("/asset/improve", { ref }) : undefined;
  await shown(document);
  return { document, improve };
};
