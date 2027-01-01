# Workspace read models and actions

The operations of [`akm-cli/workspace`](api.md#local-workspace-akm-cliworkspace) and the JSON they return, for a
trusted local host such as AKM Desktop. Each operation owns its behaviour (policy, revisions, the write lease,
redaction) and everything it returns comes from the function the matching CLI command renders, so it never disagrees
with the CLI. Transport (authentication, HTTP, status codes) belongs to the host; Desktop's is described in its own
documentation, not here.

**Experimental** (see [STABILITY.md](../../STABILITY.md)). The shapes below are what 0.10 ships; they may change in any
release, and nothing outside a host that tracks akm's version should depend on them. Use the CLI's `--format json` for
that.

## Conventions

- **Input and result.** An operation takes one input object (unknown fields are ignored) and returns the value shown as
  `data` in the examples below, or rejects with an `AkmError`. The examples keep the `{ "ok": true, "data": ... }`
  envelope a host puts around a result on the wire; an operation itself returns `data`.
- **Errors.** Failures keep a stable `code` (`PROPOSAL_NOT_FOUND`, `ASSET_NOT_FOUND`, `INVALID_FLAG_VALUE`, ...) and a
  kind: usage, not found, conflict, transient or config. A host maps kinds to its own statuses; the conflict codes
  (`ASSET_CONTENT_CHANGED`, `PROPOSAL_STALE`, `PROPOSAL_NOT_PENDING`, `ASSET_MUTATION_LEASE_HELD`, and a config refusal
  such as a read-only bundle) are exported as `CONFLICT_CODES`.
- **Redaction.** Config values under secret-like keys (`apiKey`, `token`, `password`, `secret`, `credential`,
  `authorization`, anything under `env` or `secrets`) are `"[redacted]"`; symbolic references (`$VAR`, `${secrets/name}`)
  are kept. Env and secret assets are never read; see `assets.show`. A host passes every result and error message
  through the exported `scrubUrlCredentials` before showing it, which masks credentials inside any URL (userinfo,
  `token=`, `api_key=`, `sig=`, ...); Desktop does this on every response.
- **Timestamps** are ISO 8601 UTC unless noted. Counts that cannot be computed are `null`, never `NaN`.
- **Reads.** A read operation opens `state.db` and `index.db` read-only and never creates or migrates them. With no
  `state.db`, nothing has been recorded yet: it reads as an empty one, and `health` passes with one `unknown` check
  (`reason: "idle"`). A `state.db` that is behind on migrations is reported, never read as empty: the operations that
  need it return `{ "available": false, "reason": "needs-migration" }` (`proposals.list`, `activity.pulse`,
  `assets.improvement`, `assets.searchMisses`, `activity.retrievalTrend`, `activity.improveImpact`, and `taskRuns`,
  `improveRuns` and `workflowRuns` with their usual shape). `events` reports `available: false` with its usual shape. `activity.overview`
  names it in `errors.state` and `health` reports it as a failing check. `activity.pulse` and `assets.improvement` raise the error that names an unresolvable bundle
  directory, and `activity.improveImpact` names it in `errors.proposals`, as `proposals.list` raises it. Searching and showing record no usage events and build no index. Reads write nothing to a bundle, config
  or database.

A `limit` input is a positive integer capped at 200.

## `activity.meta`

The running akm version, the machine's host name and the runtime.

```json
{
  "ok": true,
  "data": {
    "version": "0.10.261005",
    "hostname": "workstation",
    "runtime": "bun"
  }
}
```

`runtime` is `bun` or `node`. `hostname` identifies the machine running akm.

## `activity.hostVersion`

Compares the installed CLI version (`installed`) and an upgrade candidate (`latestVersion`, `updateAvailable`)
with the version of AKM serving the workspace. The result reports `skew`, `sameReleaseLine` and the server's
`releaseLine`. An unrecognizable installed version reports unknown skew and `sameReleaseLine: null`.
`upgrade` is `allowed` when the plan leaves the CLI version in place or targets a release the serving version can
read. A newer release is `held`. When the plan may change the CLI and its candidate cannot be read, the result is
`unknown`.

## `activity.overview`

Everything an overview needs in one call. Input:

| Parameter | Default | Meaning |
| --- | --- | --- |
| `metricsSince` | `30d` | Metrics window start, as `akm doctor metrics --since`. |
| `probe` | off | `true` probes whether each connection's endpoint answers and what each harness's `--version` prints, checks for a newer akm release (network), and runs the two checks that read all of `state.db`, which take seconds on a large one. Off by default, so loading an overview is quick and makes no outbound calls. |

```json
{
  "ok": true,
  "data": {
    "health": {
      "schemaVersion": 3,
      "ok": true,
      "status": "pass",
      "since": "2026-10-15T15:41:20.499Z",
      "hardChecks": [{ "name": "state-db-schema", "kind": "deterministic", "status": "pass", "confidence": "high", "message": "...", "evidence": {} }],
      "advisories": [],
      "metrics": { "taskFailRate": 0, "agentFailureRate": 0, "stuckActiveRuns": 0, "llmUsage": {} },
      "improve": {},
      "runs": [],
      "windows": [{ "name": "current", "since": "...", "until": "...", "runs": 1, "improve": {}, "metrics": {} }, { "name": "prior" }],
      "deltas": {}
    },
    "metrics": { "schemaVersion": 1, "window": {}, "usage": {}, "feedback": {}, "utility": {}, "llm": {}, "proposals": {}, "notes": [] },
    "improveRuns": [
      {
        "id": "run-1",
        "startedAt": "2026-10-16T15:42:09.487Z",
        "completedAt": "2026-10-16T15:43:09.487Z",
        "ok": true,
        "durationMs": 60000,
        "strategy": "default",
        "scope": { "mode": "all" },
        "modelCalls": {
          "total": 5,
          "failures": 1,
          "byProcess": { "reflect": { "calls": 3, "failures": 1 }, "triage.judgment": { "calls": 2, "failures": 0 } }
        },
        "usage": [{ "process": "reflect", "engine": "local", "model": "qwen", "calls": 3, "failures": 1, "promptTokens": 900, "completionTokens": 300, "totalTokens": 1200, "usageCalls": 3 }],
        "noCalls": [{ "process": "distill", "reason": "no_signal" }],
        "terminated": null,
        "errors": { "count": 1, "shown": [{ "ref": "memory:a", "mode": "reflect-failed", "error": "..." }] },
        "preRunSync": { "committed": false, "pushed": false, "skipped": true, "reason": "no remote" },
        "sync": { "committed": true, "pushed": false, "skipped": false },
        "triage": { "promoted": 2, "rejected": 1, "deferred": 0, "failed": 0, "skippedByCap": 0 }
      }
    ],
    "taskFailures": [{ "taskId": "weekly-review", "runs": 6, "failed": 2, "medianMs": 4000 }]
  }
}
```

- `health` is what `akm doctor --read-only --group-by run` returns, without its `scheduler` report (`--no-probe` unless `probe` is set). The bundled CLI
  runs it in a process of its own, so the host goes on answering meanwhile. See [CLI: health](cli.md#health) for the check list. The window is the last 24 hours, compared with the 24
  hours before it. A metric with nothing to measure is `null` (unknown), not `0`: `taskFailRate` when no task ran in the
  window, `agentFailureRate` when no agent was dispatched. When `state.db` cannot be read, `metrics` holds `null` in
  every field and `improve` is `null`. `0` means there were runs and none failed.
- `metrics` is what `akm doctor metrics` returns (without `rows`); see [CLI: metrics](cli.md#metrics).
- `improveRuns` are the last 10 real (non-dry-run) improve runs, newest first. `preRunSync`, `sync` and `triage` are `null`
  when the run did not record them; `modelCalls` is empty for runs from before the usage report existed.
  `usage` is the run's own persisted usage report: one entry per process, execution target (`engine`) and `model`, with
  calls, failures and tokens (`usageCalls` is how many calls reported tokens; the token sums cover only those, the rest are
  unknown, not zero), and `noCalls` the enabled processes that made no call, with the recorded reason. It is read as
  recorded, never rebuilt from events (they carry no run id), so a run recorded before the report existed, or terminated
  before it, has `usage: []`. `terminated` is `{ reason, at, errorMessage }` when the record says the run was stopped
  by a signal or an exception, else `null`. `errors` are the failed actions' recorded error texts (`count` in all, at most 20 in `shown`).
  Values akm redacted when it wrote the record stay redacted.
- Activity uses `metrics.usage.daily`, counting search/curate summary events rather than individual hits.
- `metrics.usage.searchMedianMs` uses recorded nonnegative durations (`totalMs >= 0`), like the daily latency median of
  [`activity.retrievalTrend`](#activityretrievaltrend). The daily feedback
  count in `metrics.usage.daily` counts signed rows only, like `metrics.feedback.totals`.
- `taskFailures` lists the tasks in `metrics.window` with at least one failed run, ordered by failure count:
  failed runs over runs, highest first, then failed runs, then runs, then id, limited to 20. Nonfailed runs are not
  assumed successful, nor are absent runs evidence of a successful scheduled task.
  Details are available from `activity.taskHistory`. Missing/unreadable state yields `null` rather than a healthy empty list.
- Charts must retain `metrics.notes` about missing stores and retention; none of these series imply complete history.
  Improve runs remain the latest 10 across all dates, independently of the metrics window.
- A section that fails is `null` (`[]` for `improveRuns`) and named in a top-level `errors` object
  (`{ "errors": { "metrics": "..." } }`); the others still load. `errors` is absent when nothing failed.

## `activity.improveRuns`

Optional `since` (default `30d`). Every real (non-dry-run) improve run that started in the window, newest first:
`{ available, window, runs: [{ id, startedAt, completedAt, ok, durationMs, strategy, scope, terminated, error, changes }] }`.
`terminated` says whether the run was stopped; `error` is the reason recorded for it, or the first error of a run that
did not succeed, else `null`. `changes` is how many assets the run wrote a change for, or `null` when that was not
recorded. A state.db that needs a migration is `available: false`.

## `activity.improveRun`

Requires `id`. Returns the one improve run with that id, however old (the overview lists the latest 10), in the shape of
an `improveRuns` entry above. An unknown id throws `NotFoundError` (`IMPROVE_RUN_NOT_FOUND`).

## `activity.health`

The `health` part of `activity.overview` on its own, with the same `probe` parameter.
The checks start programs and read all of `state.db`, so a host keeps the report and does not ask for one per page. `signal`
(an `AbortSignal`) ends the process.

## `activity.reportUsage`

No input. AKM Desktop's server calls it once at start. Sends the Desktop daily usage report when it is due (at most
once per UTC day, not when `usage.report` is `false`) and returns `true` when the server accepted it. It never throws
and never waits on the network for longer than a few seconds. What is sent is listed in
[Data and Telemetry](data-and-telemetry.md#daily-usage-report).

## `activity.taskHistory`

Requires `taskId`; optional `since` (default `30d`, same syntax as metrics), `until` (default now) and `limit` (default
50, maximum 200). A run's own `startedAt` as both `since` and `until` reads that one run, however old.
Returns `{ available, totalCount, count, runs }`, newest first. Each run has
recorded `status` (an `active` run whose process is gone is `interrupted`, as `akm task history` shows it), `startedAt`, nullable `durationMs`, nullable `trigger` (`schedule` when the OS scheduler started
it, `manual` otherwise; `null` on a run recorded before akm stored it, or one that failed before it was dispatched),
nullable `targetKind` (`command`, `workflow`, ...), `targetRef` (the workflow's ref), `engine` (what ran a command or
prompt task) and `bundle` (the bundle the task was read from), and nullable decoded `detail` (`reason`, `error`, `exitCode`, `runId` when recorded). Invalid/missing
historical detail stays unknown. No log paths are returned or files read; these are existing state.db records.
`available: false` means state.db needs a migration, not that this task has never failed. The run's output is
[`activity.taskRunLog`](#activitytaskrunlog).

## `activity.taskRunLog`

Requires `taskId` and the run's `startedAt` as `activity.taskHistory` lists them. Returns the run's recorded output from
`logs.db`, read-only: `{ available: true, truncated, lines: [{ stream, level, line }] }`, oldest line first, at most 500
lines (`truncated` says there were more). Output is stored already redacted. `{ available: false, reason: "absent" }`
when there is no `logs.db`; nothing is created or migrated.

## `activity.taskRuns`

Optional `since` (default `30d`). Every scheduled-task run that started in the window, for all tasks, newest first:
`{ available, window, truncated, runs: [{ taskId, status, startedAt, finishedAt, durationMs, trigger, targetKind,
targetRef, detail }] }`. `status`, `trigger` and `detail` are as in `taskHistory`. At most 20,000 runs; `truncated` says
the window held more. `taskHistory` has one task's runs with their engine and steps.

## `activity.workflowRuns`

Optional `since` (default `30d`). The workflow runs created in the window, or still active, newest first, as `akm
workflow list` lists them: `{ available, window, runs: [{ id, workflowRef, title, status, createdAt, updatedAt,
completedAt, failureReason, harness, session }] }`. `failureReason` is the reason recorded for the first unit that failed
in a failed run's failed step (`null` when none was). `harness` and `session` are the agent that started the run, when it
was recorded.
Child runs are not listed; they are in their parent's `workflowRun`. Like the other activity reads it uses the read-only
state connection: a state.db that needs a migration is `available: false`, and nothing is created or
migrated.

## `activity.workflowRun`

Requires `id`. One run as `akm workflow status <id> --units` reads it: `{ run, steps, units, children }`. `run` is the
run summary without its params. `steps` are in order (`id`, `title`, `status`, `sequenceIndex`, `completedAt`). Each
unit has its step, phase (`gate` for a gate check), status, runtime kind, engine, tokens, start and finish, failure
reason, its clipped and redacted diagnostic, and `attempts` (`attempt`, `phase`, `status`, `startedAt`, `finishedAt`,
`tokens`, `failureReason`). A step has no start time of its own; its units' times give its span. An unknown id, or a
state.db that is absent or needs a migration, is a `NotFoundError` (`WORKFLOW_NOT_FOUND`); nothing is created or
migrated.

## `activity.events`

Optional `since` (default `24h`) and `until` (default now). Every search, show, feedback and curate row of the window
from every source, oldest first, as `akm doctor metrics --detail full` lists them (`rows.usage`):
`{ available, window, truncated, events }`. Each event carries `byPerson`: `true` for the person's own events (the ones
`akm doctor metrics` and `assets.searchMisses` count), `false` for an agent's, improve's or a task's. A search writes one summary row (no `ref`, with `resultCount`) and one row
per hit. An event carries `agent: { harness, session? }` when the agent harness that made it was recorded (from this
release; older rows have none). At most 20,000 events; `truncated` says the window held more.

## `assets.graph`

Input: `links` (default `true`); returns a promise. Every asset of the enabled bundles (no `env`, `secret` or `session` assets) and the links between
them, in column form, so 30,000 assets stay a few megabytes:

```json
{
  "available": true,
  "note": "…",
  "types": ["knowledge", "memory"],
  "bundles": ["team-wiki"],
  "beliefs": ["superseded"],
  "use": { "since": "2026-08-15T08:00:00.000Z", "source": "user" },
  "usePolicy": { "recentDays": 30, "oldDays": 180 },
  "feedback": { "since": "2026-08-15T08:00:00.000Z", "source": "user" },
  "kinds": ["xref", "links_to"],
  "tags": ["deploy"],
  "nodes": { "ref": ["team-wiki//knowledge/a"], "title": ["Deploy the wiki"], "type": [0], "bundle": [0], "belief": [-1], "shows": [12],
             "lastShownAt": ["2026-11-02T09:14:03Z"], "useClass": ["recent"], "modifiedAt": ["2026-03-30T17:02:11.000Z"],
             "positive": [2], "negative": [0], "tags": [[0]] },
  "links": { "from": [0], "to": [3], "kind": [1] },
  "duplicates": { "threshold": 0.96, "a": [0], "b": [9], "cosine": [0.9871], "truncated": false },
  "groups": { "count": 36, "group": [4], "x": [12.5], "y": [-3.1], "z": [40.2] }
}
```

Node `i` is index `i` of every `nodes` array; `type`, `bundle`, `belief` and `kind` index `types`, `bundles`, `beliefs`
and `kinds`, and each entry of `nodes.tags[i]` indexes `tags`, the asset's own frontmatter tags (lower case, once each).
`title` is the title the asset gives itself, its frontmatter title or else its first heading, and `null` without one.
`bundles` runs from the bundle with the most assets to the one with the fewest. `belief` is the asset's recorded belief
state, `-1` when it has none. A link runs from the asset that declares it to its target; links whose target is missing,
of a type that is not returned, or in a bundle that is not enabled are left out. With `links: false` none is read, for a
view that shows none. `shows` is counted from the usage
events when the operation is called: events of source `user` (people and their agent sessions, not scheduled tasks or
Improve) at or after `use.since`, the start of the usage retention window, on the hour, so that two reads of an unchanged
library are the same. It is zero, and the note says so, when no usage history is available. `lastShownAt` is the latest of those shows (UTC), `null` when there is none in the window.
`positive` and `negative` count feedback from people inside the retention window, as search ranks by it (a negative
answered by an accepted fix does not count). `feedback` is `null`, and every count zero, when the state store could not
be read: zeros then are not measurements, and a reader shows feedback as unavailable. `modifiedAt` is the file's modification time as the last `akm index` that read
the file recorded it, `null` when it recorded none; in a Git checkout it is when the file was last written there, not its last commit.
`nodes.useClass` reports recent or earlier reads (`recent`, `earlier`), or unread assets edited within or before the
configured classification window (`new`, `unread`). The time windows are reported in `usePolicy`. A class is
`null` when usage is unavailable or an unread asset's edit date could not be read.

`groups` and `duplicates` are computed by `akm index` at the end of each build whose vectors changed, over every
embedded asset, and stored in `index.db`; the read only looks them up. The embedded assets are grouped by meaning
(spherical k-means on their vectors, from a fixed start, so the same vectors give the same groups), at most 36 groups.
`groups.group[i]` is asset `i`'s group (`-1` when it has no vector), and `x`, `y`, `z` its place in 3D: groups alike in
meaning lie near each other, and an asset sits inside its group's sphere. `duplicates` lists pairs of assets (indexes
into `nodes`) whose stored embeddings have a cosine of at least `threshold` (0.96), most alike first, at most 2,000
(`truncated` says there were more); only pairs inside a group are compared. Pairs and places of assets that are not
returned (a bundle that is not enabled) are left out. Both are `null` without at least eight embedded assets, and until
an `akm index` of this release has run, and the `note` says so; a reader shows near-duplicates as unavailable, not as none. `available` is `false`, with a `note`, when there is no index.

## `bundles.list`

One card per configured bundle, plus the index state. Git status is read from the repository as it is: nothing is
fetched, so `ahead`/`behind` are measured against the remote-tracking branch as the last `akm sync` left it. That takes
several git commands a bundle: `{ git: false }` leaves them out, `git` is then `null`, and `inGit` still says whether the
bundle is in a repository.

```json
{
  "ok": true,
  "data": {
    "defaultBundle": "stash",
    "defaultWriteTarget": null,
    "writeTarget": { "name": "stash", "blocker": null },
    "starter": { "source": "https://github.com/itlackey/akm-stash", "identity": "github:itlackey/akm-stash" },
    "workingStash": null,
    "bundles": [
      {
        "name": "stash",
        "kind": "filesystem",
        "default": true,
        "source": { "kind": "path", "locator": "/home/me/akm" },
        "identity": null,
        "path": "/home/me/akm",
        "writable": true,
        "writeBlocker": null,
        "version": null,
        "exists": true,
        "itemCount": 14,
        "byType": { "fact": 12, "knowledge": 2 },
        "inGit": true,
        "git": {
          "branch": "main",
          "upstream": "origin/main",
          "ahead": 1,
          "behind": 0,
          "uncommitted": 0,
          "lastCommit": { "sha": "7591a50789d4cddc", "time": "2026-10-16T10:46:41-05:00", "subject": "akm save 2026-10-16 10:00:00" }
        }
      }
    ],
    "index": {
      "entryCount": 14,
      "byType": { "fact": 12, "knowledge": 2 },
      "lastBuiltAt": "2026-10-16T15:34:00.512Z",
      "hasEmbeddings": false,
      "embeddingCount": 0,
      "embeddingCoverage": 0,
      "semanticSearch": { "mode": "off", "status": "disabled" }
    }
  }
}
```

- `kind` is `filesystem`, `git`, `npm` or `website`. `source` describes where the bundle comes from; `path` is its local
  root (`null` if it has none).
- `writeBlocker` is `null` when akm would accept a write to the bundle now, and otherwise the sentence the write would
  be refused with (disabled, not writable, an adapter that takes no AKM asset writes, a Git bundle that is not a
  checkout or is detached). It runs the write path's own checks and changes nothing, so a card never disagrees with a
  save.
- `writeTarget` is where a write goes when no bundle is named, as akm's write path resolves it: `name` is that bundle
  (`null` when none resolves) and `blocker` is the sentence a write would be refused with, or `null`. Clients show this
  and do not combine `defaultWriteTarget` with anything.
- `identity` names where a bundle comes from, parsed by the code `akm bundle add` uses, so the same repository or package
  has the same identity however its address is written (`github:itlackey/akm-stash` for `github:itlackey/akm-stash`,
  `https://github.com/itlackey/akm-stash.git` and its other spellings). It is `null` for a folder, a website, or an
  address that does not parse. `starter` is the AKM starter bundle: `source` is what `bundle add` takes and `identity`
  is compared for equality with a card's.
- The default bundle's card comes first; the rest keep their configured order.
- `workingStash` is `{ path, git }` for the directory akm reads besides the configured bundles (`AKM_BUNDLE_DIR`, or the
  platform stash when no `defaultBundle` is set). `git` has the same shape as a card's `git`. It is `null` when a
  configured bundle already covers that directory or it cannot be resolved.
- `git` is `null` unless the bundle's root is itself a git repository. `upstream`, `ahead` and `behind` are `null` without an
  upstream; `branch` is `null` on a detached HEAD; `lastCommit` is `null` for a repository with no commits. `uncommitted` is the
  number of files `bundles.commit` (`akm sync`) would commit now, from the selection the sync itself uses (ignored files,
  nested repositories and work outside the bundle are left out); `null` when git could not list the changes.
- `index` mirrors `akm doctor info`'s `indexStats` and `semanticSearch`. `embeddingCoverage` is embeddings over entries
  (`null` for an empty or missing index). `unavailable` and `unreadable` appear only when `akm doctor info` reports them.
- Cards also include `enabled`, the raw `writableSetting`, `settingsSource`, the bundle's `adapter`, whether it was
  `detected` rather than configured, and its `root` (`.` when not set). Disabled bundles remain visible. Counts
  describe the existing index; they are not a live file catalog.

## `assets.bundleFiles`

Lists one directory in an enabled registered bundle.
`bundle` selects its resolved content root; `path` is relative to it (default:
root); `hidden=1` includes dot-files. Absolute paths and symlink escapes are
refused. Internal symbolic links can be traversed; unavailable links are labelled.

The result is `{bundle, path, parent, indexAvailable, entries}`.
`parent` is null at the root. Each entry has `name`, bundle-relative `path`,
`kind` (`directory`, `file`, or `other`), and `assets: [{ref, type}]`,
with optional `symlink`, `unavailable`, `size` (a file's bytes) and `modified` (ISO time; both absent when the file cannot be read). Directories sort first, then names.
Internal links retain their displayed path and their target's indexed assets.
Assets come only from exact physical-file rows already in the index; absent
indexes leave them empty. No recursive scan is run, index written, or source
refreshed, and no file's content is listed: the first bytes of a file that is
neither protected nor managed are probed to tell text from binary, and a protected
file is never opened.

Each entry also carries `actions`, what akm accepts doing to it:
`{ read, edit, move, copy, retire, delete }`, each `{ "allowed": true }` or
`{ "allowed": false, "reason": "<sentence>" }`. `move` is rename or move. The
verdicts run the checks the operations run, so a control shown from one never fails
after the click:

- Reading, editing, moving and deleting a file or folder, and making an untyped file, are plain file operations: they need
  only a bundle that is not read-only, so a writable bundle of any adapter (claude, opencode, ...) can be edited and
  reorganised. A read-only bundle refuses `edit`, `move`, `retire` and `delete` with "Bundle <name> is read-only: akm does
  not write to it, and an update would replace the edit." `retire` (and making a typed asset) is an akm asset write and also
  carries the write path's sentence (`bundles.list`'s `writeBlocker`), so a bundle of another adapter refuses it with
  "Bundle "claude" uses adapter "claude", which does not support AKM asset writes." `read` and `copy` leave a bundle as it is.
- A listing entry reports `read` and `edit` from probing the first bytes of the file (about 70 ms more than no probe for a
  folder of 5,000 files).
- An env or secret file, and a folder where akm's directory rules would type a file env or secret, refuse every action: they are shown and
  edited from the protected-file view. `.git/` and `.akm/` refuse every action: "`.git/` is managed by akm."
- `read` and `edit` need a text file: "This is not a text file." for binary, invalid UTF-8 or a file over 8 MiB, and
  "This file cannot be opened: ..." with the cause when the probe failed. A folder has no text to open.
- A skill's `SKILL.md` refuses `move` ("A skill moves as its folder."), and its `copy` verdict says `as` the folder it copies instead (`{ "allowed": true, "as": "skills/backup" }`, which `assets.copyEntry` does for the manifest); `retire` refuses a skill, env, secret and
  session asset (the retire guard `documents.retire` applies) and a file that is not an indexed asset.
- `delete` is for a file that is not an asset and for an empty folder; an asset is retired, not deleted.

The result also has `newFile`: `{ "allowed": true, "type": "lesson" }` for the folder shown, where `type` is the type
akm's directory rules give a new file there (`null`: none, a plain file), or `{ "allowed": false, "reason", "type": null }`
for a place akm refuses (a nested protected folder, a managed folder, a bundle akm does not write). In the top-level
`env/` and `secrets/` the new file is `{ "allowed": true, "type": "env" }` or `"secret"` with `"through": "protected-editor"`: it is
made by `sensitive.save`, not `documents.createFile` (which refuses a protected place). `place`
(`{ "allowed": true }` or `{ "allowed": false, "reason" }`) is whether a folder may be made in the folder shown, or a file or
folder moved into it: plain file operations, which need only a bundle that is not read-only and a place that is neither
protected nor managed (so `skills/` takes a folder though it takes no file of its own).
The plain-file routes of a host must refuse what these verdicts refuse.

## `config.get`

The effective configuration, as `akm config list` shows it, with where each value comes from.

```json
{
  "ok": true,
  "data": {
    "path": "/home/me/.config/akm/config.json",
    "exists": true,
    "config": {
      "semanticSearchMode": "off",
      "connections": { "default": { "endpoint": "https://llm.example.test/v1?token=%5Bredacted%5D", "models": { "fast": "chat-model" } } },
      "harnesses": { "claude": {} },
      "defaultBundle": "stash"
    },
    "automaticWriteTarget": { "name": "stash", "path": "/home/me/akm", "workingStash": false },
    "projectWarnings": [],
    "entries": [
      { "path": "semanticSearchMode", "value": "off", "source": "file" },
      { "path": "output.format", "value": "json", "source": "default" }
    ],
    "connections": [{ "name": "default", "endpoint": "https://llm.example.test/v1?token=%5Bredacted%5D", "models": { "fast": "chat-model" } }],
    "harnesses": [{ "name": "claude" }],
    "env": [{ "name": "AKM_BUNDLE_DIR", "value": "/home/me/akm" }]
  }
}
```

- `config` is the redacted effective config tree. `entries` is the same data flattened to one row per leaf (arrays are
  leaves) with `source`: `default` (no config file sets it), `file` (this install's `config.json`),
  `extends:<ref>` (a config it extends), or `null` when the key cannot be traced (a key containing a `.`).
- `automaticWriteTarget` is `{ name, path, workingStash }` for where a write goes when `defaultWriteTarget` is empty:
  `AKM_BUNDLE_DIR` when set (even with a `defaultBundle`), otherwise the default bundle. `workingStash` is `true` when
  that directory is the one `bundles.list` reports as the working stash. It is `null` when neither exists, so writes
  need a target.
- `projectWarnings` lists, in akm's own words, what it ignores in the `projects` of this install's `config.json` (a
  relative path, a filter of the wrong shape, a reserved name). `localProjects` names the projects that file holds;
  any other project in `config.projects` is inherited from an `extends` base. Project values are not redacted: they
  hold no credentials.
- `connections` and `harnesses` are `config.connections` and `config.harnesses` as lists, each entry with its `name`
  and the entry's own keys (a connection's `endpoint` and `models`, a harness's `platform`, ...); keys are never
  included (`apiKey` shows as `[redacted]` or its `$VAR` reference). A connection's `keyState` says how its key is held:
  `env-set` or `env-unset` for a `$VAR` that is or is not set where the server runs, `credentials` for a stored key, or
  `none`. Reachability is a health probe, not config: use `activity.health({probe: true})`. When a connection cannot be validated after redaction, `connectionWarnings`
  reports the problem by name and the connection row retains its redacted fields and source.
- `env` lists the `AKM_*` environment variables set for the server, which override paths and other settings. A
  secret-like name (`...KEY`, `...TOKEN`, ...) has `value: "[redacted]"`.

## `proposals.list`

The proposal queue, as `akm proposal list` reads it. Input: `status=pending` (default) or `recent`, `limit` (default 100).
Optional `source` and `age` (`underDay`, `underWeek`, `older`, `unknown`) filter before applying the limit.
Age is less than one day, one to seven days, seven days or more, or an invalid/future date. It uses the most recent
reopen timestamp when present. `totalCount` is the filtered count; `fullCount` and `bySource` describe the full
selected status queue. `backlog` groups that full queue by source and these four age bands, before any list cap.
It is a current snapshot, not a time-series of historical queue size.

- `pending`: the pending queue, oldest-waiting first.
- `recent`: accepted, rejected and reverted proposals, most recently decided first.

```json
{
  "ok": true,
  "data": {
    "status": "pending",
    "totalCount": 3,
    "fullCount": 3,
    "bySource": { "consolidate-pair": 2, "reflect": 1 },
    "backlog": [{ "source": "consolidate-pair", "underDay": 2, "underWeek": 0, "older": 0, "unknown": 0 }, { "source": "reflect", "underDay": 0, "underWeek": 1, "older": 0, "unknown": 0 }],
    "proposals": [
      {
        "id": "d6bb7f94-69aa-48cf-9084-5dba2fa1afb3",
        "source": "consolidate-pair",
        "ownChange": false,
        "ref": "stash//knowledge/old-note",
        "title": "Old note",
        "type": "knowledge",
        "status": "pending",
        "createdAt": "2026-10-16T15:46:41.896Z",
        "updatedAt": "2026-10-16T15:46:41.896Z",
        "waitingSince": "2026-10-16T15:46:41.896Z",
        "confidence": null,
        "gateDecision": { "outcome": "deferred", "reason": "judgment-deferred", "decidedAt": "..." },
        "review": null,
        "isRetire": true,
        "retirement": {
          "retiredRef": "stash//knowledge/old-note",
          "successorRef": "stash//knowledge/new-note",
          "reason": "duplicate",
          "judgeLabel": "duplicate",
          "judgeReason": "Same procedure, newer wording.",
          "cosine": 0.93,
          "onlyInRetired": [],
          "onlyInSuccessor": ["Adds the rollback step."],
          "continuityRisk": null
        }
      }
    ]
  }
}
```

- `totalCount` and `bySource` count the whole selection; `proposals` holds the first `limit`.
- `title` is what the asset calls itself, as search returns it; for an asset that is not in the index (a new or an
  archived one) it comes from the text the proposal holds: the frontmatter `title`, else the first top-level heading.
  It is `null` when there is neither, and always for an env or secret target. `type` is the asset's type, `null` when
  neither the index nor the ref's folder gives one.
- `ownChange` is `true` for what a person did themselves and applied at once: an archive by hand, or the typed fix of
  `akm feedback`. Its `source` (`propose`, `feedback`) alone does not tell it from a suggestion.
- `waitingSince` is the last reopen, else creation: the age to show. `decidedAt` is `null` while pending, else the
  decision time (a reverted proposal is dated by its accept). `gateDecision` is the drain's or quality gate's
  verdict (`outcome`: `staged`, `auto-rejected`, `deferred`, ...; `reason` is a stable token). `review` is
  `{ outcome, reason?, decidedAt, decidedBy? }` on a decided proposal; `decidedBy` is `triage` or `human` and is absent
  when the decider was not recorded (older decisions, system archives, reverts written before a revert kept its accept's
  decider): decider unknown.
- `retirement` is `null` unless the proposal retires an asset (`isRetire`). `continuityRisk` is
  `{ failingQueries, unverifiedQueries?, ranks }` when the continuity check flagged the pair, else `null`.
- Refs are durable `bundle//conceptId` refs.

Two further filters drill down from a chart: `week=YYYY-MM-DD` (a Monday) keeps proposals whose current decision was made
that ISO week (UTC), and `class=judge|you|unknown|rejected|reverted` keeps one outcome class. They combine with `source`
and `age`.

## `proposals.get`

One proposal, as `akm proposal show` plus `akm proposal diff`. `:id` is a proposal id, or an unambiguous prefix of a
pending one, or an asset ref. Unknown: `PROPOSAL_NOT_FOUND`.

```json
{
  "ok": true,
  "data": {
    "proposal": {
      "id": "d6bb7f94-69aa-48cf-9084-5dba2fa1afb3",
      "source": "reflect",
      "ownChange": false,
      "ref": "stash//lessons/rg",
      "title": null,
      "type": "lesson",
      "status": "pending",
      "stale": false,
      "createdAt": "2026-10-16T15:46:41.896Z",
      "updatedAt": "2026-10-16T15:46:41.896Z",
      "waitingSince": "2026-10-16T15:46:41.896Z",
      "confidence": null,
      "gateDecision": null,
      "review": null,
      "isRetire": false,
      "retirement": null,
      "sourceRun": "run-1",
      "proposedTarget": { "source": "stash" },
      "payload": { "frontmatter": { "description": "Use ripgrep" } },
      "changes": [{ "op": "create", "ref": "stash//lessons/rg" }]
    },
    "validation": {
      "ok": true,
      "findings": [{ "kind": "invalid-description", "message": "...", "severity": "warn" }]
    },
    "diff": {
      "unified": "--- /dev/null\n+++ stash//lessons/rg (proposed, new asset)\n@@ 0,0 1,9 @@\n+---\n...",
      "isNew": true,
      "targetPath": "/home/me/akm/lessons/rg.md",
      "before": null,
      "after": "---\ndescription: Use ripgrep\n---\n\nPrefer rg over grep.\n",
      "truncated": false,
      "redacted": false,
      "document": { "bodyStart": 33, "entries": [{ "key": "description", "...": "as documents.frontmatter returns them" }] }
    },
    "diffError": null
  }
}
```

- `proposal` carries the full metadata (everything `akm proposal show` prints) except content: the proposed text is in
  `diff.unified` and `diff.after`, `payload.content` is omitted, and `changes` lists `{ op, path }` only. The prior content kept for
  `akm proposal revert` is returned only as `diff.before`. The summary fields from the list are repeated, and `retirement` is the full
  record (with content hashes) on a retire proposal, with `successorTitle`: the title of the asset that stays, or `null`.
- `stale` is `true` on a pending proposal whose target (or, for a retirement, either asset) changed after the proposal
  was made: `proposals.accept` refuses it with `PROPOSAL_STALE`. The list does not carry it, because it reads each asset.
- `diff.before` and `diff.after` are the two texts the unified diff compares, read the same way (same target
  resolution as accept): the asset as it is now (`null` when the proposal creates it) and the content accept would
  write. A host lines them up itself, because the unified text pairs lines by position and so shows one inserted
  line as a rewrite of everything after it. Each is cut at 512 K characters; when either was, `truncated` is `true` and
  `unified` is the fallback. For a retire proposal both are `null` (the file leaves; nothing is proposed). For an
  env or secret target both are `null`, `redacted` is `true` and `unified` is a one-line notice: their content is never
  returned.
- For an accepted or reverted proposal the diff is what its accept changed: `before` is the content the accept replaced
  and `after` the content it wrote, both as recorded then. `before` is `null` with `isNew` `false` on an old record that
  kept no prior content.
- `diff.document` is for a reader that shows an added or archived asset as a document: `bodyStart` is where the text
  begins after the frontmatter, and `entries` are the frontmatter fields. It is `null` for a change to an asset that is
  there, when the text is cut or redacted, and for a file that is not Markdown.
- `diff` is `null` and `diffError` says why when the target cannot be resolved (for example the bundle is no longer
  configured). For a retire proposal `unified` shows the file leaving and `retirement` has the successor.
- `validation` is the proposal validator's result; it does not run the accept preflight `akm proposal show` adds.

## Deciding proposals

Six operations decide proposals. Each calls the function the CLI command calls (`akmProposalAccept`,
`akmProposalReject`, `akmProposalAcceptMany`, `akmProposalRevert`, `akmProposalReopen`) with the arguments the CLI
passes, so a decision made here is recorded exactly like `akm proposal accept` / `reject`: the same state.db rows and
events, the same asset write and the same git commit.

Failures keep the usual `code`:

| Kind | `code` | When |
| --- | --- | --- |
| usage | `MISSING_REQUIRED_ARGUMENT`, `INVALID_FLAG_VALUE`, `INVALID_PROPOSAL`, ... | Bad input: no or empty reason, an `ids` list outside 1 to 200, a proposal that fails validation. |
| not found | `PROPOSAL_NOT_FOUND` | No proposal has that id (or an ambiguous or unknown prefix). |
| conflict | `PROPOSAL_STALE` | The asset changed (or was created) after the proposal was made, so accepting would overwrite newer content. Nothing is written. |
| conflict | `PROPOSAL_NOT_PENDING` | The proposal was already accepted, rejected or reverted. |
| conflict | `ASSET_MUTATION_LEASE_HELD` | Another akm process (an `improve` run, the CLI) or caller holds the write lease. Retry in a moment; the operation waits only a few seconds. |
| conflict | other config codes | A config refusal the user can address. |
| transient | other transient codes | Other contention; retry. |

### `proposals.accept`

Accept one pending proposal. `:id` is a proposal id or unambiguous prefix. The input is `{id}`.

```json
{
  "ok": true,
  "data": {
    "schemaVersion": 1,
    "ok": true,
    "id": "d6bb7f94-69aa-48cf-9084-5dba2fa1afb3",
    "ref": "stash//lessons/rg",
    "assetPath": "/home/me/akm/lessons/rg.md",
    "proposal": { "id": "d6bb7f94-...", "status": "accepted", "ref": "stash//lessons/rg", "...": "summary fields as in proposals.list" },
    "commit": { "committed": true, "sha": "9f1c0a4e2b7d..." }
  }
}
```

- `data` is `akmProposalAccept`'s result, with `proposal` reduced to the list summary (the prior content kept for
  `akm proposal revert` is never returned).
- `commit` is what akm reports the accept's own commit came to: `{ "committed": true, "sha" }`, or
  `{ "committed": false, "reason", "error"? }` with `reason` `not-git` (the bundle is not a Git repository), `ignored`
  (every written path is ignored by `.gitignore`), `nothing-to-commit` or `failed` (with the git `error`). The accept
  stands in every case. Each entry of a batch `proposals.acceptMany` result carries the `commit` of the one commit the
  batch made.

### `proposals.reject`

Reject one pending proposal. The input is `{id, reason}`: required, a string, trimmed, 1 to 2000 characters, else
`MISSING_REQUIRED_ARGUMENT` (or `INVALID_FLAG_VALUE` when too long). The asset and the repository are untouched.

```json
{
  "ok": true,
  "data": {
    "schemaVersion": 1,
    "ok": true,
    "id": "d6bb7f94-69aa-48cf-9084-5dba2fa1afb3",
    "ref": "stash//lessons/rg",
    "reason": "Duplicates lessons/ripgrep.",
    "proposal": { "id": "d6bb7f94-...", "status": "rejected", "review": { "outcome": "rejected", "reason": "Duplicates lessons/ripgrep." } }
  }
}
```

A rejection can be undone with `akm proposal reopen`, and an accepted change with `akm proposal revert`; both are operations below.

### `proposals.acceptMany`

Accept several pending proposals and commit them **once** (`akmProposalAcceptMany`, the call behind
`akm proposal accept <id> <id> ...`). The input is `{ids: ["<id>", ...]}`: 1 to 200 non-empty strings; repeats are
dropped. An id that fails is reported and the rest carry on; what was accepted is committed either way.

```json
{
  "ok": true,
  "data": {
    "accepted": 3,
    "failed": 1,
    "results": [
      { "schemaVersion": 1, "ok": true, "id": "...", "ref": "stash//lessons/a", "assetPath": "/home/me/akm/lessons/a.md", "proposal": { "status": "accepted" } },
      { "schemaVersion": 1, "ok": false, "id": "...", "error": "Proposal target changed after proposal ... was created; refusing to overwrite newer content.", "code": "PROPOSAL_STALE" }
    ],
    "commit": { "sha": "...", "time": "...", "subject": "akm proposal accept: 3 accepted (reflect 3)", "repo": "/home/me/akm" }
  }
}
```

- `results` follows the order of `ids`. A failed entry has `error` (akm's message) and a `code`: `PROPOSAL_STALE`,
  `PROPOSAL_NOT_PENDING`, `PROPOSAL_NOT_FOUND`, `ASSET_MUTATION_LEASE_HELD`, or `ACCEPT_FAILED` for anything else. The
  result is returned even when some ids failed; a held lease fails the whole operation.
- `commit` is the single commit for the batch (`null` when nothing was accepted or the bundle is not a git repository).

### `proposals.rejectMany`

Reject several pending proposals with **one shared reason** (`{ids: ["<id>", ...], reason}`, the same limits as
a single rejection and 1 to 200 ids). Each id is decided on its own through `akmProposalReject`, so a failure is reported
and the rest are still rejected. There is no undo for the batch; each rejected proposal can be reopened on its own.

```json
{ "ok": true, "data": { "rejected": 2, "failed": 1, "results": [
  { "ok": true, "id": "...", "ref": "stash//lessons/a", "proposal": { "status": "rejected" } },
  { "ok": false, "id": "missing-id", "error": "Proposal \"missing-id\" not found", "code": "PROPOSAL_NOT_FOUND" }
] } }
```

### `proposals.revert`

Undo an accepted change (`akmProposalRevert`, the call behind `akm proposal revert`): the target is restored from the
backup taken at accept, the proposal becomes `reverted`, and a target edited since acceptance is never overwritten. The
body is empty. A proposal that created a new asset has no backup and is refused. The summary carries `revertable`
(`true` for an accepted proposal that kept a backup) so a host can offer Undo only where it works.

### `proposals.reopen`

Return a rejected proposal to the pending queue (`akmProposalReopen`, the call behind `akm proposal reopen`). The input
is `{id}`. A proposal that is not rejected, or whose target changed since, is refused.

The proposal summary gains two fields: `revertable` (above) and `decider` (`"triage"` for the judge, `"human"` for a
person, `null` for a decision recorded before `decidedBy` existed).

## `proposals.recentChanges`

Recent commits of one bundle, from its git log. Input: `bundle` (default the write target: `defaultWriteTarget`, else the
default bundle) and `limit` (default 50).

```json
{
  "ok": true,
  "data": {
    "bundle": "stash",
    "path": "/home/me/akm",
    "git": true,
    "commits": [
      {
        "sha": "7591a50789d4cddc89ab53ef9bdb2dfc9863444",
        "shortSha": "7591a507",
        "time": "2026-10-16T10:46:41-05:00",
        "author": "akm-test",
        "subject": "akm save 2026-10-16 10:00:00",
        "paths": ["knowledge/more.md"],
        "pathCount": 1
      }
    ]
  }
}
```

- `git` is `false` and `commits` empty when the stash is not a git repository.
- `paths` lists at most 50 changed paths; `pathCount` is the real number. `time` is the commit's own committer date with
  its offset.

## `assets.search`

`akm search`, with the same results for the same inputs. Input:

| Parameter | Meaning |
| --- | --- |
| `q` | The query. Empty lists everything, as `akm search` with no query does; a trailing-slash prefix (`memories/projecta/`) enumerates a subtree. |
| `type` | Asset type filter (`knowledge`, `skill`, `memory`, ...), exact match. |
| `bundle` | Narrow to one configured bundle (`akm search --from <name>`). Unknown names are a usage error. |
| `belief` | `current` (default), `all`, or `historical`, forwarded to the existing search policy. |
| `scope_user`, `scope_agent`, `scope_run`, `scope_channel` | Existing exact scope filters; blank values are omitted. |
| `limit` | Maximum hits. Default 20. |

`data` is the search function's own response (what `akm search --format json` shapes down for the terminal), unshaped:

```json
{
  "ok": true,
  "data": {
    "schemaVersion": 1,
    "bundleDir": "/home/me/akm",
    "source": "local",
    "hits": [
      {
        "type": "knowledge",
        "name": "deploy",
        "title": "Deploy guide",
        "path": "/home/me/akm/knowledge/deploy.md",
        "ref": "knowledge/deploy",
        "origin": "stash",
        "editable": true,
        "description": "How a deploy is run",
        "tags": ["deploy"],
        "size": "small",
        "action": "akm show knowledge/deploy -> read reference material",
        "score": 0.016393,
        "whyMatched": ["lexical rank 1"],
        "estimatedTokens": 24,
        "quality": "generated"
      }
    ],
    "total": 1,
    "searchMode": "keyword",
    "tip": "...",
    "warnings": ["..."],
    "timing": { "totalMs": 4, "rankMs": 1, "embedMs": 1 }
  }
}
```

`title` is what the asset calls itself, its frontmatter `title` or else its first top-level heading, as indexed, whatever
its type; it is absent when the asset has neither. `total` says how many there are when `limit` cuts the list: every eligible asset when
`q` is empty, and the matches the search ranked (at most 100 by keyword and 100 by meaning) when it is not.
`tip` and `warnings` appear when there is something to say (an empty index, a stale one). Pass a hit's `ref` to
`assets.show`. Registry results are never included, and no search is counted as demand.

## `assets.show`

`akm show`, plus feedback. Input: `ref` (required), `[bundle//]conceptId[#fragment]` as `akm show` takes it.

```json
{
  "ok": true,
  "data": {
    "redacted": false,
    "durableRef": "stash//knowledge/guide",
    "asset": {
      "type": "knowledge",
      "name": "guide",
      "path": "/home/me/akm/knowledge/guide.md",
      "ref": "knowledge/guide",
      "origin": "stash",
      "editable": true,
      "action": "Reference material - read the content below. ...",
      "content": "---\ndescription: Deploy guide\n---\n# Deploy guide\n...",
      "links": { "outgoing": { "xref": { "total": 1, "refs": ["knowledge/notes"] } } }
    },
    "feedback": {
      "counts": { "positive": 1, "negative": 1 },
      "history": [
        { "at": "2026-10-16T15:46:41.000Z", "signal": "negative", "source": "user" },
        { "at": "2026-10-16T15:46:41.000Z", "signal": "positive", "source": "user", "reason": "clear", "tags": ["code:x"] }
      ]
    }
  }
}
```

- `asset` is the show response in full (frontmatter fields such as `description`, `tags`, `modelHint`, the
  `content`, workflow `steps`, and so on depending on the type), and `links` groups declared links by kind
  (`outgoing`, `incoming`, `unresolved`). A missing ref is `ASSET_NOT_FOUND`.
- `feedback.counts` are all-time totals by signal across every source; `history` is the latest 50 events, newest
  first, with the feedback's `reason` and `tags` when it had them. Both are empty for an asset with no feedback or when
  `state.db` is unavailable. `durableRef` is the key feedback rows use, `null` when the asset is not indexed.
- **Env and secret assets are never read.** A ref of type `env` or `secret` returns only
  `{ "redacted": true, "type": "env", "ref": "env/prod", "note": "..." }`, with no `asset`, key names or values.
  Use `akm env list` for key names.

`actions` (the verdicts above for the asset's file, `null` when it has no file in a bundle) is part of the response too.
The response also supplies `location` (`{bundle, path, parent}` relative to the
resolved bundle root, or null), `feedbackRequireReason`, the owning `bundle`, `headings` with existing AKM fragment
selectors, and a `links` map for supported relative inline Markdown links. A relative `.md` target must already be
indexed in the same bundle. `brokenLinks` lists the targets inside the bundle that have no file; an out-of-bundle path
remains text, and no arbitrary-file read is added. Explicit
cross-bundle refs remain available. Relative images, uploads, universal title/alias resolution and unsupported
Markdown extensions are not provided. A host renders basic tables and disabled task-list checkboxes; raw HTML
is always escaped.

## `documents.readSource`

Input: `ref` (required, without a fragment). Returns `{ref, type, content, revision}` for an indexed, enabled, writable
AKM `knowledge` or `memory` file. `content` is the full live UTF-8 source, including frontmatter; `revision` is its
SHA-256 over raw source bytes, independent of the indexed hash. The same authorized indexed-file resolution used by
`show` applies. Unsupported adapters, read-only targets, stale target identities and invalid UTF-8 are refused, with the
errors of [workspace actions](#workspace-actions): a read-only bundle is a conflict, not an internal error.
Source editing is also refused when URL redaction would change its contents, so saving never replaces hidden
credentials with their displayed redactions. This operation does not prepare a Git boundary, fetch or write anything.

## `assets.links`

Input: `ref` (required). What the asset links to and what links to it:
`{available, links: [{direction, kind, total, assets: [{ref, title?, type?}]}]}`. `direction` is `incoming`, `outgoing` or
`unresolved`; an unresolved link's `ref` is the text as written. These are the links that `assets.show` groups by kind, as
the last `akm index` recorded them, the links in the text (kind `links_to`) among them. No file is read. One target is listed
once per direction, under its declared kind when it has one. A kind lists its first 100 assets, and `total` counts them all.
`available` is `false` when the asset is not indexed and for `env` and `secret` assets.

## `assets.related`

Input: `ref` (required), `scope` (`all`, the default, or `bundle` for the asset's own bundle). The assets whose stored
embeddings are nearest to this asset's, best first: `{available, note, matches: [{ref, title, type, cosine}]}`, at most 20.
Only stored vectors are read: no query is embedded and nothing leaves the machine. `available` is `false`, with a `note`,
when there is no index, the asset has no stored embedding, or its embedding belongs to an older model than the index's
current one (re-index first). Matches follow search's entry filter (enabled bundles, no proposed-quality entries) and never
include the asset itself or `env`, `secret` and `session` assets. A redacted asset has no related content.

## `assets.history`

Input: `ref` (required), `limit` (default 30, maximum 200), optional `revision` chosen from the returned commit IDs.
Returns `{available, commits, diff?}` using the same Git summary shape as `proposals.recentChanges`, scoped to this file.
`diff` contains `before`, `after`, `unified`, `truncated`; sides/patches are capped at the existing 512 × 1024 character diff limit.
History is unavailable for non-Git bundles and protected env/secret assets. Unknown Git expressions or commit IDs
outside the returned file history are refused. No fetch, restore, rename tracking or additional version store exists.

## `assets.improvement`

What improve proposed for one asset and how the asset has been used since. `ref` (`<bundle>//<type>/<name>`) is required.

- `proposals`: each proposal for the ref, newest first: `id`, `source`, `ownChange`, `status`, `outcome` (`judge`, `you`, `unknown`,
  `rejected`, `reverted` or `pending`), `createdAt`, `decidedAt`.
- `usageByWeek`: the last 90 days by ISO week (Monday, UTC): `hits` (searches and shows that returned the asset),
  `positive` and `negative` feedback.
- `feedback`: the ten most recent signals with their reasons.

## `activity.improveImpact`

What improve proposed and changed, week by week. Optional `since` (default `90d`, same syntax as metrics). Each store read (`proposals`,
`reopened`, `library`, `usage`, `cost`) stands on its own: one that fails reads as empty and is named under `errors`, and the
rest is still returned. When the state database is unavailable the response is `{ "available": false }`.

Only suggested changes are counted. What a person did themselves and applied at once (an archive by hand, the typed fix of
`akm feedback`) is in none of the figures, and neither is its undo.

A proposal that was later reverted is dated by its accept (`acceptedAt`) in `outcomes`, `reviewFlow`, `changedAssets` and
`summary.kept`, and keeps the decider of its accept in `judgeAndYou`. The revert itself is the `reverted` entry of `harm`.

- `summary`: `kept`, `reverted` (the count of `harm` entries of that kind), `flags` (negative feedback within 14 days after a change), `tokens`, `tokenCoverage`
  (the share of model calls that reported tokens) and `checked` (decisions in the window).
- `outcomes`: per process (`source`), per week, the decisions by class: `judge`, `you`, `unknown`, `rejected`, `reverted`.
- `reviewFlow`: per week, proposals `created`, `decided`, and `waiting` at the end of the week.
- `library`: per week, the library size at the last index (`entries`, `null` before the index recorded it).
- `harm`: the log, newest first: `reverted`, `reopened`, `risky-retirement`, `flag-after-change`, each with the `title` its asset has in the index, or `null`.
- `cost`: per week, model `calls`, `tokens`, `usageCalls` and calls by process.
- `changedAssets`: for each accepted change, how often the asset was found and rated in the 28 days before and after
  (`complete` is `false` until 28 days have passed since the change; `beforeComplete` is `false` when the 28 days before it
  start earlier than the usage rows read, so the before counts are not recorded).
- `usageSince` and `usageComplete`: where the usage figures (`changedAssets` counts and the `flag-after-change` entries of
  `harm`) start. Usage older than akm keeps (`akm doctor metrics` notes the retention) is purged, so a window longer than
  that is `usageComplete: false` and its usage figures cover only from `usageSince`.
- `judgeAndYou`: accepted, rejected and reverted counts by who decided.

## `activity.pulse`

The last seven days against the eight weeks before them, the four-week improve line, and what needs attention.

- `tiles.foundNothing`: `x` of `n` user searches found nothing; `usual` is the central 95% range of that share at this
  sample size (`state`: `within`, `above`, `below`, or `low-data` when the baseline has fewer than 30 searches or this week
  fewer than 10).
- `tiles.negativeFeedback`: `count`, `assets`, `latest`, and a `usual` weekly range (`state: "low-data"` with fewer than
  four weeks of data).
- `tiles.runs`: improve and task runs that finished ok, and the latest failed tasks.
- `improveLine`: proposals made in the last four weeks and what became of them, counted as in `activity.improveImpact`.
- `attention`: `pending` (stash-scoped, not windowed), `misses`, `failedRuns`, `harm`, and `setup` when no model
  connection is configured.

## `activity.retrievalTrend`

The per-day user search series (`since`, `90d` by default): days inside the data's
coverage are filled with zeros, and the first and last day are marked `partial`. Each day has `searches`, `zeroResults`,
and `medianMs`. The median uses only recorded nonnegative durations; no samples means `null`, not
zero. Missing result counts do not mean zero results. The queries behind `zeroResults` are listed by
[`assets.searchMisses`](#assetssearchmisses).

`weekly` is the same data by ISO week as a p-chart: per week `week`, `x` (found nothing), `n` (searches), `rate`, and the
control limits `lower` and `upper` (centre ± 3 standard errors at that week's own n); `signal` is `true` for a week
outside its limits. A week with no searches has `null` for all three. `partial` is `true` for a week akm has only some of
the days of (the window opens or ends inside it, or the data starts inside it): it has its `rate`, no limits and no
`signal`. `centre` is the pooled share of the whole weeks, and `enoughHistory` says whether there are four whole weeks
with searches: without it `centre` and every limit are `null`. When the state database cannot be read the response is
`{ "available": false, "reason" }`.

`rolling` reports daily labels and trailing rates in percent for the last `days` UTC dates.
A rate is `null` when a date in its trailing `windowDays` has no recorded row or fewer than `minimumSearches`
were recorded in the window.


## `assets.searchMisses`

User searches that found nothing, grouped by normalised query, the most frequent first and then the latest: `query`, `count`, `days` (distinct UTC days),
`lastAt` and `repeated` (`true` when it came up on two or more days). `since` is `30d` by default. The response also carries
`searches` (all user searches in the window) and `foundNothing`. When the state database cannot be read it is
`{ "available": false, "reason" }`.

## `setup.detect`

What first-run setup could use on this computer, read from the file system and `PATH` only: nothing is contacted and
nothing is written. It returns `stashDir`, the library directory the config already names, else `~/akm` or another
existing candidate, else the default (`AKM_BUNDLE_DIR`, else `~/akm`, or `Documents\akm` on Windows); `harnesses`, the agent
programs found on `PATH` that akm can run work on, each `{platform, path, modelWorkReadOnly, modelWorkNote}` (`modelWorkReadOnly`: whether akm's model calls on that
program can be limited to reading and searching; `modelWorkNote`: akm's words for it, for display); `enabled`, the platforms the config already
enables; `modelCalls`, where akm's own model calls
(improve, judging, extraction) run: `description` in the words of `akm setup`'s summary, and `platform` when they run on
a harness (else `null`); `connection`, the name of the connection that takes them when no agent does (`null` when there is
none); and `learning`, background learning: `on` is the host-wide switch alone (`improve.enabled` is not `false`, or the
all-seven-processes-off that earlier Desktop versions wrote), whether or not anything is set up to run; `harness`, the
platform improve runs on (`null` for a connection, or nowhere); and `scheduled`, whether the `improve` task is enabled.

```json
{
  "ok": true,
  "data": {
    "stashDir": "/home/ada/akm",
    "harnesses": [{ "platform": "claude", "path": "/home/ada/.local/bin/claude" }],
    "modelCalls": { "platform": null, "description": "off: no connection or harness is configured" },
    "connection": null,
    "learning": { "on": false, "harness": null, "scheduled": false }
  }
}
```

## `plugins.state`, `plugins.installPlan` and `plugins.followedChannel`

How a host that runs the agent programs itself (Desktop) learns what a harness has of the akm plugin and what installing
it takes. akm decides what to ask and how to read the answer, from the same table that drives `akm upgrade`; the host
runs the program, so it keeps its own PATH, environment, process group and time limits. The first two only read, and both reject
when the harness fails, answers something unrecognised, or is an OpenCode of an unsupported major.

`plugins.followedChannel(version)` is the release channel (`latest` or `next`) akm follows: the one the last
`akm upgrade --channel` recorded as `upgrade.channel` in the config file, else the one the akm at that version came
from. `plugins.followChannel(channel)` records one, as `akm upgrade --channel` does, and throws when the config cannot
be loaded. `plugins.savedChannel()` is the recorded one, or `undefined` when none is. `plugins.label(harness)` is
the name a person knows a plugin's harness by (`Claude Code`, `OpenCode 2`),
from the `harness` id of an `akm upgrade` result.

Input, for the other two:

```json
{ "harness": "claude", "version": "2.1.0", "env": {}, "run": "async (args) => stdout" }
```

`harness` is `claude`, `codex` or `opencode`. `version` is what the harness reports: for `opencode` its major picks
`akm-opencode` (1) or `akm-opencode-v2` (2). `env` is the harness's own environment; only OpenCode's config lookup reads it
(`OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG`, `XDG_CONFIG_HOME`, `HOME`). `run(args)` runs that harness's program with the
arguments and returns its standard output. `plugins.installPlan` also takes `channel` (`latest` or `next`).

`plugins.state` returns `{ state, version?, spec?, file? }`. `state` is `missing`, `disabled` (Claude Code, for the
user-scope or unscoped installation), `installed` (Claude Code and Codex, with `version`) or `configured` (OpenCode,
with the package `spec` its global config names and the `file` that names it). It rejects for an OpenCode config that
cannot be read or has a plugin key that is not a list.

`plugins.installPlan` returns `{ steps, keepsMarketplace }`. `steps` are argument lists for the harness's own program,
to run in order. `keepsMarketplace` is true when the akm-plugins marketplace is already registered: the plan then does
not add it, and it keeps the channel it follows.

## Workspace actions

The other writing operations. Each takes the input shown, applies the operation named, and keeps the guards of the
CLI command it mirrors. A host should ask for confirmation before `bundles.remove` and `documents.retire`, and never
retry a failed write automatically.

| Operation | Input and existing behaviour |
| --- | --- |
| `feedback.record` | `{ref, signal: "positive"\|"negative", reason?, tags?: string[], fix?: [{replace, with}]}` → `akm feedback`. The ref is resolved as the CLI resolves it; tags follow existing `key:value` validation. Negative feedback requires a reason when `feedback.requireReason` is enabled. Submissions are recorded with source `user` unless `AKM_EVENT_SOURCE` is already set (for example under an improve or task run), which wins as it does for the CLI; they retain existing ranking/utility/event effects. Feedback does not save config, so it works under a config that still holds a literal API key. |
| `setup.apply` | `{dir?, harness?: string[], connection?: {endpoint, model, apiKeyEnv?}, learning?: {on, harness?}}`. With `harness`: `akm setup --yes --no-probe [--dir=<dir>] --harness=<list>`, which enables the named agent programs (the first becomes the default harness) and creates the library when there is none. Without it: `akm bundle create --dir=<dir>` (`dir` defaults to the configured library, else the default location). `akm setup --yes` alone would enable every agent program it finds, which a host asks for per program. `dir` must be absolute, or start with `~/`. `connection` writes the default connection (checked as `akm setup --endpoint --api-key-env` checks it: a base URL and the NAME of a variable, never a key). `learning: {on: false}` writes `improve.enabled: false` and nothing else (no placement, no task change). `{on: true}` removes it (and an earlier Desktop's all-seven-off), sets `improve.harness` to the enabled `harness`'s entry, or else `improve.connection` to the default connection unless it already names one (a name no connection has gives way to a `connection` given in the same call), and ensures the `improve` task exists and is enabled, adding it from akm's `core/improve` template when the library has none. A `learning` that cannot be honoured (a harness that is not enabled, or no connection for akm itself) is written off, with a warning. Setup skips endpoint probes and preparation of local embedding assets, and indexes the library, which also creates `state.db`; a failed index is a warning, not a failed setup. Returns `setup.detect` as it reads afterwards. Other fields are ignored with one warning. |
| `tasks.list` | `{}` → `{tasks: [{id, schedule, enabled, description?}]}`: the tasks directly under the default bundle's `tasks/` folder that have a schedule (a task in a subfolder is not listed; `tasks.enable` and `tasks.disable` take it by its id, `coding/nightly`), and whether this host has each enabled (`scheduler.enabled`). Reads only. |
| `tasks.enable` | `{task}` → `akm task enable --bundle=<default bundle> -- <task>`: schedules the task in this host's scheduler and syncs the OS scheduler (cron, launchd or Task Scheduler). Returns `{ref, enabled, changed, sync}`. An unknown task is `not-found`. |
| `tasks.disable` | `{task}` → `akm task disable --bundle=<default bundle> -- <task>`: the reverse. |
| `backups.prune` | `{olderThan?, dryRun?: true, confirm?: true}` → `akm doctor backups prune [--dry-run \| --yes] [--older-than=<duration>]`. Removes entries under the data directory's `backups/` older than `olderThan` (default `30d`) and keeps the newest entry of each folder. A dry run reports `{dryRun, olderThan, cutoff, count, bytes, folders: [{folder, count, bytes, kept}]}` and removes nothing; a real run returns the same and needs `confirm: true`. |
| `bundles.add` | `{source, name?, writable?}` → `akm bundle add`, including source validation. Existing provider restrictions apply; no insecure-transport bypass is exposed. |
| `bundles.index` | `{}` → `akm index`, the incremental build. A file renamed or moved on disk (`mv`, `git mv`, a file manager, Desktop) is paired with the asset it was and keeps its history, which the write-path refresh of `documents.createFile` and Desktop's saves does not do. The result is `akm index`'s, with `moves` (`{moved: [{from, to}], unpaired}`) when a file was paired or could not be. |
| `bundles.folder` | `{bundle}` → the folder a bundle's files are in, or `null` when it is off or not found. Reads no index and starts no git, so it is the one to call before opening a file. |
| `bundles.status` | `{bundle?, fetch?}` returns the path, changes, branch and last fetched ahead/behind counts. `uncommittedFiles` lists what `bundles.commit` would commit now as `{path, change}`, where `change` is `added`, `modified` or `deleted`, sorted by path. Env and secret files come first and have `protected: true`. A moved file is the deleted old path and the added new one. The list stops at 500 files; `uncommitted` counts them all, and is `null` when git could not list them. `publishes` is whether `bundles.commit` also pushes: the bundle is writable and has an origin. |
| `bundles.pull` | `{bundle?, merge?}` refreshes and reindexes without publishing. A divergent branch requires explicit merge on a writable checkout. |
| `bundles.push` | `{bundle?}` publishes committed history alone. Check `publication` for rejection or failure. Status, pull and push default to the configured default bundle. |
| `bundles.sync` | Alias of `bundles.commit({bundle, message?, push?})` for one named bundle. Set `push: false` for a local commit only. |
| `bundles.checkouts` | Lists managed Git checkouts under the data directory, including unregistered ones. Each entry includes its name, path, registration state, Git status and removal blocker. |
| `bundles.removeCheckout` | `{bundle, confirm: true}` deletes a retained checkout after unregistering it. Refuses active checkouts, links, pending changes, ignored files and commits missing from cached origin refs. See [managed hosts](../guides/hosted-bundles.md). |
| `bundles.update` | `{bundle}` → `akm bundle update -- <bundle>`. Fetches/reindexes only on explicit submission. |
| `bundles.rename` | `{bundle, name, dryRun?: true}` → `akm bundle rename [--dry-run] -- <bundle> <name>`. The result is the CLI's rename plan (`applied` is `false` for a dry run). |
| `bundles.remove` | `{bundle, confirm: true}` → `akm bundle remove --yes -- <bundle>`. Managed installs may be deleted; local filesystem source files remain on disk. |
| `bundles.setSettings` | `{bundle?, enabled?, writable?}` → existing schema-walking config setters inside `mutateConfig`. Only changed controls are submitted. Existing validation rejects disabled targets and writable npm/website sources. The default bundle and write target are edited through `config.change`. |
| `config.change` | `{set?: {key: string}, unset?: string[]}` → `akm config set` / `unset` on each key, in one validated, atomic write. Values are strings, as on the command line, and are coerced and checked against the schema; literal API keys and `configVersion` are refused. An unset is refused with `TARGET_NOT_UPDATABLE` when the key is inherited from an `extends` base or sits inside a connection or harness entry akm ignores, and an unset with no config file writes nothing (`saved: false`), all as `akm config unset` does. |
| `config.changeProjects` | `{set?: {name: project}, unset?: string[]}` → adds, replaces and removes `projects` entries in one validated, atomic write; a rename sets the new name and unsets the old. Each `set` value is a whole project (`paths`, `from`, `filters`, `prefer`, `write`), written exactly as sent (the reader takes a project whole by name, so an inherited project's unchanged fields are written too, and a malformed local entry is replaced), and checked by akm's config schema. `none`, `__proto__`, `constructor`, `prototype` and empty names are refused. An `unset` (so a rename) of a project `config.json` does not hold, inherited or ignored by akm, is refused with `TARGET_NOT_UPDATABLE`. A set is a no-op (`saved: false`, nothing written or backed up) only when `config.json` already holds exactly that entry; one with parts akm ignores is rewritten. Names are not dotted keys, so they may contain a dot, which `config.change` cannot address. Unrelated config and credential references are kept, as for `config.change`. |
| `documents.createFile` | `{bundle, folder?, type?, name, title?, content?}` → a new file in `folder` of the bundle (the root when absent; or, with `type` instead of `folder`, the folder akm keeps that type in, `knowledge/` for `knowledge`), for any type, returning `{bundle, file, type, ref, path, stashDir, indexed}` (`type` and `ref` are `null` for a folder with no type). akm types the folder with the indexer's directory rules (`assets.bundleFiles`' `newFile` says the type) and, when `content` is absent, starts the file with the text its type starts with: the workflow template (`akm workflow create`'s), a task as `task add` renders it, the keys the type's validators require (a lesson's `description` and `when_to_use`, a command's `name`) or, for a skill, `name` and `description`, nothing for a script. The first heading is `title`, or `name` as it was given. A folder with no type gets an empty file of the name given. A name with no extension takes the type's (`.md`, `.yml`, `.sh`); what follows a dot is an extension when it is letters and digits that start with a letter, so `Plan v2.0` has none. A skill is a folder with a `SKILL.md`: a name given in `skills/` makes that folder. The write passes the same checks for every type: a writable akm bundle, the name and folder inside the bundle, malformed frontmatter refused, an existing file never overwritten (`RESOURCE_ALREADY_EXISTS`), env, secret and managed (`.git/`, `.akm/`) places refused, the asset-mutation lease (`ASSET_MUTATION_LEASE_HELD`), the Git boundary commit and the index refresh. |
| `documents.createKnowledge` | `{bundle, name, path?, content}` → `documents.createFile` for the `knowledge/<path>` folder with Markdown content, recording the import as `akm import -` does. Uses the existing writable AKM target, name/path validation, frontmatter preservation, index/Git effects, and no `--force`. Existing files are never overwritten. Fails fast with `ASSET_MUTATION_LEASE_HELD` while another writer holds the asset-mutation lease. |
| `documents.check` | `{bundle, path, content}` → `{bundle, path, type, findings, warnings, readable, unreadable?}` for text about to be saved at `path` of an akm bundle, without writing it. `findings` and `warnings` are the entries `akm lint` reports for that file (`issue`, `detail`, `line` where the check knows one, `ref`); the file-based lint calls the same function, so the same text in a file lints the same. `readable` says whether akm could still read the asset: `false` with `unreadable: {reason, line?}` for frontmatter that does not parse, a workflow that does not compile or a task that does not validate. `type` is the type the indexer gives the file (`null`: not an asset; nothing is checked). A bundle of another adapter, a path outside the bundle, and protected or managed places are refused. |
| `documents.frontmatter` | `{bundle, path, content}` → `{bundle, path, type, present, markdown, bodyStart, entries, error?, keys}`: `markdown` says the path is a Markdown file (akm reads frontmatter from it), `bodyStart` the offset in `content` where the body starts (after the closing fence; 0 without frontmatter), the reading is the same in a bundle of any adapter (`type` and `keys` are an akm bundle's); `entries` are the file's frontmatter keys and values in file order as akm's strict YAML reads them (`known` marks a key akm knows for the type); `error` is `{reason, line?}` when the block does not parse (`entries` is then empty); `keys` are the keys akm knows for the type (`key`, `required`, `kind` `text`\|`list`\|`flag`\|`map`, `values` when akm checks a fixed set, `hint`, `stamped` when akm sets it on write). Required means absence is a finding of the check that owns the key: a lesson's `description` and `when_to_use`, a fact's `category`, a command's and an agent's `name` and `type`, a workflow's `steps`, and `updated` for Markdown. |
| `documents.applyFrontmatter` | `{content, changes: [{key, value}\|{key, remove: true}]}` → `{content, bodyStart}`: the text with each key set or removed in its frontmatter and nothing else changed. A changed key keeps its place, a new key goes before the closing `---`, untouched keys keep their order, quoting, comments and line endings, and the body is not touched. A text with no frontmatter gains a block for the keys set. A change that cannot be made that way (a block that does not parse, a key that is not a plain field name) is refused, never approximated: the host offers the text instead. |
| `assets.movedLinks` | `{bundle?}` → `{bundles: [{bundle, writable, writeBlocker, links: [{ref, file, from, to}]}], total}`: per akm bundle (a read-only one included), the links that name the old ref of an asset that `akm index` recorded as moved: the asset holding the link (`ref`, `file`), the link as written (`from`) and the ref the asset has now (`to`). It is `akm lint`'s `missing-ref` findings that carry a new ref, and the relative links in the text (`[restore](restore.md)`) whose file was moved, or whose document was, which lint does not check. Writes nothing. |
| `assets.copyEntry` | `{bundle, from, toBundle?, folder?, name}` → `{bundle, from, toBundle, to, indexed}`: copies a file or folder to a folder of a bundle (the same or another; the root when `folder` is absent) as a new file wherever the person puts it. Copying a skill's `SKILL.md` copies the skill's folder, with its support files and modes, and `name` names the folder. It adds to a bare copy what `akm clone` adds: the work is staged beside the destination and renamed into place, file links are copied by content, the asset-mutation lease and the Git boundary commit apply, the copy is indexed, and a Markdown asset (or a skill's `SKILL.md`) records the ref it came from in `sources`. Nothing is overwritten (`RESOURCE_ALREADY_EXISTS`); env and secret files and managed folders are refused, and so is a destination in a protected place or a bundle that is read-only. `akm clone` (`documents.copy`) is the CLI's: it places by type in the target's type folder and takes a ref, including a remote one. |
| `assets.updateMovedLinks` | `{bundle}` → `{bundle, rewritten, files}`: rewrites exactly those links in one writable akm bundle (`akm lint --fix`'s rewrite, and no other fix), under the asset-mutation lease, and refreshes the index for the files it changed. A read-only bundle, or one that is not an akm bundle, is refused. A second call changes nothing. |
| `bundles.commit` | `{bundle, message?, push?}` → `{bundle, committed, pushed, skipped, output, reason?, commit?}`: `akm sync` for one bundle (the CLI's own function): commits every unignored change inside it, and pushes when it is writable with a remote configured unless `push` is `false`. `commit` is the new commit; when nothing was committed `output` (and `reason`) say why. A bundle that is not a Git working tree is refused. |
| `sensitive.describe` | `{ref}` or `{bundle, file}` → the env or secret file's `ref`, `type`, `name`, `bundle`, `path`, `revision`, `location` and `actions: {edit, delete}`, each `{ "allowed": true }` or `{ "allowed": false, "reason" }` with the sentence akm's write path refuses with (a read-only bundle, a bundle that takes no env or secret writes). Use `readValue` for the file content. |
| `sensitive.resolveEnvironment` | `{env?, literal?}` → a sensitive map for a child process. Authored env refs expand in order, then the host’s literal map overrides matching keys in memory. See [Git bundles for managed hosts](../guides/hosted-bundles.md). |
| `documents.save` | `{ref, revision, content}` → the existing shared Markdown writer with `force` and the expected raw-content hash. Only indexed writable AKM knowledge/memory documents accepted by `documents.readSource` can be edited. The writer takes the asset-mutation lease and compares the live source with `revision` inside it, immediately before writing. While another writer holds the lease the save fails fast with `ASSET_MUTATION_LEASE_HELD` instead of waiting. A stale revision raises `ASSET_CONTENT_CHANGED` without writing; a source deleted after it was loaded is refused (`ASSET_NOT_FOUND`) rather than recreated. An identical save returns `unchanged: true` without rewriting, reindexing or recording an event. Changed saves retain normal writer validation, indexing and Git effects. |
| `documents.retire` | `{ref, revision}` → retires an indexed writable AKM asset the way `akm feedback`'s typed fix applies a change: it mints a retire proposal (source `propose`, no judged pair) and accepts it at once, so the asset follows the ordinary proposal-retire lifecycle. Skill packages, env/secret files and sessions are excluded; memory retirement carries its derived twin. The current raw SHA-256 `revision` is required, and the accept is refused if the bytes changed since. |

The `documents.retire` receipt is `{proposalId, ref, bundle, archiveDirs, warnings}`; `archiveDirs` lists the handles of the retirements (opaque names of the archives; for a directory bundle, their paths relative to the bundle root). Undo is `proposals.revert` with that
id: the archive moves back without overwriting an occupied path and its tombstone is removed. Like any accepted
retirement, the archived bytes are purged after the grace period at the next `akm improve` (git-backed bundles only), and
the row is listed in Review and Activity. If the accept is refused, the proposal is rejected and the operation fails.
Task retirement uses proposal acceptance's scheduler cleanup: it removes the host-local activation and reconciles the
bundle before archiving. If the task's native bindings are still installed afterwards, retirement fails; a failure on
another task in the bundle is a warning. A retirement that fails, at cleanup or any later step, leaves the source
present and the task enabled as it was. A disabled ref still inspects native bindings: config exclusion does not prove
native removal. If the native scheduler cannot be read, the source can archive, with an explicit incomplete-cleanup
warning in both the proposal acceptance result and workspace receipt. Reverting retirement restores the source without
enabling its schedules. Source bytes are rechecked after scheduler work, before the archive moves, so edits made during
that work are preserved and retirement is refused.

Configuration-affecting actions do not round-trip the redacted configuration. Existing mutation helpers retain
unknown/unrelated fields, local overrides and supported `$VAR`/`${ref}` credential references. If the existing
config sanitizer would remove unrelated legacy literal credentials, a bundle add or remove, or a settings change that
would write config, is refused with `INVALID_FLAG_VALUE` and the user is asked to correct those settings through
the CLI first. A settings request that changes nothing writes nothing and is not refused. It never writes
`"[redacted]"` back as a credential. Bundle update writes only the lockfile, and feedback, knowledge creation and
document editing do not save config, so none of them use that config-sanitizer check. Unsetting an inherited
`defaultBundle` or `defaultWriteTarget` through `config.change` is refused with `TARGET_NOT_UPDATABLE`, as
`akm config unset` refuses it.

The shared Markdown writer participates in the existing mutation lease, including CLI import/remember callers;
omitting the optional expected hash retains their normal write/force behavior. This serializes cooperating AKM
writers; an external editor does not acquire AKM's lease. There is no lock held while a user edits a draft.
Untouched source preserves exact bytes, including leading newlines and mixed line endings. Actual edits preserve
uniform CRLF line endings.

The operations that run an `akm` child process report its failure with the `code` in the child's JSON error; the kind
follows its exit code: `2` usage, `1` not found, `78` config conflict, `75` other transient contention, and `70`, a
killed or unstartable child, or any other error akm does not classify is an internal error. A child that exits zero
without a valid expected JSON result rejects with `INVALID_COMMAND_RESPONSE`. Its side effects may already have
happened; reload before retrying, and never retry automatically.
Historical restore and media ingestion remain separate work.
