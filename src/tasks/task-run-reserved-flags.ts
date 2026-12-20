// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm task run`'s own declared flag names, exposed as a dependency-free leaf
 * module so `src/tasks/source/input-and-schedule.ts` (the parser) can reject a
 * declared `inputs:` name that collides with one, without creating an import
 * cycle back through the CLI layer.
 *
 * `schedulerInputFlagTail` (`../tasks/scheduler-binding.ts`) and
 * `akm task run <id> --<name> <value>` both let an authored/declared input
 * NAME collide with a flag `akm task run` already binds to itself
 * (`--bundle`, `--scheduled`, …). `parseTaskInputFlags`
 * (`../cli/run/task.ts`) always treats those names as its OWN
 * flags, never as input flags — so a colliding name is either silently
 * absorbed into the wrong flag (`--bundle other-bundle` re-targets which
 * bundle the task loads from) or left as an orphaned positional token that
 * throws `Unexpected positional task argument`. Rejecting the collision at
 * DECLARATION time (in `parseInputDeclarations`) closes every path that can
 * ever reach it — a bare `akm task run --<name>`, `akm task explain
 * --<name>`, and a `schedule[i].inputs` entry (whose keys are already
 * checked against the declared contract, so a name banned here can never
 * appear there either) — instead of special-casing each caller separately.
 *
 * The CLI scanner and the task source parser both use these flags.
 */

/** Every VALUE-taking flag `akm task run` declares (GLOBAL_OUTPUT_ARGS' value flags plus `--bundle`). */
export const TASK_RUN_VALUE_FLAGS: readonly string[] = ["bundle", "format", "detail", "shape", "output"];

/** Every BOOLEAN flag `akm task run` declares, including citty's `--no-` negations of the boolean pair above. */
export const TASK_RUN_BOOLEAN_FLAGS: readonly string[] = [
  "scheduled",
  "quiet",
  "verbose",
  "help",
  "no-quiet",
  "no-verbose",
];

/** The union of the two lists above, for a single membership check against a candidate input name. */
export const TASK_RUN_RESERVED_FLAG_NAMES: ReadonlySet<string> = new Set([
  ...TASK_RUN_VALUE_FLAGS,
  ...TASK_RUN_BOOLEAN_FLAGS,
]);
