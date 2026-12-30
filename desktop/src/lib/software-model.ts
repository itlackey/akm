// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Poll until `busy` is false. Gives up, with false, after `limit` failed refreshes in a row: the status connection is
 * gone, which says nothing about whether the operation it was watching is still running.
 */
export async function waitUntilIdle(
  refresh: () => Promise<boolean>,
  busy: () => boolean,
  pause: () => Promise<void>,
  limit = 5,
): Promise<boolean> {
  let missed = 0;
  while (busy()) {
    await pause();
    missed = (await refresh()) ? 0 : missed + 1;
    if (missed >= limit) return false;
  }
  return true;
}
