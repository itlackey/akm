// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { appHref } from "../../../lib/client";
import type { PageLoad } from "./$types";

// Two assets are compared under Search; this is where it was before.
export const load: PageLoad = ({ url }) => redirect(307, appHref(`/library/search${url.search}`));
