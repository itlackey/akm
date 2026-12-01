// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The migrator entry that the `akm upgrade` of an older release spawns after it
 * installs (`dist/scripts/akm-migrate.js apply`), importable without side
 * effects. `scripts/akm-migrate.ts` is the executable shim around it, and the
 * compiled standalone binary (`scripts/akm-standalone.ts`) dispatches here directly:
 * importing the shim from inside a single-file bundle trips its "am I the
 * entry module" guard, and the plan is printed -- and apply run -- twice.
 */

import fs from "node:fs";
import path from "node:path";
import { EXIT_CODES, runWithJsonErrors } from "../../src/cli/shared";
import { UsageError } from "../../src/core/errors";
import { type CombinedMigrationPlan, runMigration } from "../../src/migrate/run";

function printPlan(plan: CombinedMigrationPlan): void {
  console.log(JSON.stringify(plan));
  // `runMigration` does not throw for one step's own anomaly — it records
  // the step in `plan.failedSteps` and folds `status` to "blocked" instead,
  // so a poisoned step already lands here as an ordinary blocked plan
  // (GENERAL/1) rather than an uncaught throw reaching `runWithJsonErrors`
  // and exiting INTERNAL(70) with no plan printed.
  if (plan.status === "blocked") process.exitCode = EXIT_CODES.GENERAL;
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const [command, ...rest] = args;
  switch (command) {
    case "status": {
      const unknown = rest.find((arg) => arg.startsWith("-"));
      if (unknown !== undefined) throw new UsageError(`\`status\` does not accept ${unknown}.`, "INVALID_FLAG_VALUE");
      printPlan(await runMigration({ apply: false, taskFiles: rest.map((file) => path.resolve(file)) }));
      return;
    }
    case "apply": {
      const unknown = rest.find((arg) => arg.startsWith("-"));
      if (unknown !== undefined) throw new UsageError(`\`apply\` does not accept ${unknown}.`, "INVALID_FLAG_VALUE");
      printPlan(await runMigration({ apply: true, taskFiles: rest.map((file) => path.resolve(file)) }));
      return;
    }
    default:
      throw new UsageError("Choose `status [<file>...]` or `apply [<file>...]`.", "MISSING_REQUIRED_ARGUMENT");
  }
}

/** The first `name` (`name.exe` on Windows) on `PATH`. */
function findOnPath(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const names = process.platform === "win32" ? [`${name}.exe`, name] : [name];
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const candidate of names.map((file) => path.join(dir, file))) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  return undefined;
}

/**
 * FLOOR(0.11.0): an older release's `akm upgrade` runs this file as `<runtime> <package>/dist/scripts/akm-migrate.js`,
 * not through the package's `akm` launcher, so the scheduler row the migration writes would run
 * `<runtime> <package>/dist/cli.js`, which akm takes for a source checkout. Name the package's launcher as `dist/akm`
 * names itself (`AKM_LAUNCHER_PATH`, `AKM_LAUNCHER_NODE`, read by `resolveAkmInvocation`), when it is there and a
 * Node is found.
 */
export function adoptPackageLauncher(entryFile: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env.AKM_LAUNCHER_PATH?.trim()) return;
  const launcher = path.resolve(path.dirname(entryFile), "..", "akm");
  if (!fs.existsSync(launcher)) return;
  const node = env.AKM_LAUNCHER_NODE?.trim() || (process.versions.bun ? findOnPath("node", env) : process.execPath);
  if (!node) return;
  env.AKM_LAUNCHER_PATH = launcher;
  env.AKM_LAUNCHER_NODE = node;
}

/** Run {@link main} as an executable: an error becomes the JSON envelope on stderr. */
export async function runMain(args = process.argv.slice(2)): Promise<void> {
  await runWithJsonErrors(() => main(args));
}
