// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { goto } from "$app/navigation";
import { navigating, page } from "$app/state";
import { appHref, appPath } from "./client";
import { assetHref } from "./ui/lib.js";

/** Use Kit navigation so native Back/Forward participates in beforeNavigate.
 * Shallow history entries intentionally skip that lifecycle on popstate.
 */
export async function navigate(href: string, replace = false) {
  await goto(appHref(href), { state: {}, replace, reset: false });
}

let visits = 0;
/** A page opened: the shell says so after each navigation. Reading the open page again is none. */
export const arrived = () => void visits++;
/**
 * Taken as an action starts: whether the person is still there when it ends. Then the page goes on, or says what went
 * wrong. Who left is led nowhere, and is told of a failure by a message.
 */
export function stillHere(): () => boolean {
  const started = visits;
  return () => visits === started && !navigating.to;
}

/** The link to an asset from another part of the application; the asset's page leads back to the page that is open now. */
export const openAsset = (ref: string) => appHref(assetHref(ref, appPath(page.url.pathname) + page.url.search));
