// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import * as workspace from "../../src/workspace";

const ROOT = path.resolve(import.meta.dir, "..", "..");

const read = (...parts: string[]) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");

test("the Node entry re-exports the source workspace surface", () => {
  const runtime = Object.keys(workspace).sort();
  const node = read("scripts", "node-runtime", "workspace-node.mjs");
  const reexported = /^export \{([^}]*)\};/m
    .exec(node)?.[1]
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  expect(reexported?.sort()).toEqual(runtime);
});

test("the surface carries no primitive and no dispatcher", () => {
  for (const gone of [
    "handleApiRequest",
    "handleWriteRequest",
    "handleWorkspaceAction",
    "classifyWorkspaceError",
    "writeEnv",
    "withEnvSecretWrite",
    "akmClone",
  ])
    expect(Object.keys(workspace)).not.toContain(gone);
});

test("the Node entries register the text-import hook with module.registerHooks, not the deprecated module.register", () => {
  const dir = path.join(ROOT, "scripts", "node-runtime");
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".mjs"))) {
    expect(read("scripts", "node-runtime", file), file).not.toMatch(/\bregister\(/);
  }
  expect(read("scripts", "node-runtime", "text-import-hook.mjs")).toContain("registerHooks({ resolve, load });");
});
