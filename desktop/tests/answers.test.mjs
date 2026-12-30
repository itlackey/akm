// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What a page keeps of akm's answer when reads overlap and fail (lib/answers.svelte.ts).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { compileModule } from "svelte/compiler";

const source = await readFile(new URL("../src/lib/answers.svelte.ts", import.meta.url), "utf8");
const compiled = compileModule(stripTypeScriptTypes(source), { filename: "answers.svelte.js", generate: "server" })
  .js.code.replace('"./client"', JSON.stringify(new URL("../src/lib/client.ts", import.meta.url).href))
  .replace(/'(svelte\/[^']+)'/g, (_, name) => JSON.stringify(import.meta.resolve(name)));
const { Answer } = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

/** A read whose answers the test settles in any order. */
function controlled() {
  const waiting = [];
  const read = (signal) => new Promise((resolve, reject) => waiting.push({ resolve, reject, signal }));
  return { answer: new Answer(read), waiting };
}

test("an older response that arrives late never replaces a newer one (#1609-8)", async () => {
  const { answer, waiting } = controlled();
  const first = answer.refresh();
  const second = answer.refresh();
  assert.equal(waiting[0].signal.aborted, true);
  waiting[1].resolve("newer");
  await second;
  waiting[0].resolve("older");
  await first;
  assert.equal(answer.current, "newer");
});

test("a failure keeps what was read, and the next success takes the failure away (#1609-8)", async () => {
  const { answer, waiting } = controlled();
  const read = async (settle) => {
    const reading = answer.refresh();
    settle(waiting.at(-1));
    await reading;
  };
  await read((it) => it.resolve("idle"));
  await read((it) => it.reject(new Error("offline")));
  assert.equal(answer.current, "idle");
  assert.equal(answer.error.message, "offline");
  await read((it) => it.resolve("idle"));
  assert.equal(answer.error, null);
  // A failure of a request that a newer answer already overtook is not a lost connection.
  const slow = answer.refresh();
  const quick = answer.refresh();
  waiting.at(-1).resolve("idle");
  await quick;
  waiting.at(-2).reject(new Error("late failure"));
  await slow;
  assert.equal(answer.error, null);
  assert.equal(answer.loading, false);
});

test("opening a page again does not ask twice while a read is under way", async () => {
  const { answer, waiting } = controlled();
  answer.revisit();
  answer.revisit();
  assert.equal(waiting.length, 1);
  waiting[0].resolve("answer");
  await answer.shown();
  assert.equal(answer.current, "answer");
  answer.revisit();
  assert.equal(waiting.length, 2);
});
