// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { holdReason, skewAdvice } from "../src/lib/engine-skew.ts";

test("a patch difference is informational and another release line names its remedy", () => {
  const patch = skewAdvice("0.10.261117", "0.10.261110", { skew: "host-older", sameReleaseLine: true });
  assert.equal(patch.kind, "info");
  assert.match(patch.text, /same release line, so nothing needs doing/);
  const older = skewAdvice("0.11.261201", "0.10.261117", { skew: "host-older", sameReleaseLine: false });
  assert.equal(older.kind, "act");
  assert.match(older.text, /If the library index changed, the CLI will ask you to upgrade/);
  const newer = skewAdvice("0.10.261117", "0.11.261201", { skew: "host-newer", sameReleaseLine: false });
  assert.equal(newer.kind, "act");
  assert.match(newer.text, /update AKM Desktop/);
  assert.equal(skewAdvice("0.10.261117", "0.10.261117", { skew: "same" }).kind, "none");
  assert.equal(skewAdvice("0.10.261117", undefined, undefined).kind, "none");
});

test("the hold names the release the CLI would move to", () => {
  const reason = holdReason("0.10.261117", "0.11.261201-beta.1");
  assert.match(reason, /Update would move the CLI to 0\.11\.261201-beta\.1, newer than the AKM built into this app/);
  assert.match(reason, /plugins update with the CLI, so Update is held/);
});
