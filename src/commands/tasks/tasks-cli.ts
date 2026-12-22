// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm task` command family. Handlers whose body is a plain
 * `runWithJsonErrors(...) + output(...)` are `defineJsonCommand`s, which emit
 * the JSON envelope (stdout/stderr/exit-code). `task run` forwards the task's
 * own exit code via `process.exitCode` (not `process.exit()`, which would skip
 * pending cleanup).
 *
 * The default improve-schedule task set ships as embedded templates under
 * src/assets/tasks/improve/ (see src/tasks/embedded.ts), seeded through the
 * interactive `akm setup` task-review step. `enable`/`disable` mutate the
 * host-local scheduler allow-list, never the task source. Every subcommand
 * shares one `--bundle <bundle>` axis.
 */

import { type ParsedArgs, parseArgs } from "citty";
import { parsePositiveIntFlag, parseTimeoutFlags } from "../../cli/parse-args";
import { executeTask, TASK_BUNDLE_ARG, TASK_RUN_SCHEMA, taskInputReaders } from "../../cli/run/task";
import { RETIRED_ENGINE_ARG, SELECTION_ARGS, selectionFromArgs } from "../../cli/selection";
import { defineGroupCommand, defineJsonCommand, EXIT_CODES, output, outputWithExitCode } from "../../cli/shared";
import type { FlagScanCommand } from "../../cli/unknown-flags";
import { UsageError } from "../../core/errors";
import { taskIdInStart } from "../../tasks/v5/flags";
import { akmTaskDispatch } from "./dispatch";
import { akmTaskExplain } from "./explain";
import {
  akmTasksAdd,
  akmTasksDisable,
  akmTasksDoctor,
  akmTasksEnable,
  akmTasksHistory,
  akmTasksPrune,
  akmTasksSync,
  akmTasksSyncPlan,
} from "./tasks";

const tasksAddCommand = defineJsonCommand({
  meta: {
    name: "add",
    description:
      "Deprecated, removed in 0.11: use `akm import <file> --type task`. Register a new scheduled task and install it in the OS scheduler",
  },
  args: {
    id: { type: "positional", description: "Task id (used as filename and scheduler entry)", required: true },
    schedule: { type: "string", description: 'Cron-style schedule, e.g. "0 9 * * *" or "@daily"', required: true },
    ...TASK_BUNDLE_ARG,
    workflow: { type: "string", description: "Workflow ref to invoke (e.g. workflows/my-flow)" },
    prompt: {
      type: "string",
      description: "Inline text prompt for the configured agent harness (asset refs and file paths are rejected)",
    },
    command: {
      type: "string",
      description:
        'Exact shell string to run on the schedule (no AI agent), e.g. "akm improve --strategy consolidate".',
    },
    ...SELECTION_ARGS,
    ...RETIRED_ENGINE_ARG,
    timeout: {
      type: "string",
      description: "Timeout as a duration (30s, 2m) or milliseconds, for prompt or command targets",
    },
    "timeout-ms": {
      type: "string",
      description: "Deprecated: use `--timeout`. Positive timeout in milliseconds for prompt or command targets",
    },
    params: { type: "string", description: "Workflow params as a JSON object" },
    name: { type: "string", description: "Human-readable name for the task" },
    "when-to-use": { type: "string", description: "Guidance on when this task runs or should be used" },
    description: { type: "string", description: "Human-readable description" },
    tags: { type: "string", description: "Comma-separated tags" },
    disabled: { type: "boolean", description: "Register but leave disabled in the OS scheduler", default: false },
    force: { type: "boolean", description: "Overwrite an existing task with the same id", default: false },
    rebind: {
      type: "boolean",
      description: "Also point the bundle's installed scheduler rows at this akm invocation (as `task sync --rebind`)",
      default: false,
    },
  },
  async run({ args }) {
    const result = await akmTasksAdd({
      id: args.id,
      schedule: args.schedule,
      target: args.bundle,
      workflow: args.workflow,
      prompt: args.prompt,
      command: args.command,
      ...selectionFromArgs(args),
      timeoutMs: parseTimeoutFlags(
        args.timeout,
        args["timeout-ms"] === undefined ? undefined : parsePositiveIntFlag(args["timeout-ms"]),
      ),
      params: args.params,
      name: args.name,
      when_to_use: args["when-to-use"],
      description: args.description,
      tags: args.tags
        ? args.tags
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
      disabled: args.disabled === true,
      force: args.force === true,
      rebind: args.rebind === true,
    });
    output("task-add", result);
  },
});

export const tasksRunCommand = defineJsonCommand({
  checksOwnFlags: true,
  meta: {
    name: "run",
    description:
      "Deprecated, removed in 0.11: use `akm run <qualified-task-ref>`. Execute a task now (this is what cron / launchd / schtasks invoke at the scheduled time)",
  },
  ...TASK_RUN_SCHEMA,
  run: ({ args, rawArgs }) => executeTask(args, rawArgs),
});

/**
 * Whether the tokens after `task` are `run <id> …`. Such a run reads the config itself, so that a scheduled one records
 * its failure to start; undeclared input flags (`--scope all`) do not change the answer.
 */
export function namesTaskToRun(taskArgs: readonly string[]): boolean {
  if (taskArgs[0] !== "run") return false;
  try {
    const parsed: ParsedArgs<typeof TASK_RUN_SCHEMA.args> = parseArgs(taskArgs.slice(1), TASK_RUN_SCHEMA.args);
    return typeof parsed.id === "string" && parsed.id.length > 0;
  } catch {
    return false;
  }
}

const tasksEnableCommand = defineJsonCommand({
  meta: { name: "enable", description: "Enable a task in this host's scheduler configuration and sync it" },
  args: {
    ref: { type: "positional", description: "Task ref or id", required: true },
    ...TASK_BUNDLE_ARG,
  },
  async run({ args }) {
    output("task-enable", await akmTasksEnable(args.ref, { target: args.bundle }));
  },
});

const tasksDisableCommand = defineJsonCommand({
  meta: { name: "disable", description: "Disable a task in this host's scheduler configuration and sync it" },
  args: {
    ref: { type: "positional", description: "Task ref or id", required: true },
    ...TASK_BUNDLE_ARG,
  },
  async run({ args }) {
    output("task-disable", await akmTasksDisable(args.ref, { target: args.bundle }));
  },
});

/**
 * #911: `task run <id>` and `task explain <ref>` take the id positionally, so
 * `task history <id>` is the natural thing to write — so a positional id
 * means the same as `--id`; giving both with different
 * values is a usage error rather than a silent pick.
 */
export function resolveTaskHistoryId(positional: string | undefined, flag: string | undefined): string | undefined {
  if (positional !== undefined && flag !== undefined && positional !== flag) {
    throw new UsageError(
      `\`akm task history\` was given two task ids: "${positional}" and --id "${flag}". Pass one.`,
      "INVALID_FLAG_VALUE",
    );
  }
  return flag ?? positional;
}

const tasksHistoryCommand = defineJsonCommand({
  meta: {
    name: "history",
    description: "Deprecated, removed in 0.11: use `akm doctor log --task <id>`. Show recent task run history",
  },
  args: {
    task: { type: "positional", description: "Task id to filter to (same as --id)", required: false },
    id: { type: "string", description: "Filter to one task id" },
    limit: { type: "string", description: "Maximum rows to return (default 50)" },
    ...TASK_BUNDLE_ARG,
  },
  async run({ args }) {
    const limit = parsePositiveIntFlag(args.limit ?? undefined);
    const id = resolveTaskHistoryId(args.task, args.id);
    const result = await akmTasksHistory({ id, limit, target: args.bundle });
    output("task-history", result);
  },
});

/**
 * #849: `task sync --dry-run`'s exit-code contract, "non-zero when the plan
 * contains removals" — factored out as a pure function (rather than left
 * inline in the command's `run()`) so it's directly unit-testable without
 * driving the whole CLI through a real scheduler backend. #867: also
 * non-zero when any source failed to parse/prepare — sync degrades (still
 * reconciles the tasks/workflows that DID parse) rather than rejecting the
 * whole set, but a dropped source must still surface as a failing exit.
 */
export function taskSyncDryRunExitCode(preview: {
  hasRemovals: boolean;
  failures?: readonly unknown[];
}): number | undefined {
  return preview.hasRemovals || (preview.failures?.length ?? 0) > 0 ? EXIT_CODES.GENERAL : undefined;
}

/** Shared with `akm doctor scheduler sync`, which reuses this handler. */
export const taskSyncArgs = {
  ...TASK_BUNDLE_ARG,
  rebind: {
    type: "boolean",
    description: "Point installed rows at this akm invocation instead of keeping their launcher",
    default: false,
  },
  "dry-run": {
    type: "boolean",
    description: "Print the reconcile plan without touching the OS scheduler; exits non-zero if it has removals",
    default: false,
  },
} as const;

export async function runTaskSync(args: {
  bundle?: string;
  rebind?: boolean;
  "dry-run"?: boolean;
  dispatch?: boolean;
}): Promise<void> {
  {
    const options = {
      rebind: args.rebind === true,
      ...(args.dispatch !== undefined ? { dispatch: args.dispatch } : {}),
    };
    if (args["dry-run"] === true) {
      const preview = await akmTasksSyncPlan({}, args.bundle, options);
      outputWithExitCode(
        "task-sync-dry-run",
        preview,
        taskSyncDryRunExitCode(preview),
        (preview.failures?.length ?? 0) > 0 ? "SCHEDULER_SYNC_FAILED" : "SCHEDULER_REMOVALS_PENDING",
      );
      return;
    }
    const result = await akmTasksSync({}, args.bundle, options);
    // #867: sync degrades — sources that failed to parse/prepare are
    // excluded from reconciliation and reported in `result.failures` rather
    // than poisoning the whole sync, but their presence must still fail
    // the command's exit code so the breakage stays visible. (#906: this key
    // matches the `--dry-run` preview's `failures` field — no separate name.)
    outputWithExitCode(
      "task-sync",
      result,
      result.failures.length > 0 ? EXIT_CODES.GENERAL : undefined,
      "SCHEDULER_SYNC_FAILED",
    );
  }
}

const tasksSyncCommand = defineJsonCommand({
  meta: {
    name: "sync",
    description:
      "Deprecated, removed in 0.11: use `akm doctor scheduler sync`. Reconcile enabled task/workflow schedules with the OS scheduler, one row at a time",
  },
  args: taskSyncArgs,
  async run({ args }) {
    await runTaskSync(args);
  },
});

const tasksDispatchCommand = defineJsonCommand({
  meta: {
    name: "dispatch",
    description:
      "Start every enabled task due this minute, then exit: what the OS scheduler runs every minute on a host in dispatch mode (`akm doctor scheduler sync --dispatch`)",
  },
  args: {},
  async run() {
    const result = await akmTaskDispatch();
    outputWithExitCode(
      "task-dispatch",
      result,
      result.failures.length > 0 ? EXIT_CODES.GENERAL : undefined,
      "TASK_DISPATCH_FAILED",
    );
  },
});

// ── `akm task explain` — read-only introspection ────────────────────────────

/** Shared with `akm doctor explain <task-ref>`, which reuses this handler. */
export async function runTaskExplain(
  args: { ref: string; bundle?: string },
  rawArgs: readonly string[],
  command: { path: readonly string[]; schema: FlagScanCommand },
): Promise<void> {
  const ref = taskIdInStart(rawArgs) ?? args.ref;
  const result = await akmTaskExplain(ref, {
    ...(args.bundle !== undefined ? { target: args.bundle } : {}),
    ...taskInputReaders(command, rawArgs, ref),
  });
  // A schedule entry the start check refuses fails the preview, as it fails `doctor scheduler sync`.
  const refused = (result.schedule as readonly { error?: string }[]).some((entry) => entry.error !== undefined);
  outputWithExitCode("task-explain", result, refused ? EXIT_CODES.GENERAL : undefined, "TASK_SCHEDULE_REFUSED");
}

const tasksExplainCommand = defineJsonCommand({
  checksOwnFlags: true,
  configFile: false,
  meta: {
    name: "explain",
    description:
      "Deprecated, removed in 0.11: use `akm doctor explain <ref>`. Print a task's source, declared inputs (with provenance), resolved target, execution settings, and " +
      "schedule bindings — read-only and secret-free; never spawns anything",
  },
  args: {
    ref: { type: "positional", description: "Task ref or id", required: true },
    ...TASK_BUNDLE_ARG,
  },
  async run({ args, rawArgs }) {
    await runTaskExplain(args, rawArgs, { path: ["task", "explain"], schema: tasksExplainCommand as FlagScanCommand });
  },
});

const tasksDoctorCommand = defineJsonCommand({
  meta: {
    name: "doctor",
    description:
      "Deprecated, removed in 0.11: use `akm doctor`. Report the active scheduler backend, akm bin path, log dir, and supported schedule subset",
  },
  args: {},
  async run() {
    const result = await akmTasksDoctor();
    output("task-doctor", result);
  },
});

/**
 * #851: `akm task prune`'s exit-code contract mirrors `task sync --dry-run`'s
 * (`taskSyncDryRunExitCode` above) — non-zero whenever the preview lists
 * removals the invocation didn't (or couldn't, without `--yes`) execute, so
 * `akm task prune` is usable as a CI/health check the same way `sync
 * --dry-run` is.
 */
export function taskPruneExitCode(result: { dryRun: boolean; preview: { hasRemovals: boolean } }): number | undefined {
  return result.dryRun && result.preview.hasRemovals ? EXIT_CODES.GENERAL : undefined;
}

/** Shared with `akm doctor scheduler sync --prune`, which reuses this handler. */
export const taskPruneArgs = {
  yes: {
    type: "boolean",
    description: "Execute removal of every currently-computed orphan (the plan is still printed first)",
    default: false,
  },
  id: {
    type: "string",
    description: "Comma-separated scheduler binding id(s) to limit pruning to (must already be orphan candidates)",
  },
} as const;

export async function runTaskPrune(args: { yes?: boolean; id?: string }): Promise<void> {
  {
    const id = args.id
      ? args.id
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean)
      : undefined;
    const result = await akmTasksPrune({}, { yes: args.yes === true, id });
    outputWithExitCode("task-prune", result, taskPruneExitCode(result), "SCHEDULER_REMOVALS_PENDING");
  }
}

const tasksPruneCommand = defineJsonCommand({
  meta: {
    name: "prune",
    description:
      "Deprecated, removed in 0.11: use `akm doctor scheduler sync --prune`. Remove installed scheduler entries `sync` can never reclaim because they no longer resolve to a live " +
      "bundle (the bundle directory a row names is gone, or an older row's --scheduler-context descriptor " +
      "cannot be read). Defaults to a dry-run preview — zero scheduler writes. Requires --yes to remove anything; " +
      "--id narrows removal to specific binding ids (comma-separated).",
  },
  args: taskPruneArgs,
  async run({ args }) {
    await runTaskPrune(args);
  },
});

export const taskCommand = defineGroupCommand({
  help: { section: "AUTOMATION", order: 80 },
  meta: {
    name: "task",
    description:
      "Enable or disable scheduled tasks on this host (cron / launchd / schtasks). The add, run, sync, prune, doctor, history and explain subcommands are Deprecated and removed in 0.11; each help names its replacement",
  },
  subCommands: {
    add: tasksAddCommand,
    enable: tasksEnableCommand,
    disable: tasksDisableCommand,
    run: tasksRunCommand,
    explain: tasksExplainCommand,
    history: tasksHistoryCommand,
    sync: tasksSyncCommand,
    dispatch: tasksDispatchCommand,
    prune: tasksPruneCommand,
    doctor: tasksDoctorCommand,
  },
  // Bare `akm task` reports scheduler diagnostics. Deeper inspection of
  // individual tasks is the generic `akm show <bundle//tasks/id>`; listing is
  // `akm search --type task`.
  // No `defaultRun`: bare `akm task` is a usage error (exit 2), the canonical
  // bare-group behavior — owner ruling 12.
});
