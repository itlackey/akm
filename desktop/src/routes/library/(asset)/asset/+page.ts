// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { appHref } from "../../../../lib/client";
import { askView, toFile } from "../../../../lib/library-load";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ url, parent, depends }) => {
  const query = url.searchParams;
  if (!query.get("ref")) redirect(307, appHref("/library/search"));
  if (query.get("view") === "files") {
    const { document } = await parent();
    if (document) await toFile(document, query, depends);
  }
  return { view: await askView(query, async () => (await parent()).document) };
};
