// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import {
  age,
  agentLabel,
  bytes,
  duration,
  exactDate,
  nameTitle,
  number,
  percent,
  plural,
  shortDate,
} from "../src/lib/format.ts";
import { explain } from "../src/lib/messages.ts";

const now = Date.parse("2026-11-10T12:00:00Z");
const ago = (ms) => new Date(now - ms).toISOString();
const DAY = 86_400_000;

test("a count agrees with its noun and groups its digits", () => {
  assert.equal(plural(1, "finding"), "1 finding");
  assert.equal(plural(3, "finding"), "3 findings");
  assert.equal(plural(0, "setting still names it", "settings still name it"), "0 settings still name it");
  assert.equal(plural(1204, "asset"), `${(1204).toLocaleString()} assets`);
});

test("a measured zero is a zero, and a missing number is never one", () => {
  assert.equal(number(0), "0");
  assert.equal(percent(0), "0%");
  assert.equal(percent(0.125), "12.5%");
  assert.equal(duration(0), "0 ms");
  for (const written of [number, percent, duration]) assert.equal(written(null), "No data");
});

test("durations and sizes read in the largest units that say enough", () => {
  assert.equal(duration(1500), "1.5 s");
  assert.equal(duration(360_000), "6 min");
  assert.equal(duration(125_000), "2 min 5 s");
  assert.equal(duration(3_660_000), "1 h 1 min");
  assert.equal(bytes(undefined), "");
  assert.equal(bytes(0), "0 B");
  assert.equal(bytes(512), "512 B");
  assert.equal(bytes(1536), "1.5 KB");
  assert.equal(bytes(2_800_000_000), "2.6 GB");
});

test("a waiting time reads in the largest whole unit", () => {
  assert.equal(age(ago(20_000), now), "just now");
  assert.equal(age(ago(61 * 60_000), now), "1 hour");
  assert.equal(age(ago(3 * DAY + 5000), now), "3 days");
  for (const missing of [undefined, null, "", "nonsense"]) assert.equal(age(missing, now), "Not recorded");
});

test("a date is relative for a week, then a day, with its year only when it is another one", () => {
  assert.equal(shortDate(ago(5 * 60_000), now), "5 minutes ago");
  assert.equal(shortDate(ago(6 * DAY), now), "6 days ago");
  assert.doesNotMatch(shortDate(ago(8 * DAY), now), /ago|2026/);
  assert.match(shortDate(ago(400 * DAY), now), /2025/);
  assert.doesNotMatch(shortDate(new Date(now + DAY).toISOString(), now), /ago/);
  assert.equal(shortDate("nonsense", now), "Not recorded");
  // A date without a time is a day where the reader is, not a time of that day.
  const noon = new Date(2026, 10, 10, 12).getTime();
  assert.equal(shortDate("2026-11-10", noon), "today");
  assert.equal(shortDate("2026-11-09", noon), "yesterday");
  assert.equal(shortDate("2026-11-05", noon), "5 days ago");
  assert.match(shortDate("2026-11-02", noon), /2/);
  assert.doesNotMatch(shortDate("2026-11-02", noon), /ago/);
  assert.match(exactDate(ago(0)), /2026/);
  assert.equal(exactDate(null), "");
});

test("a name on disk reads as a title, and a file name keeps its spelling", () => {
  assert.equal(nameTitle("personal//knowledge/postgres/restore-laptop"), "Restore laptop");
  assert.equal(nameTitle("when_to_use"), "When to use");
  assert.equal(nameTitle("scripts/hello-there.sh"), "hello-there.sh");
  assert.equal(nameTitle(""), "");
});

test("an agent has its own name, and one Desktop does not know keeps akm's id", () => {
  assert.equal(agentLabel("claude"), "Claude Code");
  assert.equal(agentLabel("someone-else"), "someone-else");
});

test("a failure Desktop knows is said in its own words with akm's text kept, and any other as akm wrote it", () => {
  const known = explain(Object.assign(new Error("run `akm setup`"), { code: "STASH_DIR_NOT_FOUND" }));
  assert.equal(known.message, "There is no library yet.");
  assert.equal(known.href, "/setup");
  assert.equal(known.original, "run `akm setup`");
  assert.equal(explain(new Error("Stash asset not found for ref: x")).action, "Search the library");
  const newer = "asset content changed after proposal 0f1e was accepted; refusing to clobber the newer content";
  assert.match(explain(new Error(newer)).message, /Reverting would lose the newer text/);
  assert.deepEqual(explain(new Error("The disk is full.")), { message: "The disk is full." });
  assert.equal(explain(null).message, "No reason was given.");
});

test("why commits were not pushed is a sentence, with git's whole text kept", () => {
  const bundle = 'Git bundle "notes" (/work/notes)';
  for (const [text, message] of [
    [
      `not pushed: ${bundle}: could not fetch origin; nothing pulled. fatal: '/gone.git'`,
      /^origin could not be reached/,
    ],
    [
      "git push failed: ssh: connect to host git.example port 22\nfatal: Could not read",
      /^origin could not be reached/,
    ],
    ["git push failed: unknown error", /^origin could not be reached/],
    ["git push failed: fatal: could not read Username for 'https://git.example'", /^origin refused access/],
    ["git push failed: [rejected] (fetch first)", /^origin has newer commits/],
    ["git push failed: [remote rejected] (pre-receive hook declined)", /^Git could not push the commits/],
    ["not pushed: topic is not on origin", /^origin has no branch “topic” yet/],
    [
      `not pushed: ${bundle}: merging the upstream conflicts in knowledge/a.md; the branch was left where it was.`,
      /^Newer commits on origin conflict with yours in knowledge\/a\.md\./,
    ],
    [`not pushed: ${bundle}: HEAD is detached; check out a branch`, /^Git could not push the commits/],
  ]) {
    const said = explain(new Error(text));
    assert.match(said.message, message);
    assert.equal(said.original, text);
  }
});

test("what a form got wrong names the field, and says what to type", () => {
  const said = (text) => {
    const { about, message } = explain(new Error(text));
    return [about, message];
  };
  assert.deepEqual(said("Local path not found: /work/notes"), ["location", "There is no folder at /work/notes."]);
  assert.deepEqual(said('Invalid npm package name: "not a thing" contains invalid characters.'), [
    "location",
    "This is not a folder, a Git address, an npm package or a website.",
  ]);
  assert.deepEqual(said('Bundle name "notes" already exists.'), ["name", "A bundle called “notes” already exists."]);
  const refused = (key, why) => said(`Invalid value for ${key}:\n  - ${key}: ${why}`);
  assert.deepEqual(refused("archiveRetentionDays", "Too small: expected number to be >=0"), [
    "archiveRetentionDays",
    "Enter 0 or more.",
  ]);
  assert.deepEqual(refused("search.minScore", "Invalid input: expected number, received string"), [
    "search.minScore",
    "Enter a number.",
  ]);
  assert.deepEqual(refused("a.b", "something new"), ["a.b", "akm does not accept this value."]);
  // A download that failed is not the field's: the address can be right.
  const failed = explain(
    new Error("Failed to clone https://host.example/x: Cloning into '/tmp/x'...\nfatal: unable to access"),
  );
  assert.equal(failed.about, undefined);
  assert.equal(failed.message, "The repository could not be downloaded. Check the address and your network.");
  assert.match(failed.original, /unable to access/);
});
