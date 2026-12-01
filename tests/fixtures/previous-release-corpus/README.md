# Fixture: previous-release corpus

Real-shaped task source files from prior releases, read through
`tests/integration/previous-release-corpus.test.ts` — the upgrade-smoothness
guard rail. See that test file's header for the policy these fixtures exist
to enforce.

Files:
- `task-v2.yml` — a conformant task v2 file: `schedule`, `command`,
  `enabled`, `timeoutMs`, `name`, `description`, `when_to_use`, `tags`.
  Refused at runtime naming `akm migrate apply` (the runtime reads only task
  source v4, #987) and converted by `akm-migrate`'s v2->v3->v4 planners.
- `task-v3.yml` — a conformant task v3 file: `akm.schedule`,
  `uses: akm/command`, `with.content`. Refused the same way and converted by
  the v3->v4 planner.
- `task-v4-schedule-enabled.yml` — a `version: 4` file exactly as 0.9.15's
  `akm task add --disabled` wrote it (`renderTaskYaml` in that release's
  `src/commands/tasks/tasks.ts`: `schedule: [{cron, enabled: false}]`, the
  same field order/tags/when_to_use richness as `task-v2.yml`). 0.9.15's v4
  grammar still accepted `schedule[].enabled`; this release's does not.
  Refused at runtime naming `akm migrate apply`, whose v4->v4 pass strips
  the key without reading its value.

- `config-v09-engines.json` and `models-v09.json` — a `config.json` in the
  `engines` / `defaults` form 0.9.x wrote (an LLM engine with an `apiKeyFile`,
  one with a `${secrets/...}` key, one with a literal key, one with a `$VAR`
  key, an agent engine, an `opencode-sdk` runtime, per-process `engine`,
  `workflow.judgeEngine`) and the user `models.json` overlay beside it
  (`__KEY_FILE__` is replaced by the test). Read in memory as `connections` /
  `harnesses`, and converted end to end by `akm migrate apply`.

The proposals-state.db fixture (a pre-#858 legacy `metadata_json` row) is
built programmatically inside the test — it is DB state, not a file, so
there is nothing to check in here for it.

The `AKM_BUNDLE_DIR` duplicate-`stash`-bundle fixture (#870) and the
retired-0.8-source-keys fixture (#863) are both built programmatically
inside the test (a `config.json` with a specific `bundles` shape, and a raw
JSON config, respectively) — there is nothing to check in here for them.

- `index-v25.sql` — a layout-25 index as `akm index --full` in 0.9.17-alpha.7
  wrote it over a small stash (memories with `xrefs`, `contradictedBy` and a
  `.derived` child, a superseded guide, a wiki page citing its raw source, a
  task targeting a workflow that targets a command), trimmed to the tables the
  layout-26 migration reads. Paths are rebased to `/fixture/stash`.

- `index-v20.sql` — a layout-20 index as `akm index --full` in 0.9.1 wrote it
  over a two-note stash: `entries` keeps the transitional NOT NULL columns
  layout 21 removed (`entry_key`, `dir_path`, `stash_dir`, `entry_json`,
  `entry_type`) beside the current ones, and `document_json` is NULL on every
  row. Trimmed to the tables the opener reads. Paths are rebased to
  `/fixture/stash`.

- `state-v0.9.32.sql` — the `state.db` schema at the migration floor: every
  `CREATE` statement in `sqlite_master` after the real migrations 001–029 ran
  (as SQLite stored them, in creation order), and those 29 ledger rows. Captured
  from the registry before it was replaced by the baseline; its 001–029 bodies
  were identical to tag v0.9.32's. Holds the baseline to the schema it replaced
  (`tests/integration/storage/state-db-baseline.test.ts`). No rows.

- `openpalm-consumer/` — downstream-consumer fixtures (#880) standing in for
  the shapes OpenPalm (a real, if unofficial, integration point) writes and
  schedules against: `config.json` (a `bundles` entry as its `akm-sources.ts`
  would write) and four task source v4 files exercising the grammar it uses
  (`run:`/`shell:`, `uses:`/`with:`, `timeout:` not `timeoutMs:`, no
  top-level `enabled:`, and the optional-`schedule:` manual-only shape).
  Static files only — nothing here wires up live to another repo.
