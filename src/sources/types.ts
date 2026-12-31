// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { TargetRow } from "../commands/targets";
import type { OkfProvenance } from "../core/adapter/types";
import type { MarkdownTocEntry } from "../core/asset/markdown";
import type { SourceKind } from "../core/config/config-types";
import type { IncludeSelectors } from "../core/include";
import type { ProjectView } from "../core/projects";
import type { SkippedIndexReport } from "../indexer/index-build";
import type { SemanticSearchStatus } from "../indexer/index-context";
import type { ScopeFilters } from "../indexer/passes/metadata";
import type { InstalledBundle, InstallKind } from "../registry/types";
import type { WorkflowExec as ProgramExecCore } from "../workflows/plan";

export type AkmSearchType = string;
export type SearchSource = "local" | "registry" | "all";
export type SearchHitSize = "small" | "medium" | "large";
export type BeliefFilterMode = "all" | "current" | "historical";
/** Existing search controls, carried through task-evidence reads. */
export interface RecallOptions {
  /** Relax named default exclusions, same as repeated --include. An empty object overrides project includes. */
  include?: IncludeSelectors;
  /** Exact scope values: AND across keys, any-of within a repeated key; CLI --filter user=…|agent=…|run=…|channel=… . */
  filters?: ScopeFilters;
  /** Same keys and match rule as `filters`, as a ranking preference: matching hits rank first, nothing is dropped; CLI --prefer. */
  prefer?: ScopeFilters;
  /** Search and curate default to current; explicit all/historical retain investigation. */
  belief?: BeliefFilterMode;
  type?: string;
  source?: SearchSource | string | string[];
}
/** Actual local ranking mode, including a semantic attempt that failed at runtime. */
export type SearchExecutionMode = "semantic" | "keyword" | "fts-fallback";
export type FragmentContextMode = "exact" | "lead";

/** Public provenance for an indexed-safe Markdown fragment selection. */
interface FragmentProvenance {
  /** Fragment-qualified selector that show resolved. */
  selectedRef?: string;
  /** Canonical parent asset ref, without a selector. */
  parentRef?: string;
  /** One-based fragment position, matching the number in opaque selectors. */
  fragmentOrdinal?: number;
  fragmentCount?: number;
  /** One-based authored source line bounds from the line-preserving safe projection. */
  startLine?: number;
  endLine?: number;
  previousRef?: string;
  nextRef?: string;
  fragmentChars?: number;
  fragmentEstimatedTokens?: number;
  parentChars?: number;
  parentEstimatedTokens?: number;
}

export interface SourceSearchHit {
  type: string;
  name: string;
  /** The asset's own title: its frontmatter `title`, else its first top-level heading. Absent when it has neither. */
  title?: string;
  /** The file that holds the asset. Absent when no file does (a secret manager's). */
  path?: string;
  ref: string;
  /** Durable fully-qualified `bundle//conceptId` of the indexed entry; `ref` is its display spelling. */
  itemRef?: string;
  origin?: string | null;
  /** Env-only: key names surfaced in search results (no values). */
  keys?: string[];
  /** Whether AKM policy allows modifying this exact owned file in place. */
  editable?: boolean;
  /** Actionable guidance when editable is false (omitted when editable) */
  editHint?: string;
  description?: string;
  tags?: string[];
  size?: SearchHitSize;
  action?: string;
  score?: number;
  whyMatched?: string[];
  run?: string;
  /**
   * Approximate tokens for the content addressed by `ref`: selected-fragment
   * size for fragment refs, otherwise parent file size. See
   * `parentEstimatedTokens` when a fragment hit also needs whole-file cost.
   */
  estimatedTokens?: number;
  /**
   * Non-fatal hit-level warnings surfaced by the indexer or a registry provider.
   * Optional; absent when there is nothing to surface. Adding
   * a value here MUST NOT change ranking — warnings are informational only.
   */
  warnings?: string[];
  /**
   * Optional asset quality marker. One of `generated`,
   * `curated`, `proposed`, or any other string the source emits. Surfaced
   * verbatim from the underlying entry. Absent when the entry has no
   * `quality` field.
   */
  quality?: string;
  beliefState?: string;
  currentBeliefRefs?: string[];
  /** Frontmatter dates as written; each is absent when the asset has none. `observed` is when the fact was seen, the others describe the file. */
  observed?: string;
  created?: string;
  updated?: string;
  expires?: string;
  /**
   * Derived-memory pointer.
   *
   * When a parent memory has a derived child indexed, the parent's search hit
   * is enriched with `expandTo` set to the child's ref (e.g.
   * `"memories/claude-prefs.derived"`). Clients can fetch the child via
   * `akm show <expandTo>` to retrieve the distilled lesson surface while the
   * parent itself remains the primary retrieval result.
   *
   * Absent when no eligible derived child exists. The child's description
   * and tags fill missing parent fields independently, including a known
   * filename-generated description or tags consisting only of generated path
   * tokens. Meaningful parent metadata is preserved.
   */
  expandTo?: string;
}

export interface RegistrySearchResultHit {
  type: "registry";
  name: string;
  id: string;
  description?: string;
  tags?: string[];
  action?: string;
  /** Ref to pass to `akm bundle add` to install this hit. */
  installRef?: string;
  score?: number;
  whyMatched?: string[];
  /** Name of the registry that provided this hit (provenance tracking) */
  registryName?: string;
  /**
   * Non-fatal hit-level warnings surfaced by the registry provider.
   * Optional; absent when there is nothing to surface. Adding a value
   * here MUST NOT change ranking — warnings are informational only.
   */
  warnings?: string[];
}

export type SearchHit = SourceSearchHit | RegistrySearchResultHit;

export interface SearchResponse {
  schemaVersion: number;
  bundleDir?: string;
  source: SearchSource;
  /** The bundles a repeated `--from` searched; absent for a single `--from`. */
  bundles?: string[];
  hits: SearchHit[];
  /**
   * How many there are to show, for a caller that shows `hits` of them (`countAll`): every eligible asset when listing;
   * for a query, the matches the search ranked.
   */
  total?: number;
  registryHits?: RegistrySearchResultHit[];
  tip?: string;
  warnings?: string[];
  /** `fts-fallback` means semantic ranking was attempted but keyword search had to serve the result. */
  searchMode?: SearchExecutionMode;
  /** The project whose defaults applied; absent when none did. */
  project?: ProjectView;
  /** Timing counters in milliseconds */
  timing?: { totalMs: number; rankMs?: number; embedMs?: number };
}

export interface WorkflowParameter {
  name: string;
  description?: string;
}

/**
 * Read-only projection of a workflow step's orchestration declarations for
 * `show` (`summarizeStepOrchestration` in src/workflows/renderer.ts).
 * `fanOut.over` carries a raw reference string from the closed
 * grammar (`params.<name>` / `steps.<id>.output…`, no `${{ }}` delimiters); the
 * full JSON Schema is reduced to a presence flag to keep show output compact.
 *
 * The step's dispatch kind is carried by FIELD PRESENCE, the same way `fanOut`
 * carries the step kind: `exec` present means the step runs a shell
 * command, and `engine`/`model` are then absent because an exec unit names no
 * connection or harness — it must never be described as running on the workflow's default one.
 */
export interface WorkflowStepOrchestrationSummary {
  engine?: string;
  model?: string;
  timeoutMs?: number | null;
  /**
   * An exec (shell) unit's dispatch. `command` is the argv verbatim — the
   * words that will actually be spawned, never shell-parsed and never clipped,
   * so what `show` prints is what runs. `passEnv` is the variable names the
   * author listed; no value is ever projected.
   *
   * The SHARED projection shape (`WorkflowExec`, `workflows/plan.ts`), not a mirror
   * of it: a field added there must not be able to reach the frozen plan while
   * silently missing from what `show` describes.
   */
  exec?: ProgramExecCore;
  fanOut?: { over: string; concurrency?: number; reducer?: string };
  hasSchema?: boolean;
  env?: string[];
  /** The child workflow ref a composing step runs, as authored. */
  workflow?: string;
  /**
   * Set by `resolveOrchestrationRefs`: the bundle-qualified ref each `${ref}`
   * token in the argv or cwd, each `env:` entry and the child `workflow:`
   * resolves to right now. Never a value or a path.
   */
  refs?: WorkflowStepRef[];
  /** The refs above that no bundle owns. */
  unresolved?: Array<Pick<WorkflowStepRef, "ref" | "in">>;
}

export interface WorkflowStepRef {
  /** The ref as written (the body of a `${…}` token, an `env:` entry, a `workflow:` value). */
  ref: string;
  /** The same ref qualified by the bundle that owns it. */
  resolved: string;
  in: "argv" | "cwd" | "env" | "workflow";
}

export interface WorkflowStepDefinition {
  id: string;
  title: string;
  instructions: string;
  completionCriteria?: string[];
  sequenceIndex?: number;
  /** Present when either peer workflow source projects orchestration for this step. */
  orchestration?: WorkflowStepOrchestrationSummary;
}

export type WorkflowRunStatus = "active" | "completed" | "blocked" | "failed";
export type WorkflowRunStepStatus = "pending" | "completed" | "blocked" | "failed" | "skipped";

export interface WorkflowRunStepState extends WorkflowStepDefinition {
  status: WorkflowRunStepStatus;
  notes?: string;
  evidence?: Record<string, unknown>;
  /** Summary of work done, captured on completion (#506). */
  summary?: string;
  completedAt?: string | null;
}

export interface WorkflowRunSummary {
  id: string;
  workflowRef: string;
  workflowEntryId?: number | null;
  workflowTitle: string;
  status: WorkflowRunStatus;
  currentStepId?: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
  params?: Record<string, unknown>;
  /** Agent harness that started the run (e.g. "claude", "opencode"), if known. */
  agentHarness?: string | null;
  /** Platform-native session id that owns the run, if known. */
  agentSessionId?: string | null;
  /** Frozen workflow plan format on this row (informational); null for historical rows. */
  planIrVersion?: number | null;
  /**
   * Resolved declared `outputs:`, present only on a completed run
   * whose plan declared any. Absent, never `null` — every pre-existing
   * envelope stays byte-identical (Stable tier).
   */
  outputs?: Record<string, unknown>;
  /** The parent run this run was spawned under; present only on a child run. */
  parentRunId?: string;
  /** The parent run's unit that spawned this run; present only on a child run. */
  spawnedByUnitId?: string;
}

export interface AddResponse {
  schemaVersion: number;
  bundleDir: string;
  ref: string;
  /** Config key the bundle was installed under (`bundles.<id>`). */
  bundleId: string;
  /** The registry install id (e.g. `npm:pkg`, `github:owner/repo`). Present for registry stash installs. */
  registryId?: string;
  /** Present for registry stash installs (npm, github, git) */
  installed?: {
    id: string;
    source: InstallKind;
    ref: string;
    artifactUrl: string;
    resolvedVersion?: string;
    resolvedRevision?: string;
    stashRoot: string;
    cacheDir: string;
    extractedDir: string;
    installedAt: string;
  };
  /** Present for local directory adds (routed to stashes config) */
  sourceAdded?:
    | {
        type: "filesystem";
        path: string;
        name?: string;
        stashRoot: string;
      }
    | {
        type: "website";
        url: string;
        name?: string;
        stashRoot: string;
      }
    | {
        type: "location";
        location: string;
        name: string;
      };
  config: {
    sourceCount: number;
  };
  /** The build's summary, or why no build ran (another build held the lock; the next build indexes this change). */
  index:
    | {
        mode: "full" | "incremental";
        totalEntries: number;
        directoriesScanned: number;
        directoriesSkipped: number;
        warnings?: string[];
      }
    | { skipped: SkippedIndexReport };
}

interface SourceInstallStatus extends InstalledBundle {
  extractedDir: string;
}

export type { SourceKind } from "../core/config/config-types";

export interface SourceDescriptor {
  kind: "path" | "git" | "npm" | "website" | "location";
  locator: string;
  maxPages?: number;
}

export interface SourceLock {
  source: InstallKind;
  ref: string;
  resolvedVersion?: string;
  resolvedRevision?: string;
  integrity?: string;
  localRoot?: string;
  installedAt?: string;
}

export interface SourceEntry {
  name: string;
  kind: SourceKind;
  default: boolean;
  source: SourceDescriptor;
  path?: string;
  ref?: string;
  provider?: string;
  version?: string;
  writable: boolean;
  registryId?: string;
  /** The EFFECTIVE adapter — explicitly configured, or auto-detected when not (#908). */
  adapter: string;
  /** `true` when `adapter` was auto-detected rather than configured (#908). */
  detected: boolean;
  /** Deprecated, removed in 0.11: one entry named `main`; read `adapter` and `detected` above. */
  components: Array<{ name: string; root?: string; adapter: string; detected: boolean; writable?: boolean }>;
  lock: SourceLock | null;
  itemCount: number;
  byType: Record<string, number>;
  status: { exists: boolean };
}

export interface SourceListResponse {
  schemaVersion: number;
  bundleDir: string;
  defaultBundle: string | null;
  sources: SourceEntry[];
  totalSources: number;
}

export interface RemoveResponse {
  schemaVersion: number;
  bundleDir: string;
  target: string;
  removed: {
    id: string;
    source: string;
    ref: string;
    cacheDir: string;
    stashRoot: string;
    /** A writable git bundle's checkout, which remove leaves on disk for the person to delete. */
    keptCheckout?: string;
  };
  config: {
    sourceCount: number;
  };
  /** The build's summary, or why no build ran (another build held the lock; the next build indexes this change). */
  index:
    | {
        mode: "full" | "incremental";
        totalEntries: number;
        directoriesScanned: number;
        directoriesSkipped: number;
      }
    | { skipped: SkippedIndexReport };
}

export interface UpdateResultItem {
  id: string;
  source: InstallKind;
  ref: string;
  previous: {
    resolvedVersion?: string;
    resolvedRevision?: string;
    cacheDir: string;
  };
  installed: SourceInstallStatus;
  changed: {
    version: boolean;
    revision: boolean;
    any: boolean;
  };
}

/**
 * A plain (non-registry-managed, i.e. lockless) bundle fully reconciled by this
 * update call. Git/website sources hydrate before reconciliation; filesystem
 * sources are reported here only when the non-hydrating scan completed. Npm
 * requires a lock and is reported through `processed` instead.
 */
export interface UpdatePlainSyncedItem {
  id: string;
  kind: "filesystem" | "git" | "website" | "location";
  ref: string;
  /** A git checkout's branch after the update. */
  branch?: string;
  /** The commit the checkout is at after the update. */
  revision?: string;
  /** What the update did to the checkout: a writable one is pushed when origin lacked its commits. */
  outcome?: "unchanged" | "fast-forwarded" | "merged";
  /** Commits on the branch that origin does not have. */
  ahead?: number;
  /** Files `akm sync` would commit now. */
  uncommitted?: number;
}

/**
 * A configured source this update call did NOT process, with a human-
 * readable reason. Exists so `akm update --all` accounts for every configured
 * source instead of silently omitting the ones it cannot or does not sync
 * — e.g. filesystem sources (no remote to sync) and a source whose sync
 * failed.
 */
export interface UpdateSkippedItem {
  id: string;
  kind: SourceKind;
  /** Machine-readable per-bundle outcome for update --all. */
  status?: "failed" | "skipped";
  /** Stable AkmError code when the bundle failed. */
  code?: string;
  reason: string;
}

export interface UpdateResponse {
  schemaVersion: number;
  bundleDir: string;
  target?: string;
  all: boolean;
  processed: UpdateResultItem[];
  /** Plain sources freshly hydrated/reconciled by this call. Omitted when empty. */
  plainSynced?: UpdatePlainSyncedItem[];
  /** Configured sources this call did not process, with why. Omitted when empty. */
  skipped?: UpdateSkippedItem[];
  config: {
    sourceCount: number;
  };
  /** The build's summary, or why no build ran (another build held the lock; the next build indexes this change). */
  index:
    | {
        mode: "full" | "incremental";
        totalEntries: number;
        directoriesScanned: number;
        directoriesSkipped: number;
        /** False when the run preserved LKG rows because at least one source scan was incomplete. */
        scanComplete?: boolean;
        /**
         * Semantic-search state after this update's embedding pass (#954). A
         * managed/plain-source update runs the embedding phase AFTER its atomic
         * content/lock/index/state commit, on its own connection — a failing
         * pass (provider down) still reports the update `processed`/successful,
         * with this field the only sign semantic search fell behind
         * (`"blocked"`), exactly like a plain `akm index` whose embedding phase
         * failed.
         */
        semanticStatus?: SemanticSearchStatus;
      }
    | { skipped: SkippedIndexReport };
}

/**
 * Detail level for show responses.
 *
 * - `"brief"` — returns a reduced metadata-first view without content/template/prompt.
 * - `"summary"` — returns compact metadata only (no content/template/prompt), under 200 tokens.
 * - `"normal"` and `"full"` — both return the complete show response with full content.
 */
export type ShowDetailLevel = "brief" | "summary" | "normal" | "full";

/** One kind of declared link on `akm show`: how many there are, and the first few refs. */
export interface ShowLinkGroup {
  total: number;
  refs: string[];
}

export interface ShowResponse extends FragmentProvenance {
  /** Captured support and source identities, when available. Omitted in compact projections. */
  evidence?: string;
  evidenceSources?: string[];
  provenance?: OkfProvenance;
  schemaVersion?: number;
  type: string;
  name: string;
  /** The file that holds the asset. Absent when no file does (a secret manager's). */
  path?: string;
  /** Canonical indexed ref for a materialized local asset. */
  ref?: string;
  content?: string;
  template?: string;
  prompt?: string;
  /**
   * A whole Markdown document's headings, read from the same bytes `#<slug>`
   * resolves against. Omitted for a fragment show, non-Markdown assets and
   * documents without headings.
   */
  toc?: MarkdownTocEntry[];
  description?: string;
  tags?: string[];
  modelHint?: string;
  /** For commands: which agent should execute this command (OpenCode convention) */
  agent?: string;
  /** How to run this script (e.g. "bash deploy.sh", "bun run.ts") */
  run?: string;
  /** Setup command to run before execution (e.g. "bun install") */
  setup?: string;
  /** Working directory for execution */
  cwd?: string;
  origin?: string | null;
  action?: string;
  parameters?: string[];
  workflowTitle?: string;
  workflowParameters?: WorkflowParameter[];
  steps?: WorkflowStepDefinition[];
  /** Whether AKM policy allows modifying this exact owned file in place. */
  editable?: boolean;
  /** Actionable guidance when editable is false (omitted when editable) */
  editHint?: string;
  /**
   * Env-only: list of KEY names defined in the env file (no values, no
   * comment text — comments can contain commented-out credentials).
   * Populated by the `env-file` renderer; never set for any other type.
   */
  keys?: string[];
  /**
   * Declared links (#935), grouped by kind (`xref`, `superseded_by`, `uses`, …):
   * what this asset names (`outgoing`), what names it (`incoming`), and the
   * tokens it names that resolve to no indexed asset (`unresolved`, as
   * authored). `total` counts every link of the kind; `refs` lists the first
   * few. Each part is omitted when empty, and the field when all are.
   */
  links?: {
    outgoing?: Record<string, ShowLinkGroup>;
    incoming?: Record<string, ShowLinkGroup>;
    unresolved?: Record<string, ShowLinkGroup>;
  };
  /** Fragment presentation requested by the caller; absent for whole assets. */
  contextMode?: FragmentContextMode;
  /** Effective hard content budget for contextual fragment presentation. */
  contextMaxChars?: number;
  /** True when either lead or selected-fragment bytes were omitted for the budget. */
  contextTruncated?: boolean;
  /** Opt-in content/template/prompt budget; estimates use four characters per token, excluding metadata. */
  contentBudget?: { maxTokens: number; estimatedTokens: number; truncated: boolean };
}

/** The akm plugins `akm upgrade` keeps current, as its result names them; each is declared by its harness (`HarnessPlugin`). */
export const PLUGIN_HARNESSES = ["claude-code", "codex", "opencode", "opencode-v2"] as const;
export type PluginHarness = (typeof PLUGIN_HARNESSES)[number];

/**
 * What `akm upgrade` did (or, under `--check`, would do) for one harness's akm plugin: the build it moved `from` and
 * `to`, and the `channel` the plugin follows afterwards. `pending` and `unknown` appear only under `--check`: `pending`
 * names in `to` the build an update installs, `unknown` means the newest release could not be read. `message` is set
 * only where the plugin was left as it was for a reason: `skipped`, `deferred`, `failed` and `unknown`.
 */
export interface PluginUpgradeEntry {
  harness: PluginHarness;
  channel?: UpgradeChannel | "pinned";
  /** The channel `--channel` asked for. */
  targetChannel?: UpgradeChannel;
  outcome: "updated" | "current" | "skipped" | "deferred" | "failed" | "pending" | "unknown";
  from?: string;
  to?: string;
  message?: string;
}

/** Which release stream `akm upgrade` follows: `next` (`--next`) is the newest available, prereleases included. */
export type UpgradeChannel = "latest" | "next";

export interface UpgradeCheckResponse {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  installMethod: "binary" | "bun" | "npm" | "pnpm" | "package-local" | "unknown";
  /** The stream this check followed; set by `akm upgrade`. */
  channel?: UpgradeChannel;
  currentChannel?: UpgradeChannel;
  targetChannel?: UpgradeChannel;
  /** Per-harness plugin updates that `akm upgrade` would make. */
  plugins?: PluginUpgradeEntry[];
}

export interface UpgradeResponse {
  currentVersion: string;
  newVersion: string;
  upgraded: boolean;
  /** The package manager exited successfully, but the installed CLI reports a different version. */
  installationFailed?: true;
  installMethod: "binary" | "bun" | "npm" | "pnpm" | "package-local" | "unknown";
  binaryPath?: string;
  checksumVerified?: boolean;
  message?: string;
  /**
   * Result of the derived-index rebuild after explicit migration preflight and
   * apply. Absent when the upgrade was a no-op.
   */
  postUpgrade?: {
    ok: boolean;
    skipped: boolean;
    exitCode?: number | null;
    message: string;
  };
  /**
   * The `akm migrate apply` plan run after the install step -- or in its
   * place, when there is nothing to install. Every `akm upgrade` carries one.
   * `failed` means the migrator could not run at all; `error` says why.
   */
  migration?: { status: "current" | "ready" | "blocked" | "failed"; error?: string } & Record<string, unknown>;
  /** The stream this upgrade followed; set by `akm upgrade`. */
  channel?: UpgradeChannel;
  currentChannel?: UpgradeChannel;
  targetChannel?: UpgradeChannel;
  /** Why the channel `--channel` asked for could not be saved as the one akm follows; the run did everything else. */
  channelNotRecorded?: string;
  /** The per-harness plugin step that follows the CLI step. */
  plugins?: PluginUpgradeEntry[];
}

export interface InfoResponse {
  schemaVersion: number;
  version: string;
  /** Primary bundle directory, same resolution `akm sources list` uses. */
  bundleDir: string;
  /** Name of the primary bundle from config, or `null` when none is configured. */
  defaultBundle: string | null;
  /**
   * Set only when config.json exists but could not be loaded (parse or
   * schema failure). Every config-derived field above/below falls back to
   * the same defaults a fresh install reports while this is set. Absent on
   * every healthy run and when there is simply no config file yet (a fresh
   * install needs no error — it already reports the defaults), so no
   * existing consumer sees a new key.
   */
  configError?: string;
  /**
   * Set only when `bundleDir` could not be resolved the normal way (no
   * bundle created yet, or a configured bundle path that doesn't exist or
   * isn't a directory) — `bundleDir` still reports the platform-default
   * location as a courtesy, but that default may not be where the bundle
   * actually is, so the real reason is kept here rather than silently
   * dropped. Absent whenever `bundleDir` resolved normally.
   */
  bundleDirError?: string;
  /**
   * Resolved per-platform directories (#951) — XDG on Linux/macOS,
   * APPDATA/LOCALAPPDATA on Windows (see `src/core/paths.ts`) — so a script
   * can read akm's paths with `akm info --format json | jq -r .dataDir`
   * instead of hardcoding `~/.local/share/akm` vs. a container's
   * `/opt/akm/data` and drifting.
   */
  dataDir: string;
  configDir: string;
  cacheDir: string;
  stateDir: string;
  assetTypes: string[];
  searchModes: string[];
  semanticSearch: {
    mode: "off" | "auto";
    /** What the index recorded at its last run, read at call time — never a cached verdict. `unknown` when the index cannot be read. */
    status: SemanticSearchStatus;
    /** For `unknown`: why the index could not be read. */
    reason?: string;
  };
  registries: Array<{ url: string; name?: string; provider?: string; enabled?: boolean }>;
  /**
   * The connections, harnesses and work that run on them (`akm health` adds
   * reachability and versions; here nothing is contacted). Each connection's key
   * is reported as held, never its value.
   */
  connectionsAndHarnesses: TargetRow[];
  /**
   * Background learning, read from the config alone (nothing is scheduled, probed or written): `on` is the host-wide
   * switch (`improve.enabled` is not `false`), not whether anything is set up to run; `harness` the platform improve
   * runs on (`null`: a connection, or nowhere); `scheduled` whether the `improve` task is enabled.
   */
  learning: { on: boolean; harness: string | null; scheduled: boolean };
  sourceProviders: Array<{ type: string; name?: string; path?: string; url?: string; enabled?: boolean }>;
  indexStats: {
    entryCount: number;
    /** Per-asset-type breakdown of `entryCount`, keyed by asset type (e.g. "skill", "knowledge"). */
    byType: Record<string, number>;
    /**
     * Declared links (#935) per kind, with how many name a target that is not
     * indexed. Absent when the index holds none.
     */
    links?: Record<string, { total: number; unresolved: number }>;
    lastBuiltAt: string | null;
    hasEmbeddings: boolean;
    /**
     * Set only when the index exists but could not be READ (#791) — carries the
     * path, errno, mode/owner and the running uid. Without it, an unreadable
     * index is indistinguishable from an unbuilt one: both report
     * `entryCount: 0, hasEmbeddings: false` at exit 0, which is what led a
     * consuming agent to tell its user akm's "vector service is unavailable".
     * Absent on every healthy run, so no existing consumer sees a new key.
     */
    unreadable?: string;
    /**
     * Set only when the index exists AND is filesystem-readable, but the
     * SQLite-level read did not complete: locked by another akm process past
     * `akm info`'s bounded wait (about 1.5s — it must never sit behind a
     * writer's lock for long), or a newer index layout this akm cannot
     * understand (reported here, not refused). A genuinely corrupt database
     * file also lands here rather than throwing. Absent on every healthy run
     * (including a merely older, unmigrated layout, which is still readable
     * as-is), so no existing consumer sees a new key.
     */
    unavailable?: string;
  };
}
