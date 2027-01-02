// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Zod schema for AkmConfig — the single source of truth for the on-disk shape.
 *
 * ASSEMBLY BARREL: the individual section schemas live under `./schema/*` (one
 * cohesive module per config area — connections, harnesses, embedding, improve, sources/
 * bundles, index, search, output, feedback, workflow, setup, plus shared
 * `primitives`). This file assembles them into the top-level {@link AkmConfigShape}
 * / {@link AkmConfigSchema}, owns the cross-field {@link AkmConfigSchema.superRefine},
 * and RE-EXPORTS every section schema so all existing `./config-schema` imports
 * keep working unchanged. The decomposition is a pure structural refactor — the
 * generated `schemas/akm-config.json` is byte-identical.
 *
 * Two responsibilities:
 * 1. **Validate + transform** the raw JSON-parsed config object into the runtime
 *    `AkmConfig` shape consumed by the rest of the codebase. See `loadConfig` in `./config.ts`.
 * 2. **Reject hard-errored values** (the pre-floor source keys) at load time
 *    via `superRefine`.
 *
 * Design rules:
 * - Top-level uses `.passthrough()` so unknown future keys round-trip intact on
 *   read; `sanitizeConfigForWrite` decides what to persist.
 * - Most nested sub-objects use `.catch(undefined)` so malformed entries are
 *   silently dropped to keep cold-start working when a user has a field-level
 *   typo in an optional section.
 * - Unsupported top-level source shapes and provider kinds are hard-rejected;
 *   silently dropping them would mask user data loss.
 * - UNKNOWN-KEY POLICY: portable descriptive sections generally use
 *   passthrough so version skew round-trips newer settings. Small finite
 *   authority/toggle sections (`scheduler` and `experimental`)
 *   are strict: a misspelling there must not silently turn a
 *   safety decision off. The top level remains passthrough and warns on
 *   unknown keys.
 * - `defaultWriteTarget` resolution and similar cross-field invariants are
 *   enforced at save time via `superRefine` on the top-level schema.
 */
import { z } from "zod";
import { belowFloorRemedy, PRE_FLOOR_CONFIG_KEYS } from "../../core/migration-floor";
import { BUILTIN_IMPROVE_STRATEGY_NAMES, REMOVED_IMPROVE_STRATEGY_NAMES } from "./engine-semantics";
import { ConnectionsSchema } from "./schema/connections";
import { EmbeddingConnectionConfigSchema } from "./schema/embedding";
import { ExperimentalConfigSchema } from "./schema/experimental";
import { FeedbackConfigSchema } from "./schema/feedback";
import { HarnessesSchema } from "./schema/harnesses";
import { ImproveConfigSchema } from "./schema/improve";
import { UsageConfigSchema } from "./schema/local-state";
import { OutputConfigSchema } from "./schema/output";
import { bundleName, CURRENT_CONFIG_VERSION, nonEmptyString, nonNegativeNumber } from "./schema/primitives";
import { ProjectsSchema, RulesListSchema } from "./schema/projects";
import { SchedulerConfigSchema } from "./schema/scheduler";
import { SearchConfigSchema } from "./schema/search";
import { SetupConfigSchema } from "./schema/setup";
import { BundlesConfigSchema, RegistryConfigEntrySchema } from "./schema/sources-bundles";
import { UpgradeConfigSchema } from "./schema/upgrade";
import { WorkflowConfigSchema } from "./schema/workflow";

// ── Section re-exports (keep every `./config-schema` import path working) ────

export { ConnectionSchema, ConnectionsSchema } from "./schema/connections";
export { EmbeddingConnectionConfigSchema } from "./schema/embedding";
export { ExperimentalConfigSchema } from "./schema/experimental";
export { FeedbackConfigSchema } from "./schema/feedback";
export { HarnessesSchema } from "./schema/harnesses";
export { ImproveConfigSchema, ImproveWhereSchema } from "./schema/improve";
export {
  ConsolidateProcessConfigSchema,
  DistillProcessConfigSchema,
  ExtractProcessConfigSchema,
  ImproveProcessConfigSchema,
  ImproveProfileConfigSchema,
  MemoryInferenceProcessConfigSchema,
  ProactiveMaintenanceProcessConfigSchema,
  ReflectProcessConfigSchema,
  TriageProcessConfigSchema,
  ValidationProcessConfigSchema,
} from "./schema/improve-processes";
export { OutputConfigSchema } from "./schema/output";
export { CURRENT_CONFIG_VERSION, LlmInvocationOverridesSchema } from "./schema/primitives";
export { SchedulerConfigSchema } from "./schema/scheduler";
export { SearchConfigSchema } from "./schema/search";
export { SetupConfigSchema } from "./schema/setup";
export { BundleConfigEntrySchema, BundlesConfigSchema, RegistryConfigEntrySchema } from "./schema/sources-bundles";
export { WorkflowConfigSchema } from "./schema/workflow";

// ── Top-level AkmConfig ────────────────────────────────────────────────────

/**
 * Base object schema used both as the top-level shape and as the source of
 * truth for {@link listTopLevelConfigKeys}. {@link AkmConfigSchema} wraps this
 * with cross-field refinements (`.superRefine()`).
 *
 * All fields validate loudly — typos and shape errors throw at load time. The
 * the removed parser's warn-and-drop tolerance was a source of silent
 * configuration loss. There is no pre-schema compatibility transform.
 */
export const AkmConfigShape = {
  configVersion: z.literal(CURRENT_CONFIG_VERSION),
  // Deprecated in 0.10.261120, removed in 0.11: copy the inherited settings into the config file.
  // #945 — fleet inheritance. A filesystem path (relative to the directory of
  // the config file that declares it; `~` expands) or a `bundle//<path>` ref
  // naming an already-synced local file to deep-merge underneath this config
  // (local keys win) — the part after `//` is a plain file path relative to
  // that bundle's content root, not an asset conceptId; it needs no asset
  // type and is never indexed. No URL form: config load is synchronous and
  // runs on every invocation, and akm deliberately does not fetch network
  // resources at load time (see `registries`, never fetched until a
  // registry-touching command runs) — a URL-backed shared config should be
  // synced via `akm bundle add` (git/website) and referenced as
  // `extends: bundle//<path>` once materialized locally. Resolved in
  // `resolveExtendsChain` (./config.ts), not validated here (a bad ref
  // surfaces as a `ConfigError` at load, naming the ref).
  extends: nonEmptyString.optional().meta({ description: "A config file this one adds to.", deprecated: true }),
  connections: ConnectionsSchema.optional(),
  harnesses: HarnessesSchema.optional(),
  semanticSearchMode: z
    .enum(["off", "auto"])
    .default("off")
    .describe("Find assets by meaning as well as by words. Default: off."),
  embedding: EmbeddingConnectionConfigSchema.optional(),
  registries: z
    .array(RegistryConfigEntrySchema)
    .optional()
    .describe("The package registries akm searches and installs from."),
  // `bundles` + `defaultBundle` are the only source configuration shape. The
  // retired `stashDir`/`sources[]`/`installed[]` keys are rejected at load,
  // naming the 0.9.x `akm migrate apply` that converts them; there is no
  // runtime config translator. `defaultBundle` names the primary
  // bundle used for short-ref resolution.
  bundles: BundlesConfigSchema.optional(),
  defaultBundle: bundleName.optional().describe("The bundle akm looks in first when an asset is named without one."),
  output: OutputConfigSchema.optional(),
  defaultWriteTarget: bundleName
    .optional()
    .describe("The bundle new assets are saved in when a command or a project names none."),
  // Named places the user works on (see ./schema/projects.ts); malformed pieces are dropped at load.
  projects: ProjectsSchema.optional(),
  // The rules of a session outside every project; a project lists its own.
  rules: RulesListSchema.optional().describe("The rules that load in a folder outside every project, in this order."),
  // Settings for the akm plugins (Claude, Codex, OpenCode). The plugins read this file themselves and own
  // the keys and their validation; akm only keeps the section and never warns about what is inside it.
  plugins: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Settings of the akm plugins for Claude Code, Codex and OpenCode, each with a key of its own."),
  search: SearchConfigSchema.optional(),
  feedback: FeedbackConfigSchema.optional(),
  usage: UsageConfigSchema.optional(),
  upgrade: UpgradeConfigSchema.optional(),
  archiveRetentionDays: nonNegativeNumber
    .optional()
    .describe("Days until a suggested change nobody decided on is archived; 0 keeps it. Default: 90."),
  improve: ImproveConfigSchema.optional(),
  workflow: WorkflowConfigSchema.optional(),
  // Host-local scheduler grants. Inherited layers are stripped by
  // `resolveExtendsChain`; bundle-provided config never activates code.
  scheduler: SchedulerConfigSchema.optional(),
  setup: SetupConfigSchema.optional(),
  // D8 — explicit opt-ins for behaviour outside the stability contract. Every
  // key defaults to OFF; see `src/core/config/experimental.ts` for the readers.
  experimental: ExperimentalConfigSchema.optional(),
} as const;

export const AkmConfigBaseSchema = z.object(AkmConfigShape).passthrough();

/**
 * Per-key overrides for unsupported pre-cutover source shapes.
 */
const RETIRED_SOURCE_SHAPE_KEY_MESSAGES: Record<string, string> = {
  stashDir: "stashDir is not supported; configure `bundles`, or use `akm doctor info` to inspect current paths.",
};

export const AkmConfigSchema = AkmConfigBaseSchema.superRefine((config, ctx) => {
  const raw = config as Record<string, unknown>;
  // Only the current source shape enters the runtime. There is no config
  // compatibility path; `bundles` + `defaultBundle` fully supersede these keys.
  for (const key of PRE_FLOOR_CONFIG_KEYS) {
    if (key in raw && raw[key] !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${RETIRED_SOURCE_SHAPE_KEY_MESSAGES[key] ?? `${key} is not supported; configure the current bundles shape`} ${belowFloorRemedy("This config")}`,
      });
    }
  }
  // `defaultBundle`, when present, must name a configured bundle.
  if (config.defaultBundle !== undefined) {
    if (config.bundles === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultBundle"],
        message: "defaultBundle requires a bundles map",
      });
    } else if (!(config.defaultBundle in config.bundles)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultBundle"],
        message: `defaultBundle "${config.defaultBundle}" does not name a configured bundle`,
      });
    } else if (config.bundles[config.defaultBundle]?.enabled === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultBundle"],
        message: `defaultBundle "${config.defaultBundle}" is disabled`,
      });
    }
  }
  if (config.defaultWriteTarget !== undefined) {
    const target = config.bundles?.[config.defaultWriteTarget];
    if (!target) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultWriteTarget"],
        message: `defaultWriteTarget "${config.defaultWriteTarget}" does not name a configured bundle`,
      });
    } else if (target.enabled === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultWriteTarget"],
        message: `defaultWriteTarget "${config.defaultWriteTarget}" is disabled`,
      });
    }
  }
  const improveStrategy = config.improve?.strategy;
  if (
    improveStrategy &&
    // graph-refresh is exempt from this eager, config-load-time check: unlike
    // a plain typo, it is a specific, known retirement, and refusing it here
    // would fail every command's config load (including `akm migrate apply`,
    // the one that fixes this). `resolveImproveStrategy`
    // (src/commands/improve/improve-strategies.ts) refuses it lazily, at
    // improve-invocation time, with the same message either way.
    improveStrategy !== "graph-refresh" &&
    // The strategies removed in 0.10 (#1130) are exempt for the same reason:
    // `resolveImproveStrategy` refuses them lazily, naming `default`.
    !REMOVED_IMPROVE_STRATEGY_NAMES.includes(improveStrategy as (typeof REMOVED_IMPROVE_STRATEGY_NAMES)[number]) &&
    !BUILTIN_IMPROVE_STRATEGY_NAMES.includes(improveStrategy as (typeof BUILTIN_IMPROVE_STRATEGY_NAMES)[number]) &&
    !config.improve?.strategies?.[improveStrategy]
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["improve", "strategy"],
      message: "strategy does not name a built-in or configured improve strategy",
    });
  }
  // defaultWriteTarget must name a configured source. Sources are `bundles`
  // keys, so it must name a bundle. With no bundles configured, error out
  // instead of silently accepting (there is no implicit "first writable"
  // fallback).
  if (config.defaultWriteTarget !== undefined) {
    const knownNames = Object.keys(config.bundles ?? {});
    if (knownNames.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultWriteTarget"],
        message:
          `defaultWriteTarget "${config.defaultWriteTarget}" cannot be resolved: no bundles configured. ` +
          "Add at least one entry to `bundles` first.",
      });
    } else if (!knownNames.includes(config.defaultWriteTarget)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultWriteTarget"],
        message: `defaultWriteTarget "${config.defaultWriteTarget}" does not match any configured bundle: ${knownNames.map((n) => `"${n}"`).join(", ")}.`,
      });
    }
  }
});

/** Canonical inferred type. Mirrors the runtime `AkmConfig` shape. */
export type AkmConfigParsed = z.output<typeof AkmConfigSchema>;

// ── Validation helpers ──────────────────────────────────────────────────────

export interface ConfigValidationIssue {
  path: string;
  message: string;
}

/**
 * Validate a raw object against {@link AkmConfigSchema}. Returns a structured
 * result so callers can render errors as a list (instead of throwing on the
 * first issue).
 */
export function validateConfigShape(
  raw: unknown,
): { ok: true; value: AkmConfigParsed; errors: [] } | { ok: false; errors: ConfigValidationIssue[] } {
  const result = AkmConfigSchema.safeParse(raw);
  if (result.success) {
    return { ok: true, value: result.data, errors: [] };
  }
  return {
    ok: false,
    errors: result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

// ── Top-level key listing (for hint messages) ───────────────────────────────

/**
 * Return the sorted list of top-level config keys recognized by the schema.
 * Used by error hints so the list stays in sync with the schema automatically
 * (#460).
 */
export function listTopLevelConfigKeys(): string[] {
  return Object.keys(AkmConfigShape).sort();
}
