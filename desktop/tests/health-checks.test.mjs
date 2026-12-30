// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { HealthChecks } from "../src/lib/server/features/health.ts";

let folder;
before(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "akm-health-checks-"));
});
after(() => rm(folder, { recursive: true, force: true }));

const MINUTE = 60_000;
const lab = { type: "connection", name: "lab", endpoint: "http://a/v1" };
/** What akm answers: the connections with what they said when they were asked, and which run it was. */
const checks = (run, probe, connection = lab) => ({
  hardChecks: [{ name: "disk", status: "pass", message: `run ${run}` }],
  advisories: [
    {
      name: "connections-and-harnesses",
      status: probe ? "warn" : "pass",
      evidence: { rows: [probe ? { ...connection, reachable: false } : connection] },
    },
    probe
      ? { name: "cli-version", status: "warn", message: `run ${run}` }
      : { name: "cli-version", status: "unknown", reason: "not-probed" },
  ],
});
/** The kept report has been read, and what follows from it was done. */
const settle = async (health) => {
  await health.last();
  await new Promise((resolve) => setTimeout(resolve, 10));
};

/** Checks whose runs end when the test says so, from a clock the test holds. */
let files = 0;
function held(t, file = path.join(folder, `checks-${files++}.json`)) {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const runs = [];
  const health = new HealthChecks(
    ({ probe }) =>
      new Promise((resolve, reject) => {
        const run = runs.length;
        runs.push({ probe, end: (connection) => resolve(checks(run, probe, connection)), reject });
      }),
    file,
  );
  /** A report whose one run ends at once. */
  const next = async (connection) => {
    const report = health.report();
    await settle(health);
    runs.at(-1).end(connection);
    return report;
  };
  return { health, runs, next, file };
}

test("pages that ask share one run, and a report that holds is answered without another", async (t) => {
  const { health, runs } = held(t);
  const both = [health.report(), health.report()];
  await settle(health);
  assert.equal(runs.length, 1);
  runs[0].end();
  const [first, second] = await Promise.all(both);
  assert.equal(first, second);
  assert.equal(await health.report(), first);
  assert.equal(runs.length, 1);
});

test("a change makes the next page run them again, and starts a run that is under way over", async (t) => {
  const { health, runs } = held(t);
  const opened = health.report();
  await settle(health);
  health.outdated();
  runs[0].end();
  await settle(health);
  assert.equal(runs.length, 2, "what the first run read may be from before the change");
  // A page that opens now waits for the run that saw the change.
  const second = health.report();
  runs[1].end();
  assert.equal((await opened).hardChecks[0].message, "run 1");
  assert.equal(await second, await opened);
});

test("after a change only this computer is looked at: what the network answered stays, with its time", async (t) => {
  const { health, runs, next } = held(t);
  await next();
  t.mock.timers.tick(5 * MINUTE);
  health.outdated();
  const report = await next();
  assert.deepEqual(
    runs.map((run) => run.probe),
    [true, false],
  );
  assert.equal(report.hardChecks[0].message, "run 1");
  assert.equal(report.advisories[0].evidence.rows[0].reachable, false);
  assert.equal(report.advisories[1].message, "run 0");
  assert.equal(Date.parse(report.checkedAt) - Date.parse(report.probedAt), 5 * MINUTE);
});

test("the network is asked again for another connection, when a person asks, and after an hour", async (t) => {
  const { health, runs, next } = held(t);
  await next();
  health.outdated();
  const moved = health.report();
  await settle(health);
  runs.at(-1).end({ ...lab, endpoint: "http://b/v1" });
  await settle(health);
  assert.deepEqual(
    runs.map((run) => run.probe),
    [true, false, true],
    "what the old address answered says nothing about the new one",
  );
  runs.at(-1).end({ ...lab, endpoint: "http://b/v1" });
  await moved;
  health.outdated(true);
  await next();
  assert.equal(runs.at(-1).probe, true);
  t.mock.timers.tick(61 * MINUTE);
  await next();
  assert.equal(runs.at(-1).probe, true);
});

test("a person's check that failed is still to be done: the next run asks the network too", async (t) => {
  const { health, runs, next } = held(t);
  await next();
  health.outdated(true);
  const failed = health.report();
  await settle(health);
  runs.at(-1).reject(new Error("akm did not answer"));
  await assert.rejects(failed, /did not answer/);
  t.mock.timers.tick(2 * MINUTE);
  const report = await next();
  assert.deepEqual(
    runs.map((run) => run.probe),
    [true, true, true],
  );
  assert.equal(report.advisories[1].message, "run 2");
  health.outdated();
  await next();
  assert.equal(runs.at(-1).probe, false, "it was done once");
});

test("work that found its connection again is no longer reported as lost", async () => {
  // akm files the check under the hard ones while something in it is wrong.
  const report = (connection, probe) => ({
    hardChecks: [{ name: "connections-and-harnesses", evidence: { rows: [{ type: "process", connection }] } }],
    advisories: [{ name: "cli-version", ...(probe ? {} : { reason: "not-probed" }) }],
  });
  let connection = "lost";
  const health = new HealthChecks(async ({ probe }) => report(connection, probe), path.join(folder, "filed.json"));
  await health.report();
  connection = "found";
  health.outdated();
  assert.equal((await health.report()).hardChecks[0].evidence.rows[0].connection, "found");
});

test("a run that fails keeps the last report, and is not tried again by every page", async (t) => {
  const { health, runs, next } = held(t);
  const good = await next();
  health.outdated();
  const failed = health.report();
  await settle(health);
  runs[1].reject(new Error("no akm"));
  await assert.rejects(failed, /no akm/);
  await assert.rejects(health.report(), /no akm/);
  assert.equal(runs.length, 2);
  assert.equal(await health.last(), good);
  t.mock.timers.tick(MINUTE);
  await next();
  assert.equal(runs.length, 3);
});

test("a report older than ten minutes is run again; the last one is there for the next start", async (t) => {
  const { health, runs, next, file } = held(t);
  await next();
  t.mock.timers.tick(9 * MINUTE);
  await health.report();
  assert.equal(runs.length, 1);
  t.mock.timers.tick(MINUTE);
  const last = await next();
  assert.equal(runs.length, 2);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), last);
  const restarted = new HealthChecks(() => assert.fail("a report that holds needs no run"), file);
  assert.deepEqual(await restarted.last(), last);
  assert.deepEqual(await restarted.report(), last);
});
