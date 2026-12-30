// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ask, shown } from "../../../../../lib/answers.svelte";
import { askView, editorReady } from "../../../../../lib/library-load";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ url, parent }) => {
  const query = url.searchParams;
  const file = query.get("file");
  if (query.get("ref")) return { view: await askView(query, async () => (await parent()).document) };
  if (!file || query.get("open") !== "1") return {};
  // The folder says what the file is. The text of a protected one, or of one akm cannot open, is never asked for.
  const { listing } = await parent();
  const entry = listing?.current?.entries.find((one) => one.path === file);
  if (!entry || entry.protected || entry.unavailable || entry.assets.length > 1) return {};
  const source = ask("/desktop/document", { bundle: query.get("bundle") ?? "", file });
  await shown(source);
  if (query.get("view") === "edit") await editorReady(source);
  return { source };
};
