// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm migrate` runs the migrator in process: it hands the migrator the
 * subcommand's mode and named files, emits the plan through the output
 * pipeline, and exits 1 for a blocked plan. The migrator is a parameter, so
 * this proves the command with a stand-in.
 */

import { afterEach, expect, spyOn, test } from "bun:test";
import path from "node:path";
import { EXIT_CODES } from "../../src/cli/shared";
import { takeUsageOutcome } from "../../src/cli/usage-kinds";
import { type RunMigration, runMigrateSubcommand } from "../../src/commands/migrate-cli";
import { ConfigError, UsageError } from "../../src/core/errors";
import type { CombinedMigrationPlan } from "../../src/migrate/run-migrate";
import { initOutputMode, resetOutputMode } from "../../src/output/context";

const priorExitCode = process.exitCode;
afterEach(() => {
  // Bun ignores `undefined` once a non-zero exit code is set, so restore `0` instead.
  process.exitCode = priorExitCode ?? 0;
  resetOutputMode();
});

function fakeMigration(plan: CombinedMigrationPlan | Error): {
  run: RunMigration;
  calls: Parameters<RunMigration>[0][];
} {
  const calls: Parameters<RunMigration>[0][] = [];
  return {
    calls,
    run: async (options) => {
      calls.push(options);
      if (plan instanceof Error) throw plan;
      return plan;
    },
  };
}

function capture(): { logs: string[]; errs: string[]; restore: () => void } {
  initOutputMode(["--format", "json"]);
  const logs: string[] = [];
  const errs: string[] = [];
  // stdout is captured at the stream, exactly like stderr below: result
  // documents go through `writeStdout` (src/output/stdout.ts), not
  // `console.log`, because Bun's `console.log` truncates a payload larger than
  // the pipe buffer at 64 KiB.
  const log = spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    logs.push(String(chunk));
    return true;
  }) as never);
  const err = spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
    errs.push(String(chunk));
    return true;
  }) as never);
  return {
    logs,
    errs,
    restore: () => {
      log.mockRestore();
      err.mockRestore();
    },
  };
}

test("status runs the migrator read-only and emits its plan at exit 0", async () => {
  const plan: CombinedMigrationPlan = {
    schemaVersion: 1,
    status: "current",
    blockers: [],
    stateMigrations: { pending: [] },
  };
  const { run, calls } = fakeMigration(plan);
  const out = capture();
  try {
    await runMigrateSubcommand("migrate-status", { apply: false, files: [] }, run);
  } finally {
    out.restore();
  }
  expect(calls).toEqual([{ apply: false, taskFiles: [] }]);
  expect(JSON.parse(out.logs.join("\n"))).toEqual({ ...plan, ok: true });
  expect(process.exitCode).toBe(priorExitCode);
});

test("apply hands the migrator the named files as absolute paths", async () => {
  const { run, calls } = fakeMigration({ schemaVersion: 1, status: "current", blockers: [] });
  const out = capture();
  try {
    await runMigrateSubcommand("migrate-apply", { apply: true, files: ["tasks/nightly.yml"] }, run);
  } finally {
    out.restore();
  }
  expect(calls).toEqual([{ apply: true, taskFiles: [path.resolve("tasks/nightly.yml")] }]);
});

test("a blocked plan is emitted, exits 1, and usage records MIGRATION_BLOCKED", async () => {
  const plan: CombinedMigrationPlan = {
    schemaVersion: 1,
    status: "blocked",
    blockers: ["tasks/bad.yml: argv-array-has-no-portable-shell-string"],
  };
  const { run } = fakeMigration(plan);
  takeUsageOutcome();
  const out = capture();
  try {
    await runMigrateSubcommand("migrate-apply", { apply: true, files: [] }, run);
  } finally {
    out.restore();
  }
  expect(JSON.parse(out.logs.join("\n"))).toEqual({ ...plan, ok: false });
  expect(process.exitCode).toBe(EXIT_CODES.GENERAL);
  expect(takeUsageOutcome(EXIT_CODES.GENERAL).code).toBe("MIGRATION_BLOCKED");
});

test("a named file that looks like a flag is a usage error, and the migrator does not run", async () => {
  const { run, calls } = fakeMigration({ schemaVersion: 1, status: "current", blockers: [] });
  await expect(runMigrateSubcommand("migrate-status", { apply: false, files: ["-x"] }, run)).rejects.toThrow(
    new UsageError("`status` does not accept -x.", "INVALID_FLAG_VALUE"),
  );
  expect(calls).toEqual([]);
});

test("a migrator that throws is not caught here: the error reaches the CLI's own handler, as for any command", async () => {
  const { run } = fakeMigration(new ConfigError("Invalid config", "INVALID_CONFIG_FILE"));
  await expect(runMigrateSubcommand("migrate-apply", { apply: true, files: [] }, run)).rejects.toThrow(
    "Invalid config",
  );
});
