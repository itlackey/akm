#!/usr/bin/env bun
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Build the standalone bytecode executable. --aot also builds a native preview beside it.
 * Local semantic search loads ONNX Runtime from akm's cache (src/llm/embedders/onnx-runtime.ts).
 */
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    outfile: { type: "string" },
    target: { type: "string" },
    version: { type: "string" },
    aot: { type: "boolean" },
  },
});
if (!values.outfile) {
  console.error(
    "usage: bun scripts/build-standalone.ts --outfile <path> [--target <bun-target>] [--version <v>] [--aot]",
  );
  process.exit(2);
}

const platform = process.platform === "win32" ? "windows" : process.platform;
const host = `bun-${platform}-${process.arch}`;
if (values.aot && values.target && values.target !== host) {
  throw new Error(`Bun AOT cannot cross-compile ${values.target} on ${host}. Run the build on the target platform.`);
}

const shared = {
  // Keep clack's node:process import out of the startup chunk. Otherwise it changes inherited pipes to non-blocking.
  splitting: true,
  ...(values.version ? { define: { AKM_VERSION: JSON.stringify(values.version) } } : {}),
};

await Bun.build({
  ...shared,
  entrypoints: ["./scripts/akm-standalone.ts"],
  // Bytecode defaults to CommonJS. The standalone entry uses top-level await.
  format: "esm",
  bytecode: true,
  minify: true,
  compile: {
    trim: true,
    outfile: values.outfile,
    ...(values.target ? { target: values.target as Bun.Build.CompileTarget } : {}),
  },
});

if (values.aot) {
  const outfile =
    process.platform === "win32" ? `${values.outfile.replace(/\.exe$/i, "")}.aot.exe` : `${values.outfile}.aot`;
  await Bun.build({
    ...shared,
    entrypoints: ["./scripts/akm-aot.ts"],
    external: ["better-sqlite3"],
    // AOT trimming removes worker threads. Keep the runtime intact even for APIs reached only at runtime.
    compile: { outfile, aot: true, trim: false, aotAllowCodeFromDisk: true, autoloadDotenv: true },
  });
}
