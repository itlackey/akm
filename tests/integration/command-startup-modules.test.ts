// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A command loads its own code and no other command's. Read from the modules a real process loaded, because a static
 * import added anywhere on the way undoes it for every command without failing anything else.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { main } from "../../src/cli";
import { loadSubCommand } from "../../src/cli/command-traits";
import { concurrentMap } from "../../src/core/concurrent";
import { withIsolatedAkmStorage } from "../_helpers/sandbox";

const repoRoot = path.resolve(import.meta.dir, "..", "..");

let storage: ReturnType<typeof withIsolatedAkmStorage>;
let preload: string;
let modulesFile: string;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  modulesFile = path.join(storage.root, "modules.json");
  preload = path.join(storage.root, "preload.ts");
  fs.writeFileSync(
    preload,
    `import fs from "node:fs";
process.on("exit", () => fs.writeFileSync(${JSON.stringify(modulesFile)}, JSON.stringify(Object.keys(require.cache))));`,
  );
});

afterEach(() => {
  storage.cleanup();
});

async function akm(args: readonly string[], flags: readonly string[] = []): Promise<{ code: number; stderr: string }> {
  const child = Bun.spawn(["bun", ...flags, path.join(repoRoot, "src/cli.ts"), ...args], {
    cwd: storage.root,
    env: { ...process.env },
    stdout: "ignore",
    stderr: "pipe",
    stdin: "ignore",
  });
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return { code, stderr };
}

/** The files of `src/` and the npm packages a run of `akm <args>` loaded. */
async function loadedBy(...args: string[]): Promise<{ files: string[]; packages: string[] }> {
  expect(await akm(args, ["--preload", preload])).toEqual({ code: 0, stderr: expect.any(String) });
  const modules = (JSON.parse(fs.readFileSync(modulesFile, "utf8")) as string[]).map((file) =>
    path.relative(repoRoot, file).replaceAll("\\", "/"),
  );
  const packages = modules.flatMap((file) => /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file)?.[1] ?? []);
  return { files: modules.filter((file) => file.startsWith("src/")), packages: [...new Set(packages)] };
}

const commandFiles = (files: string[]) => files.filter((file) => /-cli\.ts$/.test(file));

describe("what a command loads", () => {
  test("--version loads no command, no config schema, no store of state and no package but citty", async () => {
    const { files, packages } = await loadedBy("--version");
    expect(commandFiles(files)).toEqual([]);
    expect(files).not.toContain("src/core/config/config.ts");
    expect(files).not.toContain("src/storage/state-db.ts");
    expect(packages).toEqual(["citty"]);
    expect(files.length).toBeLessThan(100);
  });

  test("hints, which prints a text akm carries, loads its own file on top", async () => {
    const { files, packages } = await loadedBy("hints");
    expect(commandFiles(files)).toEqual(["src/commands/hints-cli.ts"]);
    expect(files).not.toContain("src/core/config/config.ts");
    expect(packages).toEqual(["citty"]);
    expect(files.length).toBeLessThan(100);
  });

  test("search loads one command file, and neither the website crawler nor its parsers", async () => {
    const { files, packages } = await loadedBy("search", "anything");
    expect(commandFiles(files)).toEqual(["src/commands/read/search-cli.ts"]);
    expect(files.filter((file) => file.startsWith("src/sources/snapshot-fetchers/website"))).toEqual([]);
    expect(packages).not.toContain("turndown");
    expect(packages).not.toContain("fast-xml-parser");
  });
});

test("every command loads as the first one of a process", async () => {
  // Each command file is now an entry of the module graph: an import cycle that starts elsewhere no longer hides one
  // that fails when entered here.
  const names = Object.keys(main.subCommands ?? {});
  expect(names.length).toBeGreaterThan(30);
  const failed = await concurrentMap(
    names,
    async (name) => {
      const { code, stderr } = await akm([name, "--help"]);
      return code === 0 ? undefined : `${name}: ${stderr}`;
    },
    4,
  );
  expect(failed.filter(Boolean)).toEqual([]);
}, 60_000);

test("a command still to import is refused, not read as one without flags", async () => {
  const { subCommandOf } = await import("../../src/cli/command-traits");
  const group = { subCommands: { late: async () => ({ meta: { name: "late" } }) } };
  expect(() => subCommandOf(group as never, "late")).toThrow('The command "late" was read before it was imported.');
  await loadSubCommand(group as never, "late");
  expect(subCommandOf(group as never, "late")).toEqual({ meta: { name: "late" } } as never);
});
