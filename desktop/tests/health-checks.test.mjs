// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { HealthChecks } from "../src/lib/server/features/health.ts";

/** Checks whose runs end when the test says so. */
function held() {
  const runs = [];
  const checks = new HealthChecks(
    () =>
      new Promise((resolve, reject) => {
        runs.push({ end: () => resolve({ hardChecks: [{ name: `run ${runs.length}` }], advisories: [] }), reject });
      }),
  );
  return { checks, runs };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("pages that ask share one run, and a report that holds is answered without another", async () => {
  const { checks, runs } = held();
  const both = [checks.report(), checks.report()];
  assert.equal(runs.length, 1);
  runs[0].end();
  const [first, second] = await Promise.all(both);
  assert.equal(first, second);
  assert.equal(await checks.report(), first);
  assert.equal(runs.length, 1);
});

test("a change makes the next page run them again, and starts a run that is under way over", async () => {
  const { checks, runs } = held();
  const opened = checks.report();
  checks.outdated();
  runs[0].end();
  await settle();
  assert.equal(runs.length, 2, "what the first run read may be from before the change");
  runs[1].end();
  const report = await opened;
  assert.equal(await checks.report(), report);
  checks.outdated();
  void checks.report();
  assert.equal(runs.length, 3);
});

test("a run that fails says why, and the next page tries again", async () => {
  const { checks, runs } = held();
  const failed = checks.report();
  runs[0].reject(new Error("no akm"));
  await assert.rejects(failed, /no akm/);
  void checks.report();
  assert.equal(runs.length, 2);
});

test("a report older than ten minutes is run again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const { checks, runs } = held();
  const opened = checks.report();
  runs[0].end();
  await opened;
  t.mock.timers.tick(9 * 60_000);
  await checks.report();
  assert.equal(runs.length, 1);
  t.mock.timers.tick(60_000);
  void checks.report();
  assert.equal(runs.length, 2);
});
