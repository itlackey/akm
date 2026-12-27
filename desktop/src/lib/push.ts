// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ApiError, apiPost } from "./client";
import { showToast } from "./state/toasts.svelte";

/** Sends the commits that wait in a bundle to origin. Throws akm's reason, with its verdict as the code, when they stay here. */
export async function pushCommits(bundle: string) {
  const result = await apiPost("/bundles/push", { bundle });
  if (result.reason) throw new ApiError(result.reason, result.publication);
  showToast({ title: "Pushed to origin" });
}
