# `akm doctor` checks

`akm doctor` (formerly `akm health`, Deprecated, removed in 0.11) prints JSON by default (`--format text` for the table view) and
emits the checks below. Each result has a `name`, and lands in `hardChecks` (the
state.db, `task-history-read`, `active-runs`, connection and harness,
`index-sources`, `bundle-adapters`, `bundle-checkouts` and semantic-search checks) or `advisories` (the rest). The list comes from
`HEALTH_CHECKS` in `src/commands/health/checks.ts`, `akmHealth` in
`src/commands/health.ts`, and the collectors in `src/commands/health/`. The
checks from `cli-usage-store` down to `opencode-plugin-version` (with `codex-plugin-version`) appear
only when they have something to report, and `state-db-readable` only in place
of every other check; the others are always present.

## Status and exit code

Each check is `pass`, `warn`, `fail`, or `unknown`, and `deterministic` or
`heuristic`.

- Any `fail` in `hardChecks` makes the overall status `fail` and the exit code 1. A `state.db` that cannot be
  opened at all (unreadable, not a SQLite database, or a migration that failed to apply) is one failing
  `state-db-readable` or `state-db-migrations` check in place of every other, with the same exit code.
- Otherwise, any `warn` (hard or advisory, `deterministic` or `heuristic`) makes it `warn` and the exit code 4, so
  the text header, AKM Desktop and the exit code count the same warnings.
- `unknown` results do not change the overall status. Each carries a `reason` that says why there is no result, set by
  the check that knows: `off` (the feature is turned off), `not-probed` (the probe was not asked for: `--no-probe`,
  `--read-only`), `blocked` (the check could not run or could not decide) or `idle` (nothing has happened yet). Read
  the `reason`, never the message. `blocked` is the one that needs attention.

`--since` sets the history window the task and improve checks read. The default is 24 hours.
The `active-runs` check always reads all still-active tasks, including those that started before this window. A run counts only when its akm process is gone; how long it has run does not matter.

## State access

By default, health creates `state.db` when missing, applies pending migrations and
runs the append/read/delete round-trip probe. `--read-only` reuses the same native
read-only implementation as AKM Desktop: it never creates, migrates or repairs
state, and the skipped round-trip is `unknown`. Missing, corrupt or unavailable
state, including pending migrations, produces a failing diagnostic with exit 1.
With `--report`, proposal queries also use a read-only connection; unavailable
state returns its diagnostic without attempting those extra queries.

Read-only state access and network probing are independent. Use
`akm doctor --read-only --no-probe` for offline inspection.

## Network and processes

Probing is on by default; `--no-probe` turns it off. With probing on, health sends a
`GET` to `<endpoint>/models` of each configured connection ([3 seconds by default](../../reference/configuration.md#connections)).
Any HTTP response counts as reachable, so a cold local server is never asked to load a model.
Connections with the same endpoint and timeout share a single request within each run.
Health also runs each configured
harness's `--version`, looks up the latest akm release on GitHub for `cli-version` (and
the npm `next` tag too when akm follows `next`, the same check a plain `akm upgrade` makes; 5
second timeout, no retries), and runs the akm binary recorded by the scheduler with
`--version` for `scheduler-binary`. The plugin checks ask each agent that has an akm plugin which build it has, with
the agent's own commands, and read the newest build of the channel saved in akm's config (else the one the plugin is on) from the plugin package's npm
tag: the read `akm upgrade --check` makes (`HarnessPlugin.read`, `src/commands/health/plugin-versions.ts`). With
`--no-probe` none of the network lookups runs: the connection rows carry no `reachable` field and the
message says reachability was not probed, and the plugin checks report `unknown`. The plugin and `cli-version`
lookups are best-effort: a lookup that fails says so in the message and is `unknown`, never a false
`pass` or `warn`; see `src/commands/health/plugin-versions.ts` and
`src/commands/health/version-drift.ts`.

## Checks

| Check | Fires when | Remedy |
|---|---|---|
| `state-db-schema` | `fail`: state.db is missing one of `events`, `proposals`, `schema_migrations`, `task_history`. | The message lists the missing tables. |
| `state-db-round-trip` | `fail`: appending and reading back a probe event failed. The probe row is deleted again. `unknown` when `--read-only` or AKM Desktop skips this write probe. | The message gives the error. |
| `state-db-integrity` | `fail`: `PRAGMA integrity_check` failed, or reading the freelist failed. `warn`: more than 50% of the pages are free. | For a failed check, follow the repair in the message: back up state.db, run `sqlite3 -readonly state.db ".recover" \| sqlite3 state.new.db`, confirm `state.new.db` passes `integrity_check`, stop every akm process, delete `state.db-wal` and `state.db-shm`, then swap `state.new.db` in as state.db. The free-page warning clears when `akm improve`'s retention purge VACUUMs state.db. |
| `state-db-migrations` | Always `pass` in a normal run; the message lists the migrations this open applied and the pre-migration copy (`evidence.applied`, `evidence.backupPath`). `fail` when the open could not apply a pending migration, or a read-only run (`--read-only` or AKM Desktop) finds one pending, which it must not apply; this row is then the whole report. | Run `akm migrate apply`. |
| `task-history-read` | Always `pass`; reports the number of `task_history` rows read in the window. | None. |
| `active-runs` | `warn`: a task run is `active` in the history and the akm process that owns it is gone (a dead or reused pid, or a different boot of the machine), regardless of `--since` or how long it has run. The message names the tasks and how long ago each started. `unknown` (`blocked`): a run whose owner cannot be checked (another host, or no liveness evidence recorded); `evidence.unverifiedActiveTasks` names it. A live run never warns, however long it takes. | Inspect with `akm doctor log --task <id>`. |
| `improve-failures` | `warn`: a recorded run failed, ended with an exception or exhausted its budget, or contains processing failures (reflection, distillation LLM, generic action, consolidation chunk, consolidation pair judgment or memory-inference failure), even when its outer result is `ok: true`. Includes manual runs; excludes dry runs and runs outside the selected window. Signal-only interruptions (`SIGINT`, `SIGTERM`, `SIGHUP`) are `unknown`, not assumed cancellation or processing failure. Successful no-work runs, no-change decisions and quality rejections are not failures. | Inspect `akm doctor --since <same window> --group-by run` and the recorded result/log. |
| `connections-and-harnesses` | One table of every configured connection (endpoint, whether its key is held — a `$VAR` set in this shell, a `credentials.json` entry, or none — and whether the endpoint answers) and harness (platform, whether its binary is on `PATH`, and with a probe its `--version`), then the work that runs on them: improve, judges, agents, extract, enrich, index, and embedding, each naming the connection or harness and the model it resolves to through the same resolver the calls use (`evidence.rows`, typed `connection`, `harness` or `process`). `warn` when a key variable is unset, an endpoint does not answer, a harness is not installed, several connections (or harnesses) are configured and none is called `default` (said once, with the fix: name one `default`), or a work row cannot resolve because of the config; `unknown` when neither a connection nor a harness is configured; otherwise `pass`. Endpoint reachability is one bounded `GET /models` and the version is the harness's own `--version`; with `--no-probe` neither runs and the message says so. | Correct the named connection, key or harness; run `akm setup` when nothing is configured. A work row whose parts run somewhere other than the row's own target lists them in `overrides`, each with the kind (connection or harness), name and model it runs on: that is a per-process pin, working as set. |
| `bundle-adapters` | Whether every configured bundle names an adapter akm has. `fail`: one does not; the message names the bundle, the adapter and the valid ids. `pass`: every one does, or none names an adapter. `unknown` (`blocked`): the config could not be read. | Fix the adapter: `akm config set bundles.<name>.adapter <id>`. |
| `bundle-checkouts` | The git checkouts bare `akm sync` covers: every git bundle, the primary bundle, and each path bundle marked `writable: true`. `warn`: a git bundle checked out on another branch than the one it follows, commits origin does not have, files not committed in a bundle with a remote branch, or a merge, rebase, cherry-pick, revert or bisect in progress; the message names each (`evidence.findings`). Reads git only; nothing is fetched, so "not on origin" is as of the last fetch. `pass`: none. `unknown` (`blocked`): the config could not be read. | Run `akm sync`; for a checkout on another branch, push or move its commits and check the followed branch out again. |
| `adapter-skipped-content` | `pass` (information: it does not change the exit code): a bundle's configured adapter holds no asset in a folder where the `akm` adapter would hold some (an explicit `agent-skills` next to ordinary akm content); the message is `bundle "<id>": <adapter> adapter skipped N files in a/ — set bundles.<id>.adapter to "akm" to index them`. Silent when no bundle skips content. | Set `bundles.<id>.adapter` to `akm`, or keep the content out of the bundle. |
| `bundle-shared-path` | `warn`: a bundle's directory is inside another bundle's, so the files they share are indexed under the bundle configured first; the message names each pair (`evidence.pairs`: `inner`, `outer`). A config write refuses a new overlap; one that was configured earlier keeps working. Silent when no bundle is nested. | Move one directory out of the other (a wiki folder inside a bundle becomes its own bundle), or remove one bundle. |
| `state-unknown-bundle` | `pass` (information: it does not change the exit code): `state.db` holds proposals, improve runs or improve-ledger rows (`evidence.bundles`: `id`, `kind` and `rows` by table) filed under a bundle name or a directory (`kind`: `name`, `directory`) no configured bundle has, and not the working directory's own. State follows a bundle by its name, so a bundle renamed by hand in config leaves its rows under the old name; a bundle whose directory moved keeps them; a directory no bundle has is filed by its path. The rows are not touched and reattach when a bundle of that name is configured again, or one is configured at that directory (the next command that opens `state.db` to write re-files them; until then they are not reported). Silent when every row names a bundle, when there is no `state.db`, and when the config cannot be read. | Name the bundle back (`akm config set`), or leave the rows; rename a bundle with `akm bundle rename <old> <new>`, which carries them. |
| `semantic-search` | What the last `akm index` recorded about semantic search, with the index's entry and vector counts read now; no model load, no request. An unreadable index is always `fail`, even with semantic search off, because keyword search needs it too. Otherwise `pass` when every entry has a vector (local: on `onnxruntime-node`) or `semanticSearchMode` is `off`; `warn` when vectors lag entries, local embeddings ran on another runtime, or akm offers no local embeddings on this platform (`unavailable: platform`, where keyword search or an endpoint is the default); `fail` when the last index found it `blocked` (endpoint or model download failed) or `unavailable: load` (the runtime could not be downloaded or did not load), with the reason; `unknown` before the first index. | Fix the reason named; for an unreadable index, repair access or move the damaged index aside, then run `akm index`. `warn` for the platform: `akm setup --embedding off` for keyword search, or `akm setup --embedding <model> --embedding-endpoint <url>` for a remote endpoint. |
| `index-sources` | The sources the last `akm index` could not scan completely, as the index recorded them (`evidence`: bundle, component, path and reason for each). `warn`: at least one; the message names each, and entries from the source's last complete scan are kept. `pass`: every configured source was scanned. `unknown`: `idle` when there is no index yet, it recorded no list, or a build is running; `blocked` when the index could not be read. | Fix the named source (an unreachable path, a git or npm bundle that is not installed: `akm bundle update`), then run `akm index`. |
| `task-fail-rate` | `warn`: at least 5% of task runs in the window failed, or one task with at least 5 runs fails at that rate. The message says what it counted, `N runs of M tasks (X scheduled, Y manual[, Z with no recorded trigger])` (`evidence.taskRuns` holds the counts), and names the dominant failure reason (`timeout`, `non_zero_exit`, `parse_error`, ...) when one reason is at least half of the agent dispatch failures. Manual runs count: a failed manual run is a failure. `unknown` (`idle`): no task run in the window. | Inspect failed runs with `akm doctor log --task <id>` and `akm task doctor`. `evidence.agentFailureReasonCounts` breaks agent dispatch failures down by reason: every v4 `command` run and every v5 step that dispatched an agent counts (rows written before a step recorded its agent have no dispatch and are not counted). |
| `session-extraction` | `heuristic`. Reads the last 7 days of the extract ledger. `unknown`: nothing recorded (`reason` `off` when the active strategy does not enable extract, `idle` when it does, `blocked` when the config could not be read). `warn`: every session was skipped or failed for an infrastructure reason (`llm_unavailable`, `read_failed`, `exception`, `locked_concurrent`); the message names the reason and the connection or harness that ran extraction. Also `warn`: some sessions harvested but others had candidate writes fail (`proposal_write_failed`, including a session that queued only some of its candidates) and were not extracted again; a write only the validator refused does not count, and extracting the session again clears it. | Fix the named connection or harness; for write failures, run `akm proposal extract --session-id <id>` once the cause (a busy state.db, I/O, config) has cleared. `unknown` is normal on a machine that does not extract sessions. |
| `proposal-queue` | `deterministic`. Resolves the primary stash's proposal queue owner through the resolver extract calls before it spends model work. `unknown` (`off`): learning is off (`improve.enabled` is `false`), or learning is on and the configured improve strategy does not enable extraction (the message names the strategy) with no extraction in the last 7 days. `unknown` (`blocked`): the configured strategy does not resolve (for example a removed one). `warn`: learning is on and no configured bundle owns the queue, or its owner is not writable; the message gives the resolver's reason. | Register the stash as a writable bundle (`akm bundle add`) or mark its owner writable. akm never picks a replacement. |
| `auto-accept-validation` | `heuristic`. Reads `triage.promoted` and `gateAutoAcceptFailedCount` (only rows an older release wrote carry it) from the improve runs in the window. `warn`: proposals passed the confidence gate but failed validation (truncated description, invalid frontmatter); they stay pending. `unknown` (`idle`): auto-accept promoted and rejected nothing in the window. | Review them with `akm proposal list`. |
| `cli-version` | `warn`: a newer akm release exists on the channel this install follows (GitHub's latest release; on `next` also npm's `next` tag). The channel is the one `akm upgrade --channel` last recorded (`upgrade.channel`), else the one the installed version came from. `unknown`: `--no-probe`, or the release lookup failed (including a release with no tag). | Run `akm upgrade`: it follows the same channel. |
| `scheduler-binary` | `warn`: the akm binary recorded in the scheduler reports a different version than the running CLI. `unknown`: `--no-probe`, no scheduled task installed, no scheduler binary on this host (no `crontab`), or the recorded binary cannot be run. | When the scheduled version is older, run `akm doctor scheduler sync --rebind`. When it is newer, update the calling CLI or plugin first. An unorderable mismatch reports no rebind command. |
| `cli-usage-store` | `warn`: `metrics.db`, which holds the CLI usage tables (`cli_usage_meta`, `cli_usage_invocations`, `cli_usage_aggregates`), exists but cannot be read. Usage capture is fail-open, so an unreadable store stops collection without failing any command; this check is the only signal. Silent when the file is absent or readable. It never recreates the tables. | Move or delete `metrics.db` to restart collection. |
| `index-state-generation` | `warn`: usage links in state.db point at index entries that no longer match (an index and state.db from different generations). `unknown`: the run left it out because it reads all of state.db (AKM Desktop, until someone runs all checks). | Stop concurrent writers and run `akm index --full`. |
| `binary-config-skew` | `warn`: `config.json` has a `configVersion` newer than this binary knows. | Upgrade this install. |
| `egress-endpoints` | Every remote destination in the effective config, as one informational entry: enabled registries, git and website bundles, each connection's endpoint and the embedding endpoint (credentials in a URL are masked). Silent when nothing remote is configured. | Eyeball it against what you expect; a destination you did not configure came from an `extends` base or a shared bundle. |
| `type-directory-disagreement` | `warn`: an indexed asset's resolved type differs from the type its directory declares. Each line gives the file, both types, and the classifier signal that won (`winner`). | Review the listed files. A type is the path's alone, so a current index has no disagreement; one that does was written by an older release, and `akm index` repairs it without editing the documents. |
| `memory-cleanup-archive` | `pass` with size and file count when the working bundle has `.akm/memory-cleanup/archive` content and no git history (the purge does not run there). `warn` when a git-backed bundle has archived files the purge cannot remove (untracked, modified, or unverifiable in git). | Commit the archived files so the purge can remove them once they age out. |
| `data-dir-usage` | `warn`: the data directory is over 1 GB and either more than 3 times the size of `state.db`, `index.db`, and `logs.db` (with their WAL and SHM files), or one top-level subdirectory holds more than half of it. The message names that subdirectory and its size. | Inspect the named subdirectory. `backups/tasks/` holds task-file snapshots written by `akm migrate apply`; `akm doctor backups prune --dry-run` shows how much the old ones would free. |
| `workflow-files` | `warn`: workflow files remain in enabled, writable bundles, or a workflow run is `blocked`; workflows are removed in 0.11. The message counts the files by bundle root, the default bundle first, and names each blocked run; `evidence.bundles`, `evidence.files` and `evidence.blockedRuns` (`id`, `workflowRef`) list them. An `active` run is not reported. `unknown` when the bundles or the runs cannot be read. Silent when nothing is left. | `akm migrate status <bundle>/workflows/*.md` says what each file becomes and why one cannot convert; `akm migrate apply <path>` makes the task. Delete a workflow file once its task works: the check counts the files that are left. Finish a blocked run with `akm workflow resume <id>` or give it up with `akm workflow abandon <id>` before upgrading. |
| `opencode-major` | Only present when an installed harness on the `opencode` platform exists. `warn`: a harness's binary reports OpenCode major 1, which is Deprecated and removed in 0.11; the message names each harness, its binary and version (and any harness whose version could not be read). `unknown`: `blocked` when a binary's version could not be read, `not-probed` under `--no-probe` (no binary is run). Silent when every harness is OpenCode 2. The run notice is not printed for scheduled runs or in an akm that a task, improve or audit started, so this is where those show. | Install OpenCode 2, or set the harness's `bin` to an OpenCode 2 binary. |
| `plugin-version`, `codex-plugin-version`, `opencode-plugin-version`, `opencode-v2-plugin-version` | One check for each akm plugin an agent has (Claude Code, Codex, OpenCode 1, OpenCode 2); none for an agent without it. `evidence` holds `harness`, `installedVersion` (as the agent reports it), `channel` (`latest`, `next` or `pinned`) and, when looked up, `availableVersion` and `stale`. `warn`: `akm upgrade` would change the plugin (the channel has a newer build, or the plugin is to move to the saved channel); for an update that waits for OpenCode 1 to close the message says to quit it. `pass`: `akm upgrade` would leave it as it is. `unknown`: `not-probed` under `--no-probe`, `blocked` when the agent could not be read (the message carries the reason) or the newest release could not be looked up. | Run `akm upgrade`. |
| `state-db-readable` | `fail`: `state.db` cannot be read, is not a SQLite database (garbage or a truncated copy), or is missing in a read-only run (which does not create it). Every other check is skipped, because none of them can read it. | Check the owner and mode of the data directory (or point `AKM_DATA_DIR` / `XDG_DATA_HOME` at one you own). Not a database: the message carries the `.recover` steps, or move the file aside for a fresh one. Missing: index the library (AKM Desktop: Settings → Bundles & index → Update / reindex; `akm index`) or run any akm command that records state, such as `akm doctor`. |

## Connections, harnesses and the work on them

`connections-and-harnesses` is one check with one table. A connection row names the endpoint,
whether its key is held (never the key, nor the variable that holds it) and,
unless `--no-probe`, whether the endpoint answers; a harness row names its platform,
whether the binary is found and, unless `--no-probe`, what `--version` printed; a work row names
where that kind of work runs and with which model. `akm doctor info` prints the same
rows without contacting anything: key held and binary found only.

An explicit harness launch failure or interrupted probe is a warning with the error in its row.
A harness that merely exits nonzero for an unsupported `--version` has no version to report, not a launch failure.

The work rows are resolved by the resolvers the calls themselves use, so the
table never disagrees with a call. An unreachable endpoint is a `warn` like
every other finding here, never a `fail`.

The table's evidence names endpoints so an operator can tell which connection
was checked; it never includes credential values or the names of the variables
that hold them, and an endpoint's embedded credentials are masked.
