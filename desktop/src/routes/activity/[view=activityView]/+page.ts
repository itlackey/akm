// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { movedActivity } from "../../../lib/activity-address";
import { appHref } from "../../../lib/client";

/** Links from before the five tabs still lead to what they named. */
export const load = ({ url }: { url: URL }) => {
  const moved = movedActivity(url);
  if (moved) redirect(307, appHref(moved));
};
