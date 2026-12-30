// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { appHref } from "../../../../lib/client";
import { filesHref } from "../../../../lib/library-files-model";
import { firstBundle, openGit } from "../../../../lib/library-load";
import { fileTree } from "../../../../lib/state/library.svelte";
import type { LayoutLoad } from "./$types";

// The bundle an address names, and what git says of it. A folder is opened without asking git again.
export const load: LayoutLoad = async ({ url }) => {
  const query = url.searchParams;
  const bundle = query.get("bundle");
  if (!bundle) {
    // A link inside a document names only the asset: the folders open at its file.
    if (query.get("ref")) {
      const asked = new URLSearchParams(query);
      asked.set("view", "files");
      redirect(307, appHref(`/library/asset?${asked}`));
    }
    const first = await firstBundle();
    if (first) redirect(307, appHref(filesHref({ bundle: first, path: "" })));
    return { git: undefined };
  }
  // The folders that were left open show what is in them now.
  void fileTree.refresh();
  return { git: await openGit(bundle) };
};
