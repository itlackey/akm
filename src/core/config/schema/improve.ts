// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Top-level `improve` config section (salience, state GC, strategies). Retired
 * keys (`salience.replayBudget`, `salienceThreshold`, `collapseDetector`, `utilityDecay`) are
 * tolerated as unknown keys.
 */
import { z } from "zod";
import { ImproveProfileConfigSchema } from "./improve-processes";
import {
  connectionName,
  engineName,
  harnessName,
  LlmInvocationOverridesSchema,
  nonEmptyString,
  nonNegativeNumber,
  positiveInt,
} from "./primitives";

// ── Improve top-level (event retention, salience, state GC) ────────────────

const ImproveSalienceSchema = z.object({}).passthrough();

// Orphan-GC pass (lean by design: one config gate).
// The pass ALWAYS runs and ALWAYS reports counts (via the `asset_state_gc`
// event); this gate controls ONLY whether it actually deletes rows whose
// `missing_since` has been past the grace window (`STATE_GC_GRACE_MS`, 7
// days — a named constant, not configurable) for longer than that window.
const ImproveStateGcSchema = z
  .object({
    /**
     * Actually DELETE `asset_salience` / `asset_outcome` rows once they have
     * been unresolvable for longer than the grace window. Default false: the
     * event's `pending` counts show what a delete would remove. Deprecated;
     * removed in 0.11 (see STABILITY.md).
     */
    collect: z
      .boolean()
      .optional()
      .meta({ description: "Delete the learning state of assets that are gone.", deprecated: true }),
  })
  .passthrough();

/**
 * Where one improve call runs: a connection or a harness, the model (an alias or
 * a name), inference settings and a timeout. Strategies say which processes run;
 * this says where, whichever strategy is selected.
 */
export const ImproveWhereSchema = z
  .object({
    connection: connectionName
      .optional()
      .describe("The connection this part of improve uses, over improve.connection."),
    harness: harnessName.optional().describe("The harness this part of improve runs on, over improve.harness."),
    model: nonEmptyString.optional().describe("The model this part of improve uses: an alias or a model's name."),
    llm: LlmInvocationOverridesSchema.optional(),
    timeoutMs: z
      .union([positiveInt, z.null()])
      .optional()
      .describe("How long one model call of this part of improve may take, in milliseconds; null for no limit."),
  })
  .passthrough();

/** The improve processes that make a model call; `proactiveMaintenance` makes none, so it has no place to run. */
const ImproveProcessesSchema = z
  .object({
    reflect: ImproveWhereSchema.optional(),
    distill: ImproveWhereSchema.optional(),
    consolidate: ImproveWhereSchema.optional(),
    memoryInference: ImproveWhereSchema.optional(),
    extract: ImproveWhereSchema.optional(),
    validation: ImproveWhereSchema.optional(),
    triage: ImproveWhereSchema.optional(),
  })
  .passthrough();

export const ImproveConfigSchema = z
  .object({
    /**
     * `false`: background learning is off on this host. `akm improve` and `akm proposal extract` do nothing, whoever
     * runs them. `akm setup --learning off` writes it and `on` removes it. Absent means on.
     */
    enabled: z
      .boolean()
      .optional()
      .describe("Background learning: improve assets and learn from sessions. Default: true."),
    strategy: engineName.optional().describe("The strategy akm improve runs when a run names none."),
    connection: connectionName.optional().describe("The connection all of improve's model work uses."),
    harness: harnessName.optional().describe("The harness all of improve's model work runs on."),
    /** Where each improve process runs, over `connection` / `harness` above. */
    processes: ImproveProcessesSchema.optional(),
    /** Where the judge of the reflect and distill quality gates runs, over `connection` / `harness` above (not over the process's own settings, which are the writer's). */
    qualityGate: ImproveWhereSchema.optional().meta({ deprecated: true }),
    strategies: z.record(engineName, ImproveProfileConfigSchema).optional(),
    eventRetentionDays: nonNegativeNumber
      .optional()
      .describe("Days to keep akm's event history; 0 keeps it all. Default: 90."),
    salience: ImproveSalienceSchema.optional(),
    stateGc: ImproveStateGcSchema.optional(),
  })
  .passthrough();
