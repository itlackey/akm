// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { defineGroupCommand, defineJsonCommand, EXIT_CODES, outputWithExitCode } from "../cli/shared";
import { UsageError } from "../core/errors";
import type { runMigration } from "../migrate/run-migrate";

export type RunMigration = typeof runMigration;

/**
 * `akm migrate` runs the migrator (`src/migrate/`) in this process and sends
 * its plan through the normal output pipeline, so `--format` applies; a
 * blocked plan exits 1. The migrator is imported on first use, so no other
 * command loads it. A test passes its own `run`.
 */
export async function runMigrateSubcommand(
  command: "migrate-status" | "migrate-apply",
  options: { apply: boolean; files: readonly string[] },
  run?: RunMigration,
): Promise<void> {
  const unknown = options.files.find((file) => file.startsWith("-"));
  if (unknown !== undefined) {
    const name = command === "migrate-status" ? "status" : "apply";
    throw new UsageError(`\`${name}\` does not accept ${unknown}.`, "INVALID_FLAG_VALUE");
  }
  const runMigrationNow = run ?? (await import("../migrate/run-migrate")).runMigration;
  const plan = await runMigrationNow({
    apply: options.apply,
    taskFiles: options.files.map((file) => path.resolve(file)),
  });
  const blocked = plan.status === "blocked";
  outputWithExitCode(
    command,
    plan,
    blocked ? EXIT_CODES.GENERAL : EXIT_CODES.SUCCESS,
    blocked ? "MIGRATION_BLOCKED" : undefined,
  );
}

export const migrateCommand = defineGroupCommand({
  meta: {
    name: "migrate",
    description:
      "Inspect or apply pending migrations: config, state.db, task files, and named task and workflow files to version 5",
  },
  subCommands: {
    status: defineJsonCommand({
      meta: {
        name: "status",
        description:
          "Read-only check of every pending migration; for task and workflow files named after it, what apply would convert to version 5",
      },
      args: {
        files: {
          type: "positional",
          required: false,
          description: "Task files or workflow files (workflows/<name>.md) to check for conversion to version 5",
        },
        "read-only": {
          type: "boolean",
          default: false,
          description: "Records no CLI usage, so the invocation writes nothing at all",
        },
      },
      run({ args }) {
        return runMigrateSubcommand("migrate-status", { apply: false, files: args._.map(String) });
      },
    }),
    apply: defineJsonCommand({
      meta: {
        name: "apply",
        description:
          "Back up and apply every pending migration (`akm upgrade` runs this after an install); task files named after it are converted to version 5, and a workflow file named after it (workflows/<name>.md) becomes a new task file",
      },
      args: {
        files: {
          type: "positional",
          required: false,
          description: "Task files or workflow files (workflows/<name>.md) to convert to version 5",
        },
        "dry-run": {
          type: "boolean",
          default: false,
          description: "Deprecated: use `akm migrate status`. Run the same eligibility checks without mutation.",
        },
      },
      run({ args }) {
        return runMigrateSubcommand("migrate-apply", { apply: !args.dryRun, files: args._.map(String) });
      },
    }),
  },
  // No `defaultRun`: bare `akm migrate` is a usage error (exit 2), the
  // canonical bare-group behavior shared with every other group.
});
