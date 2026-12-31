// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { untrack } from "svelte";
import { workspace } from "../state/workspace.svelte";

/**
 * What a form that is always open starts from: the saved thing, and its next version once it is saved here or changed
 * elsewhere. While something typed is not saved, the form keeps what it started from. Key the form by `value`.
 */
export function formSource<T>(saved: () => T): { readonly value: T } {
  let value = $state.raw(saved());
  $effect.pre(() => {
    const next = saved();
    untrack(() => {
      if (!workspace.guard.dirty && JSON.stringify(next) !== JSON.stringify(value)) value = next;
    });
  });
  return {
    get value() {
      return value;
    },
  };
}
