// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm doctor scheduler sync` and `akm doctor explain <ref>`: the replacements
 * for `task sync`/`task prune` and `task explain`/`workflow plan`. Each routes
 * to the existing handler, so its output and exit codes are the old command's.
 */

import { defineGroupCommand, defineJsonCommand } from "../cli/shared";
import { assertKnownFlags, assertNoStrayPositionals, type FlagScanCommand, scanRoot } from "../cli/unknown-flags";
import { lookupAsset } from "../core/assets/read";
import { assetType } from "../core/assets/type";
import { runTaskExplain, runTaskPrune, runTaskSync, taskPruneArgs, taskSyncArgs } from "./tasks/tasks-cli";
import { runWorkflowPlan } from "./workflow-cli";

const schedulerSyncCommand = defineJsonCommand({
  meta: {
    name: "sync",
    description:
      "Reconcile enabled task/workflow schedules with the OS scheduler (as `task sync`); --prune instead " +
      "removes owned orphan entries (as `task prune`: a dry-run preview unless --yes)",
  },
  args: {
    ...taskSyncArgs,
    dispatch: {
      type: "boolean",
      description:
        "Switch this host to one row that runs `akm task dispatch` every minute, removing its per-task rows; --no-dispatch switches back. Without either, sync keeps the host's mode",
    },
    prune: {
      type: "boolean",
      description: "Clean up scheduler entries sync can never reclaim; takes --yes and --id",
      default: false,
    },
    ...taskPruneArgs,
  },
  async run({ args }) {
    if (args.prune === true) await runTaskPrune(args);
    else await runTaskSync(args);
  },
});

export const doctorSchedulerCommand = defineGroupCommand({
  meta: { name: "scheduler", description: "Maintain the OS scheduler entries for scheduled tasks" },
  subCommands: { sync: schedulerSyncCommand },
});

function isWorkflowRef(ref: string): boolean {
  const separator = ref.indexOf("//");
  const conceptId = (separator < 0 ? ref : ref.slice(separator + 2)).trim();
  if (conceptId.startsWith("workflows/")) return true;
  // A standalone adapter can omit the type folder. Keep unqualified task ids in the task namespace.
  const asset = separator < 0 ? undefined : lookupAsset(ref);
  return asset !== undefined && assetType(asset) === "workflow";
}

export const doctorExplainCommand = defineJsonCommand({
  checksOwnFlags: true,
  configFile: false,
  meta: {
    name: "explain",
    description:
      "Print what a task (as `task explain`) or workflow (as `workflow plan`, use its asset ref) would " +
      "run, with provenance — read-only and secret-free; never executes anything",
  },
  args: {
    ref: { type: "positional", description: "Task ref or id, or a workflow asset ref", required: true },
    bundle: {
      type: "string",
      description: "Bundle to operate on (defaults to the primary/default bundle); tasks only",
    },
  },
  async run({ args, rawArgs }) {
    const path = ["doctor", "explain"];
    const schema = doctorExplainCommand as FlagScanCommand;
    if (isWorkflowRef(args.ref)) {
      const { bundle: _bundle, ...workflowArgs } = schema.args ?? {};
      const root = scanRoot(path, { args: workflowArgs });
      const argv = [...path, ...rawArgs];
      assertKnownFlags(root, argv);
      assertNoStrayPositionals(root, argv);
      await runWorkflowPlan(args.ref);
    } else {
      await runTaskExplain(args, rawArgs, { path, schema });
    }
  },
});
