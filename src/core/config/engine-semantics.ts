// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export const ENGINE_NAME_PATTERN_SOURCE = "^(?!akm-)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$";

export const BUILTIN_IMPROVE_STRATEGY_NAMES = ["default", "consolidate"] as const;

/**
 * Built-in strategies removed in 0.10 (#1130, #1129). A user-defined strategy of the
 * same name still resolves (it inherits `default`); naming one with no such
 * block fails at resolution, not at config load.
 */
export const REMOVED_IMPROVE_STRATEGY_NAMES = [
  "quick",
  "thorough",
  "catchup",
  "reflect-distill",
  "proactive-maintenance",
] as const;

/** What an improve process is, in plan order. One row per process; every list of process names derives from this table. */
interface ProcessSpec {
  /** `own`: the process makes its own model calls. `judgment`: its calls are its judgment's. `none`: it makes no model call. */
  readonly modelCalls: "own" | "judgment" | "none";
  /** The name its model calls are attributed to in the usage report; absent when it makes none of its own. */
  readonly stageLabel?: string;
  /** The autonomy lane (`experimental.improveAutonomy`) that gates the process, if one does. */
  readonly autonomyLane?: string;
}

export const PROCESS_SPECS = {
  reflect: { modelCalls: "own", stageLabel: "reflect" },
  distill: { modelCalls: "own", stageLabel: "distill" },
  consolidate: { modelCalls: "own", stageLabel: "consolidate" },
  memoryInference: { modelCalls: "own", stageLabel: "memory-inference", autonomyLane: "memoryInference" },
  extract: { modelCalls: "own", stageLabel: "session-extraction" },
  validation: { modelCalls: "own", stageLabel: "validation" },
  triage: { modelCalls: "judgment" },
  proactiveMaintenance: { modelCalls: "none" },
} as const satisfies Record<string, ProcessSpec>;

type Specs = typeof PROCESS_SPECS;
type ProcessName = keyof Specs;
type EngineProcessName = { [K in ProcessName]: Specs[K]["modelCalls"] extends "none" ? never : K }[ProcessName];

export function processSpec(name: ProcessName): ProcessSpec {
  return PROCESS_SPECS[name];
}

/** Every improve process, in plan order: the model-calling processes and `proactiveMaintenance`, which makes no model call. */
export const IMPROVE_PROCESS_NAMES = Object.keys(PROCESS_SPECS) as ProcessName[];

/**
 * The improve processes that make model calls, so each runs on a connection or
 * harness. Triage's is its judgment's; each of the others makes the process's own calls.
 */
export const IMPROVE_ENGINE_PROCESSES = IMPROVE_PROCESS_NAMES.filter(
  (name): name is EngineProcessName => processSpec(name).modelCalls !== "none",
);

/** The usage-report stage name of each process that makes its own model calls. */
export const STAGE_LABELS = Object.fromEntries(
  IMPROVE_PROCESS_NAMES.flatMap((name) => {
    const { stageLabel } = processSpec(name);
    return stageLabel === undefined ? [] : [[name, stageLabel]];
  }),
) as {
  [K in ProcessName as Specs[K] extends { stageLabel: string } ? K : never]: Specs[K] extends { stageLabel: infer L }
    ? L
    : never;
};
