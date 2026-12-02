// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Cloning a git bundle runs `git clone` with terminal prompts off: a private repository with no credential fails at
 * once instead of asking for a username on the terminal until the timeout.
 */

import { afterEach, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as gitRun from "../../../src/core/git-run";
import { cloneRepository } from "../../../src/sources/providers/git-checkout";
import { withEnv } from "../../_helpers/sandbox";

// A server that asks for a password on every request. It runs in its own process: `ls-remote` blocks this one.
const PASSWORD_SERVER = `const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
  new Response("", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="test"' } }) });
console.log(server.port);`;

let server: ReturnType<typeof Bun.spawn> | undefined;
afterEach(() => {
  server?.kill();
  server = undefined;
});

test("git clone runs with terminal prompts off", async () => {
  server = Bun.spawn([process.execPath, "-e", PASSWORD_SERVER], { stdout: "pipe" });
  const { value } = await (server.stdout as ReadableStream<Uint8Array>).getReader().read();
  const port = new TextDecoder().decode(value).trim();
  const runGit = spyOn(gitRun, "runGit");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "akm-clone-prompts-"));
  try {
    // No askpass program and no system credential helper: git's only way to ask is the terminal.
    await withEnv({ GIT_ASKPASS: undefined, SSH_ASKPASS: undefined, GIT_CONFIG_NOSYSTEM: "1" }, async () => {
      expect(() =>
        cloneRepository(`http://127.0.0.1:${port}/private.git`, null, path.join(parent, "private")),
      ).toThrow();
    });

    const call = runGit.mock.calls.findIndex(([args]) => args[0] === "clone");
    expect(call).toBeGreaterThanOrEqual(0);
    const result = runGit.mock.results[call]?.value as ReturnType<typeof gitRun.runGit>;
    expect(result.stderr).toContain("terminal prompts disabled");
  } finally {
    runGit.mockRestore();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
