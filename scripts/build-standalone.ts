#!/usr/bin/env bun
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Build a native standalone akm binary with Bun AOT. --target checks the build host.
 *
 *   bun scripts/build-standalone.ts --outfile <path> [--target <bun-target>] [--version <v>]
 *
 * The binary embeds no native addons. Local semantic search loads ONNX Runtime from
 * akm's cache, where `akm setup` or the first local embedding fetches it
 * (`src/llm/embedders/onnx-runtime.ts`).
 */

import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { outfile: { type: "string" }, target: { type: "string" }, version: { type: "string" } },
});
if (!values.outfile) {
  console.error("usage: bun scripts/build-standalone.ts --outfile <path> [--target <bun-target>] [--version <v>]");
  process.exit(2);
}

const platform = process.platform === "win32" ? "windows" : process.platform;
const host = `bun-${platform}-${process.arch}`;
if (values.target && values.target !== host) {
  throw new Error(`Bun AOT cannot cross-compile ${values.target} on ${host}. Run the build on the target platform.`);
}

const result = await Bun.build({
  entrypoints: ["./scripts/akm-standalone.ts"],
  // Splitting keeps the dynamically imported prompt library (src/cli/clack.ts) out of the startup chunk. A single
  // bundle hoists its imports even for a dynamic import, and clack's `node:process` import would make an
  // inherited pipe non-blocking at startup.
  splitting: true,
  // The standalone uses bun:sqlite. Leave Node's optional native binding out of the executable.
  external: ["better-sqlite3"],
  compile: {
    outfile: values.outfile,
    aot: true,
    trim: true,
    // Frozen task scripts and custom wiki fetchers are loaded at runtime.
    aotAllowCodeFromDisk: true,
    // AOT defaults to ignoring .env. Preserve the standalone CLI's existing behavior.
    autoloadDotenv: true,
  },
  ...(values.version ? { define: { AKM_VERSION: JSON.stringify(values.version) } } : {}),
});
if (!result.success) {
  for (const log of result.logs) console.error(String(log));
  process.exit(1);
}
