// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { holdReason, skewAdvice } from "../src/lib/engine-skew.ts";

test("a patch difference is informational and another release line names its remedy", () => {
  const patch = skewAdvice("0.10.261117", "0.10.261110", { skew: "host-older", sameReleaseLine: true });
  assert.equal(patch.kind, "info");
  assert.match(patch.text, /They work together/);
  const older = skewAdvice("0.11.261201", "0.10.261117", { skew: "host-older", sameReleaseLine: false });
  assert.equal(older.kind, "act");
  assert.match(older.text, /Update akm to keep using it in a terminal/);
  const newer = skewAdvice("0.10.261117", "0.11.261201", { skew: "host-newer", sameReleaseLine: false });
  assert.equal(newer.kind, "act");
  assert.match(newer.text, /Update AKM Desktop/);
  assert.equal(skewAdvice("0.10.261117", "0.10.261117", { skew: "same" }).kind, "none");
  assert.equal(skewAdvice("0.10.261117", undefined, undefined).kind, "none");
});

test("the hold names the release the CLI would move to", () => {
  const reason = holdReason("0.10.261117", "0.11.261201-beta.1");
  assert.match(reason, /akm 0\.11\.261201-beta\.1 is newer than the one in AKM Desktop \(0\.10\.261117\)/);
  assert.match(reason, /AKM Desktop has to be updated first/);
});
