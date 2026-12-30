// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { appHref } from "../../../../lib/client";
import { filesHref } from "../../../../lib/library-files-model";
import { firstBundle, openGit, toFile } from "../../../../lib/library-load";
import type { LayoutLoad } from "./$types";

// The bundle an address names, and what git says of it. A folder is opened without asking git again.
export const load: LayoutLoad = async ({ url, parent, untrack, depends }) => {
  const query = url.searchParams;
  let bundle = query.get("bundle") ?? "";
  // A link inside a document names only the asset: the folders open at its file.
  const ref = untrack(() => (query.get("file") ? null : query.get("ref")));
  if (ref) {
    const { document } = await parent();
    if (document) await toFile(document, query, depends);
    if (document?.current) redirect(307, appHref(`/library/asset?${new URLSearchParams({ view: "files", ref })}`));
  } else if (!bundle) {
    bundle = await firstBundle();
    if (bundle) redirect(307, appHref(filesHref({ bundle, path: "" })));
  }
  return { git: await openGit(bundle) };
};
