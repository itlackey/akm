// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ParsedArgs } from "citty";
import { akmTasksRun } from "../../commands/tasks/tasks";
import { UsageError } from "../../core/errors";
import type { InputFlag } from "../../execution/input-contract";
import type { RunTaskOptions } from "../../tasks/run/task-result";
import { TASK_RUN_BOOLEAN_FLAGS, TASK_RUN_VALUE_FLAGS } from "../../tasks/task-run-reserved-flags";
import { parseStartFlags, type TaskV5Start, taskIdInStart } from "../../tasks/v5/flags";
import { GLOBAL_OUTPUT_ARGS, output, reportChildExit } from "../shared";
import { assertKnownFlags, type FlagScanCommand, scanRoot } from "../unknown-flags";

/** Shared `--bundle <bundle>` arg wired onto every task subcommand. */
export const TASK_BUNDLE_ARG = {
  bundle: {
    type: "string",
    description: "Bundle to operate on (defaults to the primary/default bundle)",
  },
} as const;

const { config: _config, ...taskOutputArgs } = GLOBAL_OUTPUT_ARGS;
export const TASK_RUN_SCHEMA = {
  configFile: false,
  args: {
    ...taskOutputArgs,
    id: { type: "positional", description: "Task id", required: true },
    ...TASK_BUNDLE_ARG,
    scheduled: { type: "boolean", description: "Internal marker for scheduler-generated runs", default: false },
  },
} as const;

// ── `akm task run` input flags — Stage 1: capture ───────────────────────────
//
// Mirrors `parseWorkflowParameterFlags` (src/commands/workflow-cli.ts:232-289)
// exactly: the CLI carries RAW string/boolean flag values to the boundary
// that knows the task's declared contract (Stage 2, src/tasks/run/load-task.ts)
// — coercion happens once, there. `akm task run`'s own declared flags
// (GLOBAL_OUTPUT_ARGS, --bundle, --scheduled) are excluded so they are never
// mistaken for inputs.

const TASK_RUN_VALUE_FLAG_SET = new Set<string>(TASK_RUN_VALUE_FLAGS);
const TASK_RUN_BOOLEAN_FLAG_SET = new Set<string>(TASK_RUN_BOOLEAN_FLAGS);

/**
 * Scan `akm task run`'s raw argv for exact-name input flags, excluding the
 * task id and every declared flag above. Input flags must come after the
 * task id (mirrors `parseWorkflowParameterFlags`'s positional rule); a bare
 * `--` is rejected, matching `workflow run`.
 */
export function parseTaskInputFlags(rawArgs: readonly string[], id: string, allowScheduled = true): InputFlag[] {
  const flags: InputFlag[] = [];
  let idSeen = false;
  for (let index = 0; index < rawArgs.length; index += 1) {
    const token = rawArgs[index] as string;
    if (token === "--") {
      throw new UsageError("`akm task run` does not accept positional arguments after `--`.", "INVALID_FLAG_VALUE");
    }
    if (!token.startsWith("-") || token === "-" || /^-\d/.test(token)) {
      if (!idSeen) {
        if (token !== id) {
          throw new UsageError("Task input flags must come after the task id.", "INVALID_FLAG_VALUE");
        }
        idSeen = true;
        continue;
      }
      throw new UsageError(`Unexpected positional task argument "${token}".`, "INVALID_FLAG_VALUE");
    }
    if (!token.startsWith("--")) continue;

    const body = token.slice(2);
    const equalsAt = body.indexOf("=");
    const name = equalsAt === -1 ? body : body.slice(0, equalsAt);
    const inlineValue = equalsAt === -1 ? undefined : body.slice(equalsAt + 1);
    if (TASK_RUN_VALUE_FLAG_SET.has(name)) {
      if (inlineValue === undefined) index += 1;
      continue;
    }
    if (name === "scheduled" && !allowScheduled) {
      throw new UsageError('Unknown flag "--scheduled".', "UNKNOWN_FLAG");
    }
    if (TASK_RUN_BOOLEAN_FLAG_SET.has(name)) continue;
    if (!idSeen) {
      throw new UsageError("Task input flags must come after the task id.", "INVALID_FLAG_VALUE");
    }

    if (inlineValue !== undefined) {
      flags.push({ name, value: inlineValue });
      continue;
    }
    const next = rawArgs[index + 1];
    if (next !== undefined && (!next.startsWith("-") || /^-\d/.test(next))) {
      flags.push({ name, value: next });
      index += 1;
    } else {
      flags.push({ name, value: true });
    }
  }
  return flags;
}

/**
 * Join each flag naming a declared value input to its value (`--who -x` becomes `--who=-x`), the one spelling
 * {@link parseTaskInputFlags} cannot mistake for a flag. The unknown-flag scan and the binder both read the result,
 * so neither takes `-x` for a flag of its own.
 */
function inlineInputValues(tokens: readonly string[], valueInputs: ReadonlySet<string>): string[] {
  const joined: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] as string;
    const next = tokens[index + 1];
    if (token.startsWith("--") && valueInputs.has(token.slice(2)) && next !== undefined) {
      joined.push(`${token}=${next}`);
      index += 1;
    } else {
      joined.push(token);
    }
  }
  return joined;
}

/** What a start of a version 5 task gave: its start flags, and its input flags as a version 4 task's are read. */
function readV5Start(rawArgs: readonly string[], id: string, allowScheduled: boolean): TaskV5Start {
  const { rest, ...start } = parseStartFlags(rawArgs);
  return { ...start, inputs: parseTaskInputFlags(rest, id, allowScheduled) };
}

/**
 * The one reader of a task's input tokens, run once the task's declared value inputs are known: each declared value
 * input is joined to its value (`--who -x` is `--who=-x`), and the tokens are checked as the command at `path` checks
 * its flags. `akm run`, `akm task run`, `akm task explain` and `akm doctor explain` all read through it.
 */
function readTaskInputTokens(
  command: { path: readonly string[]; schema: FlagScanCommand },
  rawArgs: readonly string[],
  valueInputs: ReadonlySet<string>,
): string[] {
  const joined = inlineInputValues(rawArgs, valueInputs);
  assertKnownFlags(scanRoot(command.path, command.schema), [...command.path, ...joined]);
  return joined;
}

/** What a task command hands the task layer to read its input flags and start flags once the task is known. */
export function taskInputReaders(
  command: { path: readonly string[]; schema: FlagScanCommand },
  rawArgs: readonly string[],
  id: string,
): Pick<RunTaskOptions, "inputFlags" | "start"> {
  const allowScheduled = command.path.at(-1) !== "explain";
  return {
    inputFlags: (valueInputs) =>
      parseTaskInputFlags(readTaskInputTokens(command, rawArgs, valueInputs), id, allowScheduled),
    start: (valueInputs) => readV5Start(readTaskInputTokens(command, rawArgs, valueInputs), id, allowScheduled),
  };
}

export async function executeTask(
  args: ParsedArgs<typeof TASK_RUN_SCHEMA.args>,
  rawArgs: readonly string[],
): Promise<void> {
  const id = taskIdInStart(rawArgs) ?? args.id;
  const envelope = await akmTasksRun(id, {
    scheduled: args.scheduled === true,
    ...(args.bundle !== undefined ? { target: args.bundle } : {}),
    ...taskInputReaders({ path: ["task", "run"], schema: TASK_RUN_SCHEMA }, rawArgs, id),
  });
  output("task-run", envelope);
  // Set `process.exitCode` rather than calling `process.exit`, which would
  // skip pending cleanup (this command forwards a run task's own exit code,
  // so it can be any value, not just 0/1). output() has already run and
  // this is the last statement.
  // A process the task ran that exited non-zero is that program's failure (usage counts it as `child`).
  const ran = envelope.result.status === "failed" ? envelope.result.detail?.exitCode : undefined;
  if (typeof ran === "number" && ran !== 0) reportChildExit(envelope.exitCode);
  else if (envelope.exitCode !== 0) process.exitCode = envelope.exitCode;
}
