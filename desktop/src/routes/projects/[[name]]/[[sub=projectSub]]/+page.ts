// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { redirect } from "@sveltejs/kit";
import { ask, shown } from "../../../../lib/answers.svelte";
import { appHref } from "../../../../lib/client";
import { askBundles } from "../../../../lib/state/workspace.svelte";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ params, url }) => {
  const { name = "", sub } = params;
  if (name && sub) moved(name, sub, url.searchParams);
  const config = ask("/config");
  // The form offers the bundles there are now.
  askBundles();
  if (!name && !url.searchParams.has("add")) {
    await shown(config);
    return { config };
  }
  const project = {
    overview: name ? ask("/projects/overview", { project: name }) : undefined,
    rules: ask("/rules/choices", { project: name }),
  };
  await shown(config, project.rules, ...(project.overview ? [project.overview] : []));
  return { config, ...project };
};

/** Addresses from before: a project is changed on its own page, and its assets, or one opened from them, are in Library search. */
function moved(name: string, sub: string, asked: URLSearchParams): never {
  if (sub === "edit") redirect(307, appHref(`/projects/${encodeURIComponent(name)}`));
  const query = new URLSearchParams({ project: name });
  for (const key of ["q", "bundle", "type", "ref"]) {
    const value = asked.get(key);
    if (value) query.set(key, value);
  }
  redirect(307, appHref(`/library/search?${query}`));
}
