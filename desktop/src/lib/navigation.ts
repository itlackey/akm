// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { goto } from "$app/navigation";
import { page } from "$app/state";
import { appHref, appPath } from "./client";
import { assetHref } from "./ui/lib.js";

/** Use Kit navigation so native Back/Forward participates in beforeNavigate.
 * Shallow history entries intentionally skip that lifecycle on popstate.
 */
export async function navigate(href: string, replace = false) {
  await goto(appHref(href), { state: {}, replace, reset: false });
}

/** The link to an asset from another part of the application; the asset's page leads back to the page that is open now. */
export const openAsset = (ref: string) => appHref(assetHref(ref, appPath(page.url.pathname) + page.url.search));
