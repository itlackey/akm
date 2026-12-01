// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Public config type surface for `AkmConfig` and its sub-shapes.
 *
 * The Zod schema in `./config-schema.ts` is the SINGLE SOURCE OF TRUTH: every
 * type here is DERIVED from a schema via `z.infer` / `z.output`, so the type
 * and the runtime validator cannot drift. (This finished a migration that had
 * only converted the improve/agent process shapes; the hand-written
 * connection/source/index/top-level interfaces that mirrored the schema — and
 * silently dropped new nested keys when someone forgot to update both — are
 * gone.)
 *
 * The schema values are referenced via inline `typeof import("./config-schema")`
 * type queries rather than an `import type {...}`: this is unambiguously
 * type-only under any tsconfig/toolchain and creates no runtime import cycle
 * (config-schema imports VALID_HARNESS_IDS from here at runtime).
 *
 * The only hand-written shapes below are `SourceSpec` / `ConfiguredSource`,
 * which are RUNTIME-derived at config load and never appear on disk, so they
 * have no schema counterpart.
 */
import type { z } from "zod";
// Harness ids derive from the harness registry; nothing the registry imports
// reaches `core/config` at runtime, so there is no cycle.
import { VALID_HARNESS_IDS } from "../../integrations/harnesses";

/**
 * Canonical list of valid agent harness / platform ids, derived from the harness
 * registry so the harness `platform` check and setup's `DetectedHarness` union
 * cannot drift.
 */
export { VALID_HARNESS_IDS };

/** Union of valid harness ids, derived from {@link VALID_HARNESS_IDS}. */
export type HarnessId = (typeof VALID_HARNESS_IDS)[number];

/**
 * OpenAI-compatible embedding connection config. `credentialName` is never
 * configured: it is set on an embedding that runs on the default connection
 * (see `effectiveEmbedding`) to the name that connection's key is filed under.
 */
export type EmbeddingConnectionConfig = z.infer<typeof import("./config-schema").EmbeddingConnectionConfigSchema> & {
  readonly credentialName?: string;
};

/** A `connections.<name>` entry: an OpenAI-compatible endpoint and the models it serves. */
export type ConnectionConfig = z.infer<typeof import("./config-schema").ConnectionSchema>;

/** A `harnesses.<name>` entry: an agent program the user already has. */
export type HarnessConfig = NonNullable<z.infer<typeof import("./config-schema").HarnessesSchema>[string]>;

/**
 * Per-process config (`improve.strategies.<strategy>.processes.<process>`). Most
 * fields are process-specific — see the field comments in config-schema.ts for
 * which process each knob applies to and its default (e.g. `maxChunkSize` =
 * consolidate; `minNewSessions`/`indexSessions`/`triage` = extract).
 */
export type ImproveProcessConfig = z.infer<typeof import("./config-schema").ImproveProcessConfigSchema>;

/**
 * A named improve strategy (`improve.strategies.<name>`). Holds the per-process
 * `processes` map plus profile-level knobs (`limit`,
 * `sync`). See config-schema.ts for per-field docs.
 */
export type ImproveProfileConfig = z.infer<typeof import("./config-schema").ImproveProfileConfigSchema>;

/** A configured registry for stash discovery (`registries[]`). */
export type RegistryConfigEntry = z.infer<typeof import("./config-schema").RegistryConfigEntrySchema>;

/**
 * A single current `bundles.<slug>` entry. Carries one source descriptor
 * (`path` | `git` | `website` | `npm`),
 * optional `writable`, an optional preserved `registryId` source locator, and
 * the optional `adapter` and `root`. See config-schema.ts for the shape.
 */
export type BundleConfigEntry = z.infer<typeof import("./config-schema").BundleConfigEntrySchema>;

/**
 * SourceSpec — discriminated union describing *where* a stash comes from.
 * The on-disk config keeps the flat `{ type, path, url, ... }` shape; a
 * SourceSpec value is derived at load time and attached to ConfiguredSource.
 */
export type SourceSpec =
  | { type: "filesystem"; path: string }
  | { type: "git"; url: string; ref?: string }
  | { type: "npm"; package: string; version?: string }
  | { type: "github"; owner: string; repo: string; ref?: string }
  | { type: "website"; url: string; maxPages?: number }
  | { type: "location"; location: string }
  | { type: "local"; path: string };

/**
 * ConfiguredSource — runtime representation derived from a current bundle.
 *
 * Iteration order (see `resolveConfiguredSources()`): the `defaultBundle`
 * first, followed by the remaining bundle-map insertion order.
 */
export interface ConfiguredSource {
  /** Stable bundle identifier. */
  name: string;
  /** Provider type discriminator (mirrors `source.type`). */
  type: string;
  /** Internal derived field — not persisted to disk. */
  source: SourceSpec;
  /** Default true. When false, the entry is loaded but skipped at runtime. */
  enabled?: boolean;
  /** Whether the underlying repo accepts writes (e.g. git push). */
  writable?: boolean;
  /** Marks the configured default bundle. */
  primary?: boolean;
  /** Pass-through provider-specific options. */
  options?: Record<string, unknown>;
  /** The adapter the bundle is configured with. */
  adapterId?: string;
  /** The content root, relative to the provider's materialized content root. */
  root?: string;
}

/**
 * SourceConfigEntry is the provider-ready internal projection of one current
 * bundle descriptor. It is not an accepted top-level config shape.
 */
export interface SourceConfigEntry {
  type: string;
  path?: string;
  url?: string;
  name?: string;
  enabled?: boolean;
  writable?: boolean;
  credential?: string;
  location?: string;
  primary?: boolean;
  options?: Record<string, unknown>;
}

/** Output defaults for CLI rendering (`output`). */
export type OutputConfig = z.infer<typeof import("./config-schema").OutputConfigSchema>;

/**
 * Per-pass index configuration. Each named pass can select a connection and apply
 * bounded invocation overrides; `enabled: false` opts a pass out.
 */
export type IndexPassConfig = z.infer<typeof import("./config-schema").IndexPassConfigSchema>;

/**
 * Index-time configuration. Combines the index-wide model-work settings with
 * per-pass overrides keyed by pass name.
 */
export type IndexConfig = z.infer<typeof import("./config-schema").IndexConfigSchema>;

/** `akm improve` pipeline tuning (`improve`). See config-schema.ts for docs. */
export type ImproveConfig = z.infer<typeof import("./config-schema").ImproveConfigSchema>;

/** Where one improve call runs: `improve.processes.<name>` and `improve.qualityGate`. */
export type ImproveWhere = z.infer<typeof import("./config-schema").ImproveWhereSchema>;

/** Host-local scheduler activation configuration. */
export type SchedulerConfig = z.infer<typeof import("./config-schema").SchedulerConfigSchema>;

/**
 * The full on-disk config shape. This IS the Zod schema's output type — there
 * is no parallel hand-written interface to keep in sync.
 */
export type AkmConfig = Partial<import("./config-schema").AkmConfigParsed> &
  Pick<import("./config-schema").AkmConfigParsed, "semanticSearchMode">;
