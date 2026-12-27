// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { appHref } from "../../../../lib/client";

/** Links from before the move: a project's assets, and one opened from them, are in Library search. */
export const load = ({ params, url }: { params: { name?: string; sub?: string }; url: URL }) => {
  if (!params.name || !params.sub || params.sub === "edit") return;
  const query = new URLSearchParams({ project: params.name });
  for (const key of ["q", "bundle", "type", "ref"]) {
    const value = url.searchParams.get(key);
    if (value) query.set(key, value);
  }
  redirect(307, appHref(`/library/search?${query}`));
};
