// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `akm-migrate` command surface, importable without side effects.
 * `scripts/akm-migrate.ts` is the executable shim around it, and the compiled
 * standalone binary (`scripts/akm-standalone.ts`) dispatches here directly:
 * importing the shim from inside a single-file bundle trips its "am I the
 * entry module" guard, and the plan is printed -- and apply run -- twice.
 */

import path from "node:path";
import { EXIT_CODES, runWithJsonErrors } from "../../src/cli/shared";
import { UsageError } from "../../src/core/errors";
import { type CombinedMigrationPlan, runMigration } from "../../src/migrate/run-migrate";
import helpText from "./help.txt" with { type: "text" };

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
    case "--help":
    case "-h":
    case "help":
      console.log(helpText.trimEnd());
      return;
    case "status": {
      const unknown = rest.find((arg) => arg.startsWith("-"));
      if (unknown !== undefined) throw new UsageError(`\`status\` does not accept ${unknown}.`, "INVALID_FLAG_VALUE");
      printPlan(await runMigration({ apply: false, taskFiles: rest.map((file) => path.resolve(file)) }));
      return;
    }
    case "apply": {
      const unknown = rest.find((arg) => arg.startsWith("-") && arg !== "--dry-run");
      if (unknown !== undefined) throw new UsageError(`\`apply\` does not accept ${unknown}.`, "INVALID_FLAG_VALUE");
      const taskFiles = rest.filter((arg) => arg !== "--dry-run").map((file) => path.resolve(file));
      printPlan(await runMigration({ apply: !rest.includes("--dry-run"), taskFiles }));
      return;
    }
    default:
      throw new UsageError("Choose `status [<file>...]` or `apply [<file>...]`.", "MISSING_REQUIRED_ARGUMENT");
  }
}

/** Run {@link main} as an executable: an error becomes the JSON envelope on stderr. */
export async function runMain(args = process.argv.slice(2)): Promise<void> {
  await runWithJsonErrors(() => main(args));
}
