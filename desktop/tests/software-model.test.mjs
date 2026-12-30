// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { waitUntilIdle } from "../src/lib/software-model.ts";

test("waiting on an operation stops after repeated failed polls and says the connection was lost (#1609-8)", async () => {
  let calls = 0;
  const lost = await waitUntilIdle(
    async () => {
      calls++;
      return false;
    },
    () => true,
    async () => {},
    3,
  );
  assert.equal(lost, false);
  assert.equal(calls, 3);
  // Recovery in between resets the count, and an idle snapshot ends the wait.
  let busy = true;
  const replies = [false, false, true, false, true];
  const done = await waitUntilIdle(
    async () => {
      const ok = replies.shift();
      if (replies.length === 0) busy = false;
      return ok;
    },
    () => busy,
    async () => {},
    3,
  );
  assert.equal(done, true);
});
