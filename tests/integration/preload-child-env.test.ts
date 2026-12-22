// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";

// The preload puts a `crontab` stand-in first on PATH and repoints HOME; a child started without an `env` option must see both.
const script = 'printf \'%s\\n%s\\n%s\' "$PATH" "$HOME" "$LATE_VALUE"';

test("Bun.spawn and Bun.spawnSync children get the environment the tests have now", async () => {
  process.env.LATE_VALUE = "set-after-startup";
  try {
    const expected = `${process.env.PATH}\n${process.env.HOME}\nset-after-startup`;
    expect(Bun.spawnSync(["sh", "-c", script]).stdout.toString()).toBe(expected);
    expect(Bun.spawnSync({ cmd: ["sh", "-c", script] }).stdout.toString()).toBe(expected);
    const child = Bun.spawn(["sh", "-c", script], { stdout: "pipe" });
    expect(await new Response(child.stdout).text()).toBe(expected);
  } finally {
    delete process.env.LATE_VALUE;
  }
});

test("an env option the caller passes is kept", () => {
  const result = Bun.spawnSync(["sh", "-c", 'printf %s "$ONLY"'], { env: { ONLY: "mine" } });
  expect(result.stdout.toString()).toBe("mine");
});
