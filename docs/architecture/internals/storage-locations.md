# Storage Locations

Where akm reads and writes data on disk. Path resolution lives in
`src/core/paths.ts` (`getConfigDir`, `getCacheDir`, `getDataDir`,
`getStateDir`, `getDefaultStashDir`, `getStashStateKey`, and the helpers they
feed); `src/storage/locations.ts` (`resolveStorageLocations`) gathers the main
ones.

## Path variables

| Variable | Linux / macOS default | Windows default | Override |
|---|---|---|---|
| `$CONFIG` | `~/.config/akm` | `%APPDATA%\akm` | `AKM_CONFIG_DIR`, then `XDG_CONFIG_HOME` |
| `$CACHE` | `~/.cache/akm` | `%LOCALAPPDATA%\akm` | `AKM_CACHE_DIR`, then `XDG_CACHE_HOME` |
| `$DATA` | `~/.local/share/akm` | `%LOCALAPPDATA%\akm\data` | `AKM_DATA_DIR`, then `XDG_DATA_HOME` |
| `$STATE` | `~/.local/state/akm` | `%LOCALAPPDATA%\akm\state` | `AKM_STATE_DIR`, then `XDG_STATE_HOME` |
| `$STASH` | `~/akm` | `%USERPROFILE%\Documents\akm` | `AKM_BUNDLE_DIR` |

When `AKM_BUNDLE_DIR` points under `/tmp`, `/var/tmp`, or a macOS temp
directory and no explicit config or cache override is set, `$CONFIG` resolves
to `$STASH/.akm` and `$CACHE` to `$STASH/.akm/cache`
(`isTransientStashPath`).

Several locations are namespaced per bundle by `getStashStateKey(stashDir)`,
shown below as `<stash>`.

## What lives in `$STASH/.akm`

`$STASH/.akm` holds state that has to travel with the bundle content. Anything
a machine can rebuild, or that only matters on the machine that wrote it,
lives in `$STATE`, `$CACHE`, or `$DATA`.

| Path | Contents |
|---|---|
| `memory-cleanup/belief-transitions.jsonl` | One line per memory belief-state transition: `appliedAt`, `ref`, `parentRef`, `fromState`, `toState`, `reason`, and `relatedRef`, `relatedRefs` and `currentBeliefRefs` when present. Written by the memory cleanup pass (`appendBeliefStateTransitionLog`). |
| `memory-cleanup/archive/<stamp>-<concept id>/` | A pruned or retired memory moved aside, plus a `cleanup.md` tombstone. Ref resolution reads the tombstones so an edge to a pruned memory reports "archived" instead of "missing" (`src/core/adapter/directory-archive.ts`). `akm improve` deletes the archived files of a retirement 30 days after `retiredAt` when the bundle is a git repository and the files are tracked and clean; `cleanup.md` stays. |

`<cwd>/.akm/config.json` is not read as configuration.

Older layouts under `.akm/` (`proposals/`, `runs.archived-*`, `archive/`,
`graph.json`, `consolidate-journal.json`, `proposals.db`, `mv-transactions/`)
are not read by akm, and nothing removes them; they can be deleted by hand.

## SQLite databases

Managed openers set a 30,000 ms `busy_timeout`; the fire-and-forget usage-telemetry
writes lower it to 250 ms, and `akm doctor info` reads the index with 750 ms. `AKM_SQLITE_JOURNAL_MODE`
(`WAL`, `DELETE`, `TRUNCATE`; Deprecated, removed in 0.11, no replacement) selects the journal mode; the default is WAL, and
WAL falls back to DELETE when the data directory is on a detected network
filesystem (NFS, SMB/CIFS, 9p, CephFS, FUSE including virtiofs; Linux detection only). The rollback-journal modes also set `synchronous = FULL`
(`src/storage/sqlite-pragmas.ts`). Foreign keys are on for `index.db` and
`state.db` and off for `logs.db`.

### `$DATA/index.db` (search index)

A derived cache. `src/storage/repositories/index-schema.ts` (`ensureSchema`)
creates twelve tables: `index_meta`, `entries`, `entries_fts`, `entry_fragments`,
`asset_links`, `embeddings`, `entry_layout`, `duplicate_pairs`, `utility_scores`,
`index_dir_state`, `llm_enrichment_cache`, and `registry_index_cache`.

The layout number is `index_meta.version`, currently 26
(`CANONICAL_INDEX_DB_VERSION`, `src/storage/repositories/index-entry-schema.ts`).

- `openIndexDatabase` (used by `akm index` and other writers) runs `ensureSchema`, which upgrades an older layout in place and sets `index_meta.vacuumPending`. It refuses a layout newer than the running akm (`INDEX_SCHEMA_INCOMPATIBLE`, "Upgrade akm to use this index.").
- `openExistingDatabase` and `openReadonlyExistingDatabase` do not change the schema. They read an older layout as it is and refuse a newer one.
- On `SQLITE_CORRUPT`, `openIndexDatabase` deletes the file and rebuilds it. This does not touch `state.db`.
- `akm index` runs `VACUUM` at the end of a run when `vacuumPending` is set or more than half the pages are free, and records an `index_db_vacuumed` event.

Vector search is an exact scan of `embeddings` (`src/storage/repositories/index-vec-repository.ts`).

#### `index_meta`

`key` TEXT PRIMARY KEY, `value` TEXT NOT NULL. Keys: `version`, `builtAt`,
`stashDir`, `stashDirs`, `embeddingFingerprint` (the embedding setup the
vectors were made under), `hasEmbeddings` (`"0"` or `"1"`), `semanticSearch` (what the
last `akm index` found about semantic search; `akm doctor` reads it), `vacuumPending`,
and `ftsTotalsStale` (set when a SQLite before 3.54 removed a row from a contentless
`entries_fts`; cleared when `akm index` rebuilds that table).

#### `entries`

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | |
| `item_ref` | TEXT NOT NULL UNIQUE | `<bundle>//<concept-id>`; the durable identity and upsert key |
| `bundle_id`, `component_id`, `concept_id`, `adapter_id` | TEXT NOT NULL | Owning installation, component, adapter-owned concept id, and the adapter that recognized it |
| `type` | TEXT NOT NULL | Adapter-emitted item type |
| `file_path` | TEXT NOT NULL | Absolute path of the asset file |
| `content_hash` | TEXT | Change detection |
| `document_json` | TEXT NOT NULL | The stored `IndexDocument` |
| `derived_from` | TEXT | Set on entries derived from another asset (for example `.derived` memories) |
| `embed_hash` | TEXT | SHA-256 of the entry's whole search text. The vector is deleted when the search text cut to `embedding.maxInputTokens` differs from the stored document's; a change past the cut keeps it |

Indexes: `idx_entries_bundle`, `idx_entries_type`, `idx_entries_file_path`,
`idx_entries_derived_from`.

#### `entries_fts` (FTS5 virtual table)

Columns `entry_id` (UNINDEXED), `name`, `description`, `tags`, `hints`,
`content`. Tokenizer `porter unicode61`. The table is contentless
(`content=''`, `contentless_delete=1`) and rows are addressed by
`rowid = entries.id`. All BM25 column weights are 1.0
(`BM25_COLUMN_WEIGHTS`, `src/storage/repositories/index-fts-repository.ts`).

Before SQLite 3.54.0, FTS5 leaves a deleted row in the BM25 totals of a contentless
table, so there akm writes the content-bearing layout, which holds a second copy of the
text and keeps its totals under every SQLite. akm installs a newer SQLite for Node, and
Bun has one from 1.4.5; on macOS Bun loads the system's. akms that share the index leave
each other's layout as it is, and `akm index --full` writes the one that suits its own
SQLite. When an older SQLite removes a row from a contentless table, it sets
`index_meta.ftsTotalsStale`, and the next `akm index` writes the table anew.

#### `entry_fragments`

`entry_id` INTEGER PRIMARY KEY (FK to `entries(id)`, ON DELETE CASCADE),
`safe_markdown` TEXT NOT NULL. One Markdown projection per entry. `akm show
<ref>#<fragment>` splits it at read time to select a section; nothing searches
it.

#### `asset_links`

`WITHOUT ROWID`, primary key `(entry_id, ord)`.

| Column | Type | Notes |
|---|---|---|
| `entry_id` | INTEGER NOT NULL | FK to `entries(id)`, ON DELETE CASCADE; the entry that declares the link |
| `ord` | INTEGER NOT NULL | Position in that entry's link list |
| `kind` | TEXT NOT NULL | Link kind (`xref`, `superseded_by`, `contradicted_by`, `belief_peer`, `derived_from`, `cites`, `links_to`, `uses`; see `src/indexer/links/declared-links.ts`) |
| `raw` | TEXT NOT NULL | The token as authored |
| `dst_bundle` | TEXT | Target bundle; NULL means the declaring entry's own bundle |
| `dst_concept` | TEXT NOT NULL | Target concept id (`idx_asset_links_dst`) |

Derived from `document_json` and replaced in the same transaction as the
entry's upsert.

#### `embeddings`

`id` INTEGER PRIMARY KEY (matches `entries.id`), `embedding` BLOB NOT NULL
(little-endian float32), `model` TEXT (the embedding fingerprint the vector was
made under; NULL is treated as the current model). An entry is embedded when it
has no row for the configured model; readers serve only the configured model's
rows.

#### `index_dir_state`

Incremental-indexing cursor: a directory is skipped when its file set and
mtimes are unchanged.

| Column | Type | Notes |
|---|---|---|
| `dir_path` | TEXT PRIMARY KEY | Absolute directory path |
| `file_set_hash` | TEXT NOT NULL | Hash of the file names in the directory |
| `file_mtime_max_ms` | REAL NOT NULL | Newest file mtime, in ms |
| `reason` | TEXT NOT NULL | Why the directory was last drained |
| `updated_at` | TEXT NOT NULL | ISO-8601 |
| `row_count` | INTEGER | Rows the directory produced |
| `index_variant` | TEXT | What filed the rows: the adapter variant, `INDEX_CONTENT_VERSION`, and the stat of a `package.json` beside them |

#### `llm_enrichment_cache`

`asset_ref`, `cache_variant`, `body_hash`, `result_json`, `updated_at`
(INTEGER, Unix ms); primary key `(asset_ref, cache_variant)`. Holds memory
inference results (`cache_variant = 'memory-inference-v5'`); `body_hash` hashes
the cache input, which for memory inference is the body plus selected source
context. A row is a miss when the effective input or the variant changes. An
unchanged input is a validated hit with no model call (`cacheHits`); the cached
value is a derived memory or `{ "noChange": true }`, and an unrecognised or
corrupt value falls through to a recompute (`src/indexer/passes/memory-inference.ts`,
`src/indexer/db/llm-cache.ts`). `clearStaleCacheEntries` removes orphans.

#### `entry_layout` and `duplicate_pairs`

`entry_layout`: `entry_id` INTEGER PRIMARY KEY, `grp`, `x`, `y`, `z` (each
embedded entry's group by meaning and place in 3D). `duplicate_pairs`: `rank`
INTEGER PRIMARY KEY, `a`, `b` (entry ids), `cosine`. Derived from the stored
vectors at the end of `akm index` and rewritten whole when they change
(`src/storage/repositories/index-layout-repository.ts`); `index_meta.layoutKey`
is the hash of the vectors they were computed from, and `layoutGroups`,
`duplicateThreshold` and `duplicatesTruncated` describe them. `assets.graph`
reads them.

#### `utility_scores`

`entry_id` INTEGER PRIMARY KEY (FK to `entries(id)`, ON DELETE CASCADE),
`utility`, `show_count`, `search_count`, `select_rate`, `last_used_at`,
`updated_at`. Recomputed by `akm index` from `state.db` `usage_events` and
adjusted by `akm feedback`. `akm improve` (eligibility and salience,
`src/commands/improve/eligibility.ts`, `salience.ts`) and `akm doctor metrics` read it;
search ranking does not.

#### `registry_index_cache`

`registry_url` TEXT PRIMARY KEY, `fetched_at`, `etag`, `last_modified`,
`index_json` (the raw registry index). This is the cache for registry indexes,
including skills.sh results.

### `$DATA/state.db` (durable state)

Opening `state.db` creates it and applies every pending migration in one
`BEGIN IMMEDIATE` transaction (`src/storage/state-db.ts`, `src/storage/state/migrations.ts`).
Before a pending migration that drops schema (`018-drop-dead-lane-schema`,
`028-improve-ledger`) runs against an existing database, the file is copied to
`state.db.pre-<migration id>.bak` with `VACUUM INTO`. A ledger that diverges from the
migrations this akm knows is refused; a ledger written by a newer akm opens with a
warning.

Tables: `schema_migrations`, `events`, `proposals`, `task_history`, `usage_events`,
`improve_runs`, `improve_ledger`, `extract_sessions_seen`, `asset_salience`,
`asset_outcome`, `body_embeddings`, `workflow_runs`, `workflow_run_steps`,
`workflow_run_units`, `workflow_run_unit_attempts`, and `legacy_state` (created
by migration 020; no current code reads or writes it).

#### `events`

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | Monotonic cursor |
| `event_type` | TEXT NOT NULL | Open string (`EventType`, `src/storage/events.ts`) |
| `ts` | TEXT NOT NULL | ISO-8601 |
| `ref` | TEXT | Asset ref, or a synthetic ref such as `proposals/_expiration` |
| `metadata_json` | TEXT NOT NULL DEFAULT '{}' | |

Indexes on `event_type`, `ref`, `ts`. The event types are listed in [Data &
Telemetry](../../reference/data-and-telemetry.md). `akm
improve` purges events older than `improve.eventRetentionDays` (default 90; 0
disables).

#### `proposals`

The proposal queue. A decided proposal stays as a row; archiving changes `status`.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PRIMARY KEY | UUID |
| `bundle_id` | TEXT NOT NULL | The bundle's id (its config name); partitions the queue per bundle, and follows the bundle when its directory moves |
| `ref` | TEXT NOT NULL | `bundle//conceptId`, no fragment |
| `status` | TEXT NOT NULL DEFAULT 'pending' | `pending`, `accepted`, `rejected`, `reverted` |
| `source` | TEXT NOT NULL | The generator (`PROPOSAL_SOURCES`, `src/proposals/proposal-types.ts`) |
| `created_at`, `updated_at` | TEXT NOT NULL | ISO-8601 |
| `content` | TEXT NOT NULL DEFAULT '' | The content accept writes; empty for a retire proposal |
| `frontmatter_json` | TEXT | Frontmatter of the payload, NULL when none |
| `metadata_json` | TEXT NOT NULL DEFAULT '{}' | Every field without a column |

`metadata_json` keys, each present only when the proposal has it: `changes`,
`proposedTarget`, `beforeHash`, `beforeHashNormalized`, `sourceRun`, `review`,
`reviewHistory`, `confidence`, `gateDecision`, `feedback`, `backupContent`,
`acceptedTarget`, `eligibilitySource`, `promotionSource`, `promotionSourceHash`,
`retirement`, `retiredArchive`, `retireAcceptIntent`. The shapes are validated
in `validatePresentMetadata`, `src/storage/repositories/proposals-repository.ts`. A record
names assets by ref, never files: `changes` is `[{ ref, op, content? }]` (the primary
change's content is the `content` column), `proposedTarget` is `{ source }` (the bundle),
`acceptedTarget` is `{ bundle, ref, contentHash }`. A record an older akm wrote with
`changes[].path`, `proposedTarget.root` or `acceptedTarget.root/path` is read as converted
(`src/proposals/legacy-records.ts`) and rewritten by `akm migrate apply`. A retirement
is recorded the same way: `retiredArchive` is `{ retired: [{ ref, handle }] }` (a handle is the
opaque name of the retirement's archive) and `retireAcceptIntent` is `{ backupContent }`; the
old `retiredArchive.dirs` and `retireAcceptIntent.assetPath` are read as converted and rewritten
by the same step.

Indexes: `idx_proposals_stash_status`, `idx_proposals_ref_status`,
`idx_proposals_stash_status_ref_source`.

#### `task_history`

One row per task run.

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | |
| `task_id` | TEXT NOT NULL | |
| `status` | TEXT NOT NULL | `active` while running, then `completed`, `blocked` or `failed`; `interrupted` when its owner process is provably gone (see below) |
| `started_at` | TEXT NOT NULL | ISO-8601 |
| `completed_at`, `failed_at` | TEXT | ISO-8601 |
| `log_path` | TEXT | The per-run flat log file |
| `target_kind`, `target_ref` | TEXT | Task target |
| `metadata_json` | TEXT NOT NULL DEFAULT '{}' | |

An `active` row records its owner in `metadata_json.owner` (pid, host, and on Linux the boot id and process start
time). Each task run first marks `interrupted` the active rows whose owner is provably gone: a different boot, a dead
pid, or a pid reused by another process. A row owned by another host, or with no liveness evidence, stays `active`; a
row reserved before owners were recorded is interrupted only when it started before the current boot. Elapsed time
never decides, and no row is deleted. The same pass settles workflow units and unit attempts still `running` under a
`completed` or `failed` run that no live process drives (its run lock is absent or stale) as `failed` with
`failure_reason` `interrupted`.

Unique index `idx_task_history_run` on `(task_id, started_at)`; indexes on
`task_id`, `started_at`, `(target_kind, target_ref)`, `status`.

#### `usage_events`

Search, show, curate, feedback, and rules telemetry. It lives in `state.db` so
rebuilding `index.db` does not discard it.

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | |
| `event_type` | TEXT NOT NULL | `search`, `show`, `curate`, `feedback`, `rules` |
| `query` | TEXT | The search or curate query; NULL for show and feedback |
| `entry_id` | INTEGER | `index.db` entry id; re-linked after a rebuild. Null at write time on search, curate and nested command/persona read events, which record only `entry_ref`; the next index fills it from `entry_ref`. Utility scores aggregate by `entry_ref`. Deleting an entry also deletes its events that carry no `entry_id` yet, matched by `entry_ref` |
| `entry_ref` | TEXT | Stable ref string |
| `signal` | TEXT | `positive` or `negative` for feedback |
| `metadata` | TEXT | JSON. A `show` event carries `project` (the project in force when it ran; absent on events recorded before project attribution and when none applied), which `akm doctor metrics assets` counts by. A `rules` event (one per `akm rules` call, no `entry_ref`) carries `project`, `bundles`, `refs` (durable refs) and `chars` |
| `source` | TEXT NOT NULL DEFAULT 'user' | `user`, `improve`, `task`, `audit`, `unknown` (`AKM_EVENT_SOURCE` sets it for child processes) |
| `created_at` | TEXT NOT NULL | |

Only `source = 'user'` rows count as demand or utility, and only user feedback
moves search ranking (`feedbackFactor`, `src/indexer/search/ranking.ts`). `akm
index` deletes rows older than 90 days. Indexes on `entry_id`, `event_type`, `entry_ref`, `source`.

#### `improve_ledger`

One row per `(bundle_id, ref, source)`: what an improve stage last did with the
asset and when it may try again.

| Column | Notes |
|---|---|
| `bundle_id`, `ref`, `source` | Primary key |
| `last_attempt_at` | ISO-8601 |
| `outcome` | `proposed`, `accepted`, `rejected`, `quality_rejected`, `review_needed`, `expired`, `unchanged`, `failed`, `judged_no_action` |
| `next_eligible_at` | When the stage may try again; NULL for content-driven decisions |
| `proposal_id`, `detail` | The proposal and the reason, when any |
| `content_hash` | For content-driven decisions (the consolidate pair pass and decided consolidate promotions): the asset is eligible again only when its body hash differs |

Candidate selection in each improve stage reads it before any model call
(`src/storage/repositories/improve-ledger-repository.ts`).

#### Other tables

| Table | Holds |
|---|---|
| `improve_runs` | One row per `akm improve` run: `id`, `started_at`, `completed_at`, `bundle_id`, `dry_run`, `strategy`, `scope_mode`, `scope_value`, `guidance`, `ok`, `result_json`, `metrics_json`, `metadata_json`, and `profile` (no longer written). Purged by the retention pass. |
| `extract_sessions_seen` | Primary key `(harness, session_id)`; the extractor's record of which sessions it processed and with what outcome. |
| `asset_salience`, `asset_outcome` | Per-asset improve scoring state, keyed by `asset_ref`. |
| `body_embeddings` | Cache of memory-body embedding vectors keyed by `content_hash`, with `model_id` (`src/storage/repositories/embeddings-repository.ts`). |

#### Workflow run tables

Run state lives in four tables; no retention pass deletes a run. Column definitions are in migrations `020-three-db-cutover`,
`022-workflow-unit-attempts`, `023-child-workflow-runs`, and
`024-workflow-run-outputs` (`src/storage/state/migrations.ts`); run semantics are
in [Workflow Engine](../workflow-engine.md).

- `workflow_runs`: one row per run. `status` is `active`, `completed`, `blocked`, or `failed`. It holds the frozen plan (`plan_json`, `plan_hash`, `plan_ir_version`; the version is `WORKFLOW_PLAN_VERSION` in `src/workflows/plan.ts`, currently 8), `params_json`, the invoking `agent_harness` and `agent_session_id`, child-run links (`parent_run_id`, `parent_unit_id`, `invocation_key`), and `outputs_json`. `scope_key` (a directory hash) and `workflow_entry_id` (an `index.db entries.id`) are legacy: written by releases before 0.10, never written or read now (NULL on new rows), and the columns and their index stay so older rows load. The engine lease columns are legacy too; the lease is the per-run lock file under [Locks and sentinels](#locks-and-sentinels). New starts persist `irVersion` 8, the sole executable plan format. A stored plan from before `irVersion` 5 is rejected rather than upgraded or replayed through another runtime, and so is any earlier plan with a model step, which froze an engine where 8 freezes a connection or harness.
- `workflow_run_steps`: primary key `(run_id, step_id)`; step `status` is `pending`, `completed`, `blocked`, `failed`, or `skipped`.
- `workflow_run_units`: primary key `(run_id, unit_id)`; the current status of each node in a run's execution graph.
- `workflow_run_unit_attempts`: primary key `(run_id, unit_id, attempt)`; an append-only ledger of external dispatches with a unique `dispatch_id`. A crash reclaim keeps the dispatch id for the same attempt; an explicit retry appends a new attempt.

### `$DATA/logs.db` (task log lines)

`src/storage/logs-db.ts` (`getLogsDbPath`). One table, `task_logs`: `id`, `ts`,
`task_id`, `run_id` (`buildTaskRunId`, joins to `task_history`), `stream`
(`stdout`/`stderr`), `level` (`info`/`warn`/`error`), `line`. Indexes on `ts`,
`task_id`, `run_id`. `akm improve`'s retention pass deletes rows older than
`improve.eventRetentionDays` (default 90; 0 disables); there is no size cap.

### `$DATA/opencode-runtime/` (akm's own runtime and its OpenCode sessions)

The directory akm's own agent runtime keeps everything in
(`src/integrations/harnesses/opencode/roots.ts`, `.../runtime/command.ts`). The
runtime is a pinned OpenCode 2 binary that akm runs as a process, and these are the
five directories it is started with as its `XDG_CONFIG_HOME`, `XDG_DATA_HOME`,
`XDG_CACHE_HOME`, `XDG_STATE_HOME` and `TMPDIR`: `config/` (OpenCode's own, and
`akm-plugin/`, akm's plugin), `data/` (logs, repositories, shell output, and
`data/opencode/opencode.db`), `cache/`, `state/` and `tmp/` (the binary's own native
pieces, which it unpacks at start). akm creates them on the first run of the
runtime. Beside them, `prepare.lock` is held while the first run of an OpenCode
version prepares its database, `prepared-<version>` marks that it did, and
`keys/` (0700) holds the connection key of each running run, one 0600 file named
for its session, removed when the run ends.

`data/opencode/opencode.db` is an OpenCode database (the OpenCode 2 layout) that
keeps the sessions of akm's own agent runtime. It is separate from the user's own
`opencode.db` under `$XDG_DATA_HOME/opencode` (on every platform;
`~/.local/share/opencode` by default), which keeps the runs of the `opencode`
harness and which akm never writes. `akm proposal extract --sessions opencode` and
the improve extract stage read both with SQLite alone, read-only, and skip
sessions that are subagents or akm's own model work (on OpenCode 2, the sessions
that ran as the `akm-model-work` agent). The binary itself is in
`$CACHE/opencode/<version>/`.

## Files in `$CONFIG`, `$DATA`, and `$STASH`

| Path | Contents |
|---|---|
| `$CONFIG/config.json` | User configuration: bundles, connections, harnesses, feature flags, registries (JSONC: comments are stripped at parse time). |
| `$CONFIG/credentials.json` | The API keys akm holds, as `{ "connections": { "<name>": { "key", "endpoint" } }, "services": { "embedding": { "key", "endpoint" } } }`: each key with the endpoint it was stored for. Written atomically with mode `0600` (directory `0700` when akm creates it) by `akm setup` and `akm migrate apply`; never part of `config.json`. See [Credentials](../../reference/configuration.md#credentials). |
| `$CACHE/config-backups/config-<ISO-ts>.json` | Snapshot of `config.json` taken before each config write (`backupExistingConfig`, `src/core/config/config-io.ts`), plus `config.latest.json`, a copy of the newest. The five newest timestamped snapshots are kept. `akm migrate apply` also leaves `credentials.json.<ts>` (a copy of the key store, taken before it re-files older entries) and `models.json.<ts>` (the retired file, moved aside) here; those are not pruned. |
| `$DATA/akm.lock` | JSON array of installed bundle entries, maintained by `akm bundle add` and `akm bundle remove` (`src/integrations/lockfile.ts`). |
| `$STASH/memories/MEMORY.md` | Optional memory index. `akm improve` warns when it passes 180 of a 200-line budget; akm does not write it. |

### Asset directories in `$STASH`

Subdirectories and file shapes come from `BUILTIN_PLACEMENT_SPECS`,
`src/core/asset/asset-placement.ts`. See [Asset Types](../../reference/asset-types.md).

| Subdirectory | Type | File |
|---|---|---|
| `skills/<name>/` | skill | `SKILL.md` |
| `commands/`, `agents/`, `knowledge/`, `instructions/`, `rules/`, `memories/`, `lessons/`, `facts/` | command, agent, knowledge, instruction, rule, memory, lesson, fact | `<name>.md` |
| `workflows/` | workflow | `<name>.md` |
| `tasks/` | task | `<name>.yml` |
| `scripts/` | script | `<name>.<ext>` for `.sh`, `.ts`, `.js`, `.ps1`, `.cmd`, `.bat`, and other script extensions |
| `env/` | env | `<name>.env` (`.env` is `default`) |
| `secrets/` | secret | any file except `.lock` and `.sensitive` sidecars |
| `sessions/<harness>/` | session | `<session-id>.md`; written by the extract pass |

A bundle recognized by the `llm-wiki` adapter (a root with `schema.md` and
`pages/`) is a wiki, and a wiki is always a bundle of its own: a `wikis/`
folder inside an `akm` bundle is ordinary `akm` files. See
[Classification](classification.md).

## Locks and sentinels

| Path | Purpose |
|---|---|
| `$DATA/akm.lock.lck` | Sentinel that serializes writes to `akm.lock`. |
| `$DATA/index.db.write.lock` | Asset-mutation lease: serializes writes to authored content (`remember`, `import`, source updates, proposal apply). Reclaimed only when the holder PID is dead (`src/core/index-writer-lock.ts`). |
| `$DATA/index.rebuild.lock` | Taken by every index build (`akm index`, `setup`, `bundle add`/`update`/`remove`, `improve`'s pre-run index). Any command that finds it held skips its index build and carries on (`akm index` exits 0 with `skipped`). Reads never take it. Reclaimed only when the holder PID is dead (`src/indexer/index-rebuild-lock.ts`, `src/indexer/index-build.ts`). |
| `$STATE/locks/<stash>/improve.lock` | One `akm improve` run per bundle. JSON `{ pid, startedAt, lockId }`. A lock is reclaimed only when its holder PID is dead; it does not expire by age (`src/commands/improve/locks.ts`, `src/core/run-lock.ts`). |
| `$STATE/locks/scheduler.lock` | Serializes scheduler mutations (`withSchedulerLock`, `src/tasks/scheduler-lock.ts`). |
| `$DATA/workflow-run-locks/<run-id>.lock` | One engine per workflow run; same PID-liveness reclaim (`workflowRunLockPath`, `src/workflows/exec/run-workflow.ts`). |

## Cache and state directories

| Path | Contents | Retention |
|---|---|---|
| `$CACHE/registry/<source>-<id>/<version>/` | Installed npm and git/github packages: `artifact.tar.gz`, `clone/`, `extracted/` | No automatic cleanup |
| `$CACHE/registry-index/git-<hash>/` | Mirror of a `git` bundle: `repo/` and an `index.json` freshness marker | Fetched on add and on `akm bundle update`, never on a timer; if a forced refresh fails, `akm bundle update` reports the error and the old copy stays on disk |
| `$CACHE/registry-index/website-<hash>/` | A `website` bundle snapshot: `stash/` and `manifest.json` | Fetched on add and on `akm bundle update`, never on a timer; if a forced refresh fails, `akm bundle update` reports the error and the old copy stays on disk |
| `$CACHE/tasks/logs/<task-id>/<ISO-ts>.log` | Per-run task log file; each scheduler backend (cron, launchd, Task Scheduler) also writes `<id>.log` directly in `$CACHE/tasks/logs/`, which no retention pass deletes | `akm improve` deletes files older than `improve.eventRetentionDays` (default 90) |
| `$CACHE/logs/index/<ISO-ts>.log`, `$CACHE/logs/improve/<ISO-ts>.log` | Log of one `akm index` run or one non-dry-run `akm improve` run | `akm improve` deletes files older than `improve.eventRetentionDays` (default 90) |
| `$CACHE/models/` | Hugging Face model cache for the local embedder; `$HF_HOME` is used instead when it is set | No automatic cleanup |
| `$CACHE/opencode/<version>/opencode` | The OpenCode binary akm's own runtime runs (about 240 MB), fetched from the npm registry on its first use | Permanent; safe to delete (fetched again) |
| `$CACHE/onnxruntime/<version>-<platform>-<arch>/` | `onnxruntime_binding.node` and the ONNX Runtime library it links, which the local embedder loads; fetched from the npm registry by `akm setup --embedding local` or the first local embedding (about 36 MB kept). Must be on a mount that allows executing files | Permanent; safe to delete (fetched again) |

`git`, `website`, and `npm` bundles are materialized into `$CACHE` by each
provider's `sync()` (`src/sources/providers/`) before indexing, then indexed
like a local filesystem bundle.

## Native scheduler entries

`akm doctor scheduler sync` writes rows into the OS scheduler. Each row runs `akm task run
<id> --bundle <bundle> --scheduled` and sets `AKM_BUNDLE_DIR` to the syncing
process's working bundle, plus any `AKM_CONFIG_DIR`, `AKM_DATA_DIR`,
`AKM_CACHE_DIR`, `AKM_STATE_DIR` that process set explicitly
(`src/tasks/scheduler-invocation.ts`).

- **macOS (launchd):** `~/Library/LaunchAgents/com.akm.task.<id>.plist`, registered with `launchctl bootstrap gui/<uid> <plist>`. The plist's `EnvironmentVariables` carries `PATH` and the variables above.
- **Linux (cron):** no files. The user's crontab is edited through `crontab -l` and `crontab -`. Each task sits between `# akm:task <id> BEGIN` and `# akm:task <id> END` lines, under one `# akm:env BEGIN` / `# akm:env END` block that holds `PATH`. A disabled task's line is prefixed `# akm:disabled `. A command line over 1,000 bytes runs a wrapper script, `$CACHE/tasks/logs/.akm-cron-wrapper-<id>-<hash>.sh`.
- **Windows (Task Scheduler):** `schtasks /Create /TN \akm\<id> /XML <file>` with a temporary `akm-task-<id>-<ts>.xml` in the OS temp directory.

In dispatch mode (`akm doctor scheduler sync --dispatch`) the only row is the one whose id is `dispatch`, which runs `akm task dispatch` every minute. Dispatch keeps the last minute it dispatched in `$STATE/scheduler/dispatch-minute`, a decimal count of minutes since the epoch; a missing or unreadable file means "this minute only".

## Read-only inputs

Session extraction (`akm proposal extract` and improve's extract stage) reads
harness session logs. akm does not write to these paths.

| Path | Harness |
|---|---|
| `~/.claude/projects/` (`AKM_CLAUDE_PROJECTS_DIR` overrides) | Claude Code |
| `$XDG_DATA_HOME/opencode/opencode.db` (`~/.local/share/opencode/opencode.db` by default, on every platform) | OpenCode (your own install; akm's own sessions are in `$DATA/opencode-runtime/data/opencode/opencode.db`) |
| `$CODEX_HOME/sessions/` (`~/.codex/sessions/` by default) | Codex |
