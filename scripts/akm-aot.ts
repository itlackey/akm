// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { existsSync } from "node:fs";

// Bun AOT makes some built-ins read-only. Only accelerate reads that don't load authored
// scripts or wiki fetchers. Hand other invocations to the paired build before any side effects.
const args = process.argv.slice(2);
if (
  ["search", "show", "curate", "hints", "--help", "--version"].includes(args[0] ?? "") &&
  process.env.AKM_MIGRATE_ENTRY !== "1"
) {
  process.env.AKM_STANDALONE_ENTRY = "1";
  await import("../src/cli");
} else {
  const binary = process.execPath.replace(/\.aot(\.exe)?$/, "$1");
  if (binary === process.execPath || !existsSync(binary)) {
    throw new Error("Keep the .aot executable beside its matching bytecode build.");
  }
  if (process.platform !== "win32" && process.execve) process.execve(binary, [binary, ...args], process.env);
  const child = Bun.spawnSync([binary, ...args], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  process.exit(child.exitCode);
}
