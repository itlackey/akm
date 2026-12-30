// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { askView } from "../../../../../lib/library-load";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ url, parent }) => ({
  view: await askView(url.searchParams, async () => (await parent()).document),
});
