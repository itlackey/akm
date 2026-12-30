# Bundling akm

This is for anyone shipping `akm` inside their own product: a Docker image, a
plugin whose `node_modules` carries its own akm, or any other install a human
never runs `akm setup` inside. It says exactly what to call at boot and what
each call's JSON means — nothing about akm's internals you don't need.

## The contract

Three lines cover it:

1. **Pin** an exact `akm-cli` version and install it however you install
   things (npm, the standalone binary, a `node_modules` dependency).
2. **At boot, run `akm migrate apply`** (or `akm upgrade`, which runs it).
   It is offline, idempotent, needs no root, takes its own safety copies,
   prints one JSON plan, and exits `0` unless a file is genuinely blocked.
3. **Read `akm doctor --format json`.** Never grep error text — akm's
   wording is not a stable interface; the JSON fields are.

Everything below is detail in service of those three lines.

## `akm migrate apply`

```sh
akm migrate status        # read-only: what would change
akm migrate apply
```

In order, every run applies (or, under `status`, plans):

1. **config.json in its current shape** (`configFile`): unknown keys dropped,
   `configVersion` set, and the `engines` / `defaults` form converted to
   `connections` / `harnesses`. Config loading already does this in memory;
   this persists it under a backup. The API keys a config still holds in any
   form akm no longer reads move to `credentials.json` (`configFile.credentials`
   lists the entry names, never a value), and a leftover `models.json` is folded
   into the `models` of the connections and harnesses it names. `extends` is
   inlined, `secret://` values become `${ref}`, a bundle's `components` map is
   lifted onto the bundle, and an `AKM_BUNDLE_DIR` set in the environment is
   carried into config: the bundle at that directory, registered if none is,
   becomes `defaultBundle`, and the plan says to unset the variable. A config older
   than 0.9.32 (the legacy `stashDir`/`sources[]`/`installed` layout) is not
   converted by 0.10: `akm migrate` blocks before any step, with a message to
   install akm 0.9.32, run `akm migrate apply` under it, then upgrade. What
   each retired key becomes is the table in
   [Configuration](../reference/configuration.md#the-engines-form).
2. **Pending `state.db` migrations** (`stateMigrations`). Any command that opens
   `state.db` applies them; this step does it up front and reports what ran.
   `031-bundle-id-columns`, the one migration that takes a column away, first
   copies the file to `state.db.pre-031-bundle-id-columns.bak`. See
   [One-way state.db](#one-way-note-statedb-migrations-are-one-way) below.
3. **Task files** (`taskFilesV5`): every v4 task file, and a task or workflow
   file named on the command line (`akm migrate apply <file>...`), converted to
   task source v5 under one backup directory per run. A named file with no v5
   form is reported `blocked` and left alone; one that was not named is left
   alone and listed as `skipped` with its reason, since 0.10 still runs it. The
   rest still convert.
4. **Asset `engine:` keys** (`assetEngineKeys`): the retired `engine:` key on
   commands, agents, workflows and task sources rewritten to `connection:` or
   `harness:` by what the name is now, under one backup directory per run. A
   bundle akm may not change is skipped.
5. **Content refs** (`assetContentRefs`): refs in the text files akm indexes in writable
   bundles that still use the pre-#1432 spelling (`knowledge/WORK/x`, now
   `WORK/x`), in frontmatter and body, rewritten under one backup directory per
   run. An old spelling that is now another file's ref is listed in `shadowed`
   and left as written.
   The ref scan and rewrite is `src/core/asset/ref-rewrite.ts`, the same code
   `akm lint --fix` uses to rewrite links to a ref that `akm index` recorded as
   moved.
6. **Bundle policy** (`bundlePolicy`): in each writable bundle, `lint_skip:`
   frontmatter is stripped from the assets, and a `.gitignore` carrying the old
   `# akm: intentionally track env and secrets` marker adds
   `"tracked-secrets": ["**"]` to the bundle's `lint.skip`. `.gitignore` is
   never modified. The config is written first, the files then under one
   backup directory per run.
7. **Proposal records** (`proposalRecords`): proposals in `state.db` that an
   older akm recorded with the files they change (`changes[].path`, a target
   directory) are rewritten as the current record, which names assets by ref,
   in one transaction after a copy of the database
   (`state.db.pre-proposal-records.bak`). Until then every command reads them as
   converted and warns once. Dry run: `proposal records: <n> to rewrite`.
8. **Index root files** (`indexRootTypes`): files at the root of an akm bundle
   whose folder has a type folder's name (`agents`, `commands`, `workflows`,
   `memories`, `lessons`, `instructions`, `sessions`, `facts`, `secrets`), which
   an akm before 0.10.261206 indexed as that type or, under `workflows`,
   skipped. When the index holds any of them other than as the adapter files
   them now, the index is rebuilt once (`akm index --full`). Dry run:
   `index: <n> root file(s) in <bundles> to re-file`.
9. **Index filing** (`indexFiling`): an index an akm before 0.10.261214 filed
   is rebuilt once (`akm index --full`), so that unchanged files are filed as
   this akm files them: a note in a nested `skills` folder under its own ref,
   every file under `secrets/` as a secret with no text, and Markdown with the
   links in its text. Dry run:
   `index: rebuild once, to file what an older akm indexed as this akm does`.
10. **Scheduler rows** (`scheduler`): this installation's per-task rows in the
   OS scheduler move to the one `akm task dispatch` row: they are removed, then
   that row is written, and the descriptors `--scheduler-context` rows named go
   to `<data dir>/backups/scheduler-context/`. An image with no `crontab` has no rows and is
   current. Dry run: ``scheduler: <n> per-task row(s) to move to the `akm task dispatch` row``.

### The plan JSON

One JSON object on stdout, always, with one field per step. A current
install, nothing to do, as `akm migrate status` prints it (under `apply` the
per-step objects carry results instead — `applied` — with the
same step names):

```json
{
  "schemaVersion": 1,
  "status": "current",
  "blockers": [],
  "configFile": { "keys": [], "changed": false, "applied": false },
  "stateMigrations": { "pending": [] },
  "assetEngineKeys": { "schemaVersion": 1, "changed": 0, "skipped": 0, "files": [] },
  "assetContentRefs": { "schemaVersion": 1, "changed": 0, "skipped": 0, "refs": 0, "files": [], "shadowed": [] },
  "bundlePolicy": { "schemaVersion": 1, "changed": 0, "bundles": [], "notes": [] },
  "proposalRecords": { "schemaVersion": 1, "changed": 0, "message": "proposal records: 0 to rewrite" }
}
```

`akm migrate status tasks/nightly.yml` against a task file with no v5 form:

```json
{
  "schemaVersion": 1,
  "status": "blocked",
  "blockers": ["tasks/nightly.yml: invalid-v4-task (…)"],
  "stateMigrations": { "pending": [] },
  "taskFilesV5": [
    {
      "filePath": "tasks/nightly.yml",
      "status": "blocked",
      "reason": "invalid-v4-task",
      "detail": "…"
    }
  ]
}
```

`status` is one of:

- **`current`** — no step has anything to do. A no-op boot.
- **`ready`** — under `status`, a step has something `apply` will do.
- **`blocked`** — at least one item cannot be applied automatically (a
  genuine authoring problem, e.g. a task file the migrator can't rewrite
  unambiguously, or a config that fails validation). `blockers` names each one. `apply` still applies
  everything it *can*, then reports `blocked` and exits non-zero.

A pending `state.db` migration needs no human decision, so it is never
`blocked`: under `akm migrate status` it reads as
`ready` (the run would change `state.db`) and is listed in
`stateMigrations.pending`; a real `apply` always applies it.

Key fields:

| Field | Meaning |
| --- | --- |
| `stateMigrations` | `{ pending: string[] }` under `status`; `{ applied: string[], safetyCopyPath?: string }` after a real `apply`. `safetyCopyPath` is present only when `031-bundle-id-columns` ran against an existing database — see below. |
| `taskFilesV5` | Present when a v4 task file was found or files were named (`status <file>...`, `apply <file>...`): one entry per v4 task file and per named task or workflow file with `filePath`, `status` (`converted`, `skipped`, `blocked`), `reason`, `notes[]` (what version 5 does not keep, to change by hand), `taskFile` (the task a workflow file becomes) and, when blocked, `detail` and `guidance`. A v4 file that was not named and cannot convert is `skipped`, with its `reason` and `detail`, and does not change `status`. `taskFilesV5BackupPath` is the backup directory after a real apply. |
| `workflowFiles` | Present when workflow files remain in enabled, writable bundles: `bundles[]` (`bundle`: the bundle's root, `files[]`) and `message`, the files part of the line `akm doctor` prints for its `workflow-files` advisory. Reported only: a workflow file is converted when it is named, and it does not change `status`. |
| `assetEngineKeys` | `changed`/`skipped` counts and a `files[]` array with each rewritten file's `rewrites` (`at`, `from`, `to`). |
| `assetContentRefs` | `changed`/`skipped` file counts, `refs` (old-spelling refs found), a `files[]` array with each file's `refs`, and `shadowed[]` (`bundleId`, `from`, `to`): old spellings another file holds as its ref, not rewritten; and `reconcile[]`, present after an apply that rewrote files inside a git checkout: the checkout path and how to review, commit or restore the edits. Only asset files, `index.md` and wiki `schema.md` are rewritten. |
| `bundlePolicy` | `changed` (files to rewrite plus bundles whose config gains the skip), `bundles[]` (`bundleId`, `stripped`: assets whose `lint_skip` is removed, `skipTrackedSecrets`), and `notes[]`: a bundle with the marker and no config entry. After a real apply: `applied`, and `backupPath` when files were rewritten. |
| `proposalRecords` | `changed` (records of an older shape to rewrite; after a real apply, how many were rewritten) and `message` (`proposal records: <n> to rewrite`). After a real apply that rewrote records: `applied`, and `backupPath` (the copy of `state.db` taken first). |
| `indexRootTypes` | Present only when the step has work, including after an apply whose rebuild was skipped: `changed` (root files whose index row is not what the adapter gives them), `bundles[]`, `message`. |
| `indexFiling` | Present only when the step has work, including after an apply whose rebuild was skipped: `changed` (1), `message`. |
| `scheduler` | Present only when this installation has per-task rows in the OS scheduler: `rows` (their ids: to move, or after a real apply, moved), `enabled` (the refs `akm task dispatch` starts, `scheduler.enabled`), `message`, `backupPath` after a real apply that moved descriptors, and `warnings[]` when the sync has any. A failure the sync reports (an enabled `@reboot` entry, a task source it cannot read, an enabled ref whose task is gone) is a blocker, and nothing is changed. |

**Backups and their retention:**

- Task-file backups go to `<dataDir>/backups/tasks/<timestamp>-<uuid>/`,
  one directory per apply run that rewrote a file; nothing prunes them.
- Config backups go to `<cacheDir>/config-backups/config-<ISO-ts>.json`; akm
  keeps the newest **5** and prunes older ones.
- A `state.db` migration that drops schema writes a sibling copy next to
  `state.db` itself: `state.db.pre-<migrationId>.bak`, where `<migrationId>` is
  the first such pending migration. akm does not prune it. It is a rare,
  one-time event, so clean it up yourself once you've confirmed the upgrade, if
  disk space matters to your image.

**Exit codes:**

| Exit | Meaning |
| --- | --- |
| `0` | `current` or `ready`-and-applied — nothing left to do. |
| `1` | `blocked` — at least one item needs a human. |
| anything else | A crash, not a migration outcome: `{"ok":false,"error":"...","code"?:"...","hint"?:"..."}` on stderr, with the exit code from akm's normal error-classification table (`2` usage, `70` internal, `78` config). |

**Idempotency:** re-running `apply` against a `current` database/tree is a
no-op — safe to put in every boot, every time, on every replica.

**Offline, no root:** every step reads and writes files/SQLite it already
owns under your configured `$DATA`/`$CACHE`/bundle directories. Nothing here
touches the network or needs elevated privileges.

## `akm upgrade` in a bundled install

```sh
akm upgrade              # install a newer release if there is one, then migrate
akm upgrade --check      # check for updates only — no install, no migration step
```

`akm upgrade` always runs the migration step after its install step — on
install success, on install failure, and when there was nothing to install.
Its result carries the same plan under `migration`:

```json
{
  "currentVersion": "0.10.261122",
  "newVersion": "0.10.261130",
  "upgraded": false,
  "installMethod": "package-local",
  "message": "akm runs as a dependency of the package at /opt/myapp; upgrade that package to move akm.",
  "migration": { "schemaVersion": 1, "status": "current", "blockers": [], "stateMigrations": { "pending": [] } }
}
```

**`installMethod: "package-local"`** is the detection that matters for a
bundler: an `akm` living inside *another* package's `node_modules` (your
image's `tools/` dependency, a plugin's own `node_modules/akm-cli`) is never
`npm install -g`'d over — that would silently diverge from the copy the
parent package actually executes. akm reports `upgraded: false` and names the
parent package to upgrade instead; **its migrations still run**, exactly as
in every other install method. `installMethod` is one of `"binary"`,
`"bun"`, `"npm"`, `"pnpm"`, `"package-local"`, or `"unknown"`.

**Exit code:** `akm upgrade` exits `1` when `migration.status` is `"blocked"`
or `"failed"`, even if the install itself succeeded — an upgrade whose
migration didn't finish is not done. This makes plain `akm upgrade` (no
flags) a safe, idempotent container entrypoint step on every boot: on an
already-current install with nothing pending it is a fast no-op that exits 0.

After the install step it also updates the akm plugin of each agent harness
present in the image (Claude Code, Codex, OpenCode), reported under `plugins`;
see [`akm upgrade`](../reference/cli.md#upgrade) for the rules and the Codex hook-trust entries a headless image needs.

**`--check`** skips the migration step entirely — it only compares versions
and reports `updateAvailable` (plus the pending per-harness plugin updates). Use it for a version-drift alert, not as your
boot check.

## `akm doctor`

```sh
akm doctor --format json
```

Read the JSON. Never parse the human-readable text or grep for a phrase —
that wording is not a stable interface.

**Exit codes:** `0` (`status: "pass"`), `4` (`status: "warn"`), `1`
(`status: "fail"`).

The check that replaces grepping akm's refusal text is a **hard check**
named `state-db-migrations`. Every `state.db` open applies pending migrations
(copying the file to `state.db.pre-<id>.bak` first when one drops schema), so
after an upgrade the check passes and names what health's own open applied:

```json
{
  "name": "state-db-migrations",
  "status": "pass",
  "message": "Applied 2 pending state.db migration(s) on open (030-usage-events-created-at-index … 031-bundle-id-columns); the pre-migration copy is /data/akm/state.db.pre-031-bundle-id-columns.bak.",
  "evidence": {
    "path": "/data/akm/state.db",
    "pending": [],
    "applied": ["030-usage-events-created-at-index", "031-bundle-id-columns"],
    "backupPath": "/data/akm/state.db.pre-031-bundle-id-columns.bak"
  }
}
```

It is `fail` only when a pending migration could not be applied; `evidence.pending`
then names what is still pending. Watch this row's `status`, not error text.

## Container entrypoint sketch

```sh
#!/bin/sh
set -e
akm --version                 # optional: confirm the pinned version actually landed
akm migrate apply             # offline, idempotent — exits 1 only if genuinely blocked
akm doctor scheduler sync --rebind        # only if you schedule akm tasks inside this image
akm doctor --format json      # read this JSON; act on ok/status, never on message text
```

### Environment variables

A bundler that controls the filesystem layout should set these explicitly
rather than rely on `$HOME`-derived defaults:

| Variable | What it points at |
| --- | --- |
| `AKM_BUNDLE_DIR` | Deprecated, read until 0.11: the content bundle (`$STASH`). Instead register the bundle in config and make it `defaultBundle`; `akm migrate apply` run with the variable set does both, after which the image can drop it. |
| `AKM_CONFIG_DIR` | `config.json`'s directory. |
| `AKM_DATA_DIR` | Durable, non-regenerable data: **`index.db` and `state.db` live here.** This is the directory a migration snapshot's safety copy sits beside. |
| `AKM_CACHE_DIR` | Regenerable cache: installed git, npm and website bundles, config backups, task logs. If it is discarded, `akm bundle update --all` restores the bundles. |
| `AKM_STATE_DIR` | **Not** where `state.db` lives, despite the name — this is the XDG "state" directory. Holds the scheduler lock and, per bundle, `akm improve`'s whole-run lock (`locks/`) — see [Storage locations](../architecture/internals/storage-locations.md). Set it too, so those locks sit on the same persistent volume as the rest of akm's state rather than under `$HOME/.local/state/akm`. |

Set these to paths that persist across container restarts (a mounted
volume), or `akm migrate apply` will see an empty `state.db` on every boot
and never actually converge.

## Cold starts: carrying embedding vectors (Experimental)

A host with no persistent disk starts with an empty index, and nearly all of a
cold start is embedding. To carry the vectors over: at a checkpoint on a host
with a built index, run `akm index --export-vectors vectors.db`; copy
`vectors.db` to the fresh host; there run `akm index --import-vectors vectors.db`.
The keyword index is rebuilt as usual, and each entry whose embedded text is
unchanged takes its vector from the file instead of the embedder. The file holds
hashes and vectors only, no document text or paths. A different embedding model
or edited content is simply a miss and is embedded normally; a missing or
unusable file warns and indexes normally.

## One-way note: `state.db` migrations are one-way

Once a migration has run against `state.db`, there is no downgrade path. An
**older** akm that later opens the same file, such as a bundled akm beside a
newer one on `PATH`, continues with the schema it knows and warns once that the
database is newer; upgrade akm if its output looks incomplete. It keeps working
because a `state.db` migration only adds tables and columns. The exception is
`031-bundle-id-columns`: on a `state.db` past it, akm 0.10.261130 and older fail
their proposal and improve commands (exit 70, `no such column: stash_dir`), so
a bundled akm that old must be updated. If you need the ability to roll back a
bundled akm version, take your own backup of the whole data directory
(`$AKM_DATA_DIR`) before running `akm upgrade`/`akm migrate apply`. The
`state.db.pre-031-bundle-id-columns.bak` copy described above covers that one
step, not a general rollback.
