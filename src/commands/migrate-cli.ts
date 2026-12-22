// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { defineGroupCommand, defineJsonCommand, EXIT_CODES, outputWithExitCode } from "../cli/shared";
import { UsageError } from "../core/errors";
import type { runMigration } from "../migrate/run";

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
  const runMigrationNow = run ?? (await import("../migrate/run")).runMigration;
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
  help: { section: "SYSTEM", order: 120 },
  bypassConfig: true,
  meta: {
    name: "migrate",
    description:
      "Inspect or apply pending migrations: config, state.db, version 4 tasks, named workflows and playbooks, and per-task scheduler rows",
  },
  subCommands: {
    status: defineJsonCommand({
      ownPositionals: true,
      meta: {
        name: "status",
        description:
          "Read-only check of every pending migration, including conversion of version 4 tasks, named workflows and named prose playbooks",
      },
      args: {
        files: {
          type: "positional",
          required: false,
          description: "Task or workflow files (workflows/<name>.md) to preview; prose playbooks become commands",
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
      ownPositionals: true,
      meta: {
        name: "apply",
        description:
          "Back up and apply every pending migration (`akm upgrade` runs this after an install); convert version 4 tasks and named executable workflows to version 5, and move named prose playbooks to commands",
      },
      args: {
        files: {
          type: "positional",
          required: false,
          description: "Task or workflow files (workflows/<name>.md) to convert; prose playbooks become commands",
        },
      },
      run({ args }) {
        return runMigrateSubcommand("migrate-apply", { apply: true, files: args._.map(String) });
      },
    }),
  },
  // No `defaultRun`: bare `akm migrate` is a usage error (exit 2), the
  // canonical bare-group behavior shared with every other group.
});
