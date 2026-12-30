// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { openFolder } from "../../../../../lib/library-load";
import type { LayoutLoad } from "./$types";

// The folder an address names. Another file of the same folder does not read it again.
export const load: LayoutLoad = async ({ url }) => {
  const bundle = url.searchParams.get("bundle");
  return { listing: bundle ? await openFolder(bundle, url.searchParams.get("path") ?? "") : undefined };
};
