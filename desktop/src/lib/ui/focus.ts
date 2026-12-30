// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { tick } from "svelte";

/** After a save: the save bar goes once there is nothing to save, and the focus with it. It moves to the form's heading. */
export async function focusAfterSave(heading: () => HTMLElement | null | undefined): Promise<void> {
  await tick();
  if (document.activeElement === document.body) heading()?.focus({ preventScroll: true });
}
