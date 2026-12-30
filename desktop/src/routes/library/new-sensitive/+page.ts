// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { parseFilesHref } from "../../../lib/library-files-model";
import { firstBundle, openFolder, openGit } from "../../../lib/library-load";
import { fileTree } from "../../../lib/state/library.svelte";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ url }) => {
  const query = url.searchParams;
  const folder = parseFilesHref(query.get("returnTo"));
  const bundle = folder?.get("bundle") || query.get("bundle") || (await firstBundle());
  const path = folder?.get("path") ?? "";
  void fileTree.refresh();
  const [listing, git] = await Promise.all([openFolder(bundle, path), openGit(bundle)]);
  return { bundle, path, listing, git };
};
