# akm CLI — Full Reference

You have access to a searchable library of scripts, skills, commands, agents, knowledge documents, tasks, env files, secrets, lessons, and memories via `akm`. Search your sources first before writing something from scratch.

## Search

```sh
akm search "<query>"                          # Search local sources (or the project's `from`)
akm curate "<task>"                          # Curate the best matches for a task
akm curate "<task>" --max-tokens <tokens>      # Return the hits' content as one token-budgeted bundle
akm search "<query>" --type skill             # Filter by asset type
akm search "<query>" --from all                # Also search registries
akm search "<query>" --from registry           # Search registries only
akm search "<query>" --limit 10               # Limit results
akm search "<query>" --detail full            # Include scores, paths, timing
akm search "memories/projectA/"               # Enumerate a subtree (conceptId prefix; trailing slash required)
akm search "knowledge/"                       # List every knowledge item
akm rules                                     # The rules that apply here, in full (the project's rules list, or the config's outside a project; else project's first, then shared)
akm doctor metrics assets --detail normal      # Assets shown most in the project
akm search "team-catalog//"                   # List every item in one bundle
```

| Flag | Values | Default |
| --- | --- | --- |
| `--type` | free-form. Built-ins: `skill`, `command`, `agent`, `knowledge`, `workflow`, `script`, `memory`, `lesson`, `task`, `session`, `fact`, `env`, `secret`, `instruction`, `rule` — plus any adapter-defined type (`website`, `wiki-source`, a wiki `pageKind`). Exact match; an unknown type returns no hits. | `any` |
| `--from` | `local`, `registry`, `all`, or a configured bundle name | `local` (or the project's `from`) |
| `--limit` | number | `20` |
| `--format` | `json`, `jsonl`, `text`, `yaml`, `md` | `json` |
| `--detail` | `brief`, `normal`, `full`, `agent` (`agent`: search, curate and show only) | `brief` |

Ref-prefix queries (a conceptId prefix ending in `/`, optionally bundle-qualified)
return a deterministic listing, not a relevance ranking. Drop the trailing slash
and the same text becomes an ordinary keyword search — resolving a single asset
by its `<subdir>/<name>` id is `akm show`'s job. Because prefixes match
conceptIds, you can paste a ref prefix straight from search output back into a
query.

`search` and `curate` results include an additive `tip` field (a plain-text
suggestion, e.g. "Run `akm index` to build one" or "No matching assets were
found") whenever the result set is empty; it is omitted when there are hits.

## Curate

Combine search + follow-up hints into a dense summary for a task or prompt.

```sh
akm curate "plan a release"                   # Pick top matches across asset types
akm curate "deploy a Bun app" --limit 3       # Keep the summary shorter
akm curate "review architecture" --type skill # Restrict to one asset type
akm curate "plan a release" --max-tokens 4000 # Pack the hits' content into one blob of at most 4000 tokens
```

## Show

Display an asset by ref from the local index and materialized bundle files only.
On a markdown document `#fragment` selects one section by heading slug. For a
large document, `akm show <ref> --outline` returns its outline (`toc`, no
body); then `akm show <ref>#<slug>` reads only the sections you need.

```sh
akm show scripts/deploy.sh                    # Show script (returns run command)
akm show skills/code-review                   # Show skill (returns full content)
akm show commands/release                     # Show command (returns template)
akm show agents/architect                     # Show agent (returns system prompt)
akm show knowledge/guide                      # Whole document, plus its `toc`
akm show knowledge/guide --outline             # Outline only: `toc` (level, text, slug, startLine), no body
akm show knowledge/guide#auth                 # Just the "Auth" section
akm show knowledge/my-doc                     # Show materialized local content
```

| Type | Key fields returned |
| --- | --- |
| script | `run`, `setup`, `cwd` |
| skill | `content` (full SKILL.md) |
| command | `template`, `description`, `parameters` |
| agent | `prompt`, `description`, `modelHint` |
| knowledge | `content` (whole document, or one section via `#fragment`); `toc` (each heading's `slug`) on a whole document |
| workflow (Deprecated) | `workflowTitle`, `workflowParameters`, `steps` |
| memory | `content` (recalled context) |
| env | `keys` (key names only — values and comment text never returned) |
| secret | `name` only (the whole file is the value — never returned) |
| lesson | `content` plus `action` (rendered from the `when_to_use` frontmatter) — read both before applying the lesson |

## Capture Knowledge While You Work

```sh
akm remember "Deployment needs VPN access"     # Record a memory in your bundle
akm remember --name release-retro < notes.md   # Save multiline memory from stdin
akm remember "note" --bundle my-other-bundle    # Route write to a named writable bundle source
akm remember "note" --xref knowledge/auth-flow # Cite provenance in frontmatter xrefs (repeatable; ref must resolve)
akm remember "fix" --supersedes memories/old-note # Write a correction AND demote the old asset (beliefState: superseded)
akm import ./docs/auth-flow.md                 # Import a file as knowledge
akm import ./doc.md --xref knowledge/auth-flow # Merge provenance xrefs into the imported doc's frontmatter
akm import ./new.md --supersedes knowledge/old # Import a correction AND demote the doc it replaces
akm import - --name scratch-notes < notes.md   # Import stdin as a knowledge doc
akm import https://example.com/docs/auth       # Fetch one URL and import it as knowledge
akm import ./doc.md --bundle my-other-bundle    # Route import to a named writable bundle source
akm import ./nightly.yml --type task           # Add a task (scheduled or on-demand) to the bundle
akm run <bundle>//tasks/nightly                # Run a task immediately
akm feedback skills/code-review --positive     # Record that an asset helped (ranks it higher; no rewrite)
akm feedback agents/reviewer --negative --reason "says to run jest; the suite runs on vitest" # Content wrong or stale: lowers its ranking; improve may repair its frontmatter
akm feedback knowledge/opencode-server --negative --reason "the default port is 4096, not 8000" --replace "port 8000" --with "port 4096" --source "https://opencode.ai/docs/server/" # Apply an exact fix
akm feedback memories/deployment-notes --positive # Works for memories too
akm feedback env/prod --positive               # Records env feedback without surfacing values
```

Use `akm feedback --positive` when an asset's content materially helps, so
future search ranking can learn from actual usage. Record negative feedback only
when the asset's content is wrong or stale, and say what is wrong and what it
should say.
`akm feedback <ref> --negative --reason "<what is wrong and what should change>"`
flags the asset: it ranks lower right away, and the next improve run may repair
its description, title or `when_to_use` from your reason. A note that simply did
not fit your task is not negative feedback: record nothing for it. Improve does
not rewrite an asset's text: once you have verified the correct fact, attach the
exact fix with `--replace "<exact current text>" --with "<corrected text>"
--source "<URL, command or file>"`, which akm checks and applies at once.
A note that is outdated can be marked with `--outdated`, or
`--superseded-by <ref>` when another note replaces it.
`--positive` records that an asset helped (it raises its ranking) and does not
trigger a rewrite. An akm command that fails says nothing about the asset;
don't record it as feedback.

## LLM Wiki bundles

An LLM Wiki (Karpathy-style knowledge base) is a **bundle format**, not an akm
asset type — there is no `akm wiki` command family. akm's LLM Wiki adapter
recognizes one deterministically at install time: a bundle whose root
holds a `schema.md` plus a `pages/` directory is read with the `llm-wiki`
adapter. Its pages are then indexed like any other content and resolve to
`bundle//conceptId` refs (e.g. `team-catalog//pages/attention`).

Install one as a source, then search and read its pages with the ordinary
commands — no wiki-specific verbs:

```sh
akm bundle add owner/llm-wiki-repo                    # Install an LLM Wiki bundle as a source (npm, GitHub, git, or local dir)
akm search "attention"                         # Wiki pages surface in ordinary search results
akm show team-catalog//pages/attention          # Read a page by its bundle//conceptId ref (copy the ref from search)
akm bundle list                                       # Confirm the bundle is installed
```

Files under the bundle's `raw/` directory and the wiki infrastructure files
`schema.md`, `index.md`, and `log.md` are not indexed and do not appear in
search results. No `--llm` anywhere — akm never reasons about page content.

## Env files

Configuration an app or service loads together, in one `.env` file at
`<bundle>/env/<name>.env`, sourced/injected wholesale. Key names are
discoverable; values and comment text stay on disk and never reach stdout or
the index (comments can contain commented-out credentials). akm does not edit
entries — you edit the file with your own editor and akm loads it.

```sh
akm env create env/prod                           # Create an empty env file
akm env create env/prod --from-file ./.env        # Ingest an existing .env
akm env list                                  # List all env files across bundles with key names
akm show env/prod                             # Inspect key names (never values or comments)
akm exec --env env/prod -- ./deploy.sh        # Run a command with the whole .env injected (Experimental: needs experimental.exec true)
akm exec --env env/prod -- $SHELL             # Open an interactive shell with values injected
akm run <ref> --env env/prod                  # Run an akm asset with it injected (repeatable)
akm env export env/prod --out ./env.sh        # Write a sourceable script to a file (mode 0600)
akm env path env/prod --quiet                 # Print the raw file path (for Docker `_FILE` / `--env-file`)
akm env remove env/prod                       # Delete the env file
```

## Secrets

A single sensitive value used on its own for authentication (a token, key, or
cert) — one file = one value at `<bundle>/secrets/<name>`. The ENTIRE file is
the value; only the name is ever surfaced.

```sh
printf '%s' "$TOKEN" | akm secret set secrets/deploy-token  # Store a single value
akm secret list                                             # List secrets (names only)
akm exec --secret secrets/deploy-token:GITHUB_TOKEN -- gh release create v1.0.0  # Inject into one env var
akm run <ref> --secret secrets/deploy-token:GITHUB_TOKEN   # The same for an akm asset; scrubbed from captured output
```

## Workflows (Deprecated)

Workflows are Deprecated and removed in 0.11; tasks take over ordered steps.
Do not create workflows: write a task (`akm import <file> --type task`, run it
with `akm run <bundle>//tasks/<id>`; see Tasks). Existing workflow assets and
runs still work in 0.10 and print a stderr notice. To operate an existing run:

```sh
akm workflow list                            # List workflow runs on this host
akm workflow status <run-id>                 # Show the exact run by id
akm workflow resume <run-id>                 # Re-activate a blocked or failed run, then `run <run-id>`
akm run <run-id> --max-retries 2 --timeout 10m  # Continue a run with invocation-wide controls
akm workflow abandon <run-id>                # Give up on a run
```

## Clone

Copy an asset to the working bundle or a custom destination for editing.

```sh
akm import <ref> --asset-ref                               # Clone to working bundle
akm import <ref> --asset-ref --name new-name               # Rename on clone
akm import <ref> --asset-ref --dest ./project/.claude       # Clone to custom location
akm import <ref> --asset-ref --force                       # Overwrite existing
akm import "npm:@scope/pkg//scripts/deploy.sh" --asset-ref # Clone from remote package
```

When `--dest` is provided, `akm bundle create` is not required first.

## Move / Rename

**A rename is delete plus create**: the new path is a new identity, so the
destination starts with fresh learned state (utility, salience, usage history)
and inbound refs to the old path dangle. Prefer NOT renaming — a ref is chosen
once. When a rename is unavoidable:

```sh
mv ~/akm/memories/projectA/old-note.md ~/akm/memories/projectA/new-note.md
# update any intentional refs (fully qualified: bundle//memories/projectA/old-note)
akm index
akm lint                                             # confirms nothing dangles
```

A memory's `.derived.md` twin must move with its base. Moving an item between
bundles is `akm import <ref> --asset-ref` (or a copy) followed by deleting the source — both the
bundle and the concept identity change.

There is no `akm mv` — the procedure above is the whole story. A rename changes
the asset's identity, so its earned signal (feedback, usage, salience/outcome
history) resets.

## Sync

Commit local changes in a git-backed bundle. Behaviour adapts automatically.

- **No `.git` directory** — no-op (silent skip)
- **Git repo, no `origin` remote** — stage and commit only
- **Git repo, has remote, not writable** — stage and commit only
- **Git repo, has remote, `writable: true`** — stage, commit, and push
- **Any writable repo with `--no-push`** — stage and commit only

Bare `akm sync` syncs the primary bundle and every bundle marked `writable: true`, then pulls every enabled read-only
git bundle, and rebuilds the index once when any of them brought commits in. A writable bundle with a remote whose
commits could not be pushed fails the command (exit 1): the work is on this machine only until it is pushed.

A git bundle's directory is akm's checkout, not a working repository. Edit files there and run `akm sync`; do branch
work in your own clone. akm refuses (exit 78) to write into, pull, commit or push a git bundle's checkout that is on
another branch than the one it follows (its `#ref`, else origin's default branch); push or move those commits, then check the
followed branch out again.

```sh
akm bundle status project --fetch               # Inspect changes and check origin
akm bundle pull project                        # Fast-forward and reindex without pushing
akm bundle pull project --merge                # Allow a local merge
akm bundle push project                        # Publish committed history only
akm bundle sync project                        # Commit, integrate and publish one bundle
akm sync                                      # Sync primary and other eligible bundles
akm sync -m "Add deploy skill"               # Sync with explicit message
akm sync --no-push                            # Commit only; never push
akm sync my-skills                            # Sync a named writable git bundle
akm sync my-skills -m "Update patterns"      # Sync named bundle with message
```

`akm improve` also performs an end-of-run batch commit for git-backed bundles.
The `--sync` / `--no-sync` and `--push` / `--no-push` flags control this:

```sh
akm improve                                   # auto-sync per strategy default (both strategies: on)
akm improve --no-sync                         # skip the end-of-run commit
akm improve --no-push                         # commit but skip push for this run
akm improve --sync                            # force sync even on strategies that disable it
```

Strategy sync defaults: `consolidate` and `default` auto-commit + push. Override with `--sync` / `--no-sync` flags.

The `--writable` flag on `akm bundle add` opts a remote git bundle into push-on-sync:

```sh
akm bundle add git@github.com:org/skills.git --provider git --name my-skills --writable
```

## Add & Manage Sources

```sh
akm bundle add <ref>                                 # Add a source
akm bundle add @scope/pkg                            # From npm (managed)
akm bundle add owner/repo                            # From GitHub (managed)
akm bundle add ./path/to/local/bundle                   # Local directory
akm bundle add git@github.com:org/repo.git --provider git --name my-skills --writable
akm bundle add https://github.com/org/private.git --provider git --credential '$GIT_READ_TOKEN'
akm registry add https://skills.sh --name skills.sh --provider skills-sh  # Add the skills.sh registry
akm registry remove skills.sh                 # Remove the skills.sh registry
akm bundle list                                      # List all sources
akm bundle list --kind git                           # Filter by provider (filesystem, git, npm, website, location)
akm bundle remove <target>                           # Remove by id, ref, path, or name
akm bundle update --all                              # Update all managed sources
akm bundle update <target> --force                   # Force re-download
akm bundle update --all --skip-if-locked             # Scheduled refresh; exit 0 on DB contention
```

The scheduled `core/sync` task (`akm sync` every 15 minutes) keeps every git bundle current. `akm bundle update`
pulls a git bundle without pushing any commits.

## Registries

```sh
akm registry list                             # List configured registries
akm registry add <url>                        # Add a registry
akm registry add <url> --name my-team         # Add with label
akm registry add <url> --provider skills-sh   # Specify provider type
akm registry remove <url-or-name>             # Remove a registry
akm search "<query>" --from registry          # Search all registries (registry search was folded into search)
```

## Configuration

```sh
akm config list                               # Show current config
akm config get <key>                          # Read a value
akm config set <key> <value>                  # Set a value
akm config unset <key>                        # Remove a key
akm models                                    # Which model answers each alias, then what the endpoint lists
akm models set <alias> <model>                # Change one (--connection <name> for another connection)
```

## Other Commands

```sh
akm bundle create                                      # Initialize working bundle (scaffold only)
akm setup                                     # Interactive wizard: agent programs, model connection, embeddings, bundle + registry config
akm setup --dir ~/custom-bundle                # Run the wizard against a custom bundle path
akm setup --yes                               # Non-interactive, accepts all defaults
akm setup --endpoint <url> --yes              # Non-interactive, adds a model connection (an OpenAI-compatible endpoint)
akm index                                     # Rebuild search index
akm index --full                              # Full reindex
akm bundle list                                      # List all sources
akm lint                                      # Structural lint over the bundle; exits 0 regardless of findings
akm lint --fix                                # Auto-fix Tier 1 issues
akm lint <file> [--type <type>]               # Lint one file; --type is needed outside a bundle (e.g. ./nightly.yml --type tasks)
akm lint --fail-on-flagged                    # Exit non-zero when summary.flagged > 0 (CI-friendly)
akm upgrade                                   # Upgrade akm using its install method, then update installed harness plugins
akm upgrade --check                           # Report pending CLI and plugin updates, changing nothing
akm upgrade --channel next                   # Follow prereleases (@next); OpenCode needs "akm-opencode@next" (or "akm-opencode-v2@next" on OpenCode 2) in its plugin list
akm help bundle                               # Print options and subcommands for one command
akm hints --detail full                       # Print this complete agent guide (Deprecated, removed in 0.11; plain akm hints prints the short one)
akm completions                               # Print bash completion script
akm completions --install                     # Install completions
```

`akm bundle create` only scaffolds the bundle directory and registers it in config;
`akm setup` additionally walks through agent programs, a model connection,
embeddings, sources, and registries. Use `setup` for first-time onboarding,
`bundle create` when you just need a bare bundle.

## Proposals & Improvement

```sh
akm improve <ref>                                       # Propose improvement for an asset
akm proposal list                                       # List pending proposals
akm proposal show <id>                                  # Render the proposal body
akm proposal diff <ref-or-id>                           # Diff by ref, UUID, or 8-char prefix
akm proposal diff skills/akm-dream                      # Diff by asset ref
akm proposal accept 7c115132                            # Accept by UUID prefix
akm proposal accept <id> --bundle team-bundle            # Accept to a named writable bundle source
akm proposal reject skills/my-skill --reason "not ready" # Reject by asset ref
akm proposal reject <id> --reason "..."                 # Archive with a reason
akm proposal reopen <id> --reason "..."                 # Undo a rejection: back to pending (refused if the target changed)
akm proposal revert <id>                                # Restore the pre-promotion content
akm proposal new <type> <name> --task "..."             # Agent-author a NEW asset as a proposal
akm proposal extract --auto                             # Mine native session files into proposals
akm proposal extract --sessions claude             # Restrict extraction to one harness
```

## Scheduled Tasks

Tasks are pure-YAML assets at `<bundle>/tasks/<id>.yml`, bound to the OS
scheduler (cron / launchd / schtasks). The file is the source of truth:
`akm doctor scheduler sync` reconciles files to scheduler entries, so editing or deleting a
file plus one `sync` is a complete workflow.

```sh
akm lint <file> --type tasks                   # Check a draft task file without installing it (`akm lint --type tasks` checks a bundle)
akm import <file> --type task                  # Add a task YAML file to the working bundle
akm task enable <bundle>//tasks/<id>           # Enable locally and sync that bundle
akm task disable <bundle>//tasks/<id>          # Disable locally and unschedule it
akm doctor scheduler sync                      # Reconcile activated refs from every enabled configured bundle
akm doctor scheduler sync --rebind             # Also re-pin the scheduler's akm binary/spelling
akm doctor scheduler sync --prune              # Preview removing owned orphan entries (--yes applies)
akm doctor                                     # Scheduler binding + runtime eligibility diagnosis, with the other checks
akm doctor log --task <id>                     # Recent run rows (status, timing)
akm run <bundle>//tasks/<id>                   # Run one task immediately (works when disabled)
akm doctor explain <ref>                       # Read-only: declared inputs, target, schedule — spawns nothing
akm search --type task                         # Enumerate task assets
```

Task files use task source v4 (`version: 4`). Experimental: `steps:` runs ordered steps (`run:`, `prompt:` or `task:`; `AKM_PARAMS`/`AKM_STEPS`; `akm run <task> --resume`), and task source v5 (`version: 5-beta.1`, a list of akm commands; `akm migrate apply <task-file>` converts a file), see docs/reference/tasks.md. Every control (`schedule`, `timeout`, `connection`, `harness`, `model`,
`redact`, `maxSteps`, `maxRetries`, …) is a top-level key. Typed
`inputs:` declarations and a bounded `output:` schema work like a
workflow's. Task source never
controls activation: use `akm task enable` / `disable`, which update the
host-local config allow-list and sync. To remove one, delete the YAML and run
`akm doctor scheduler sync` — the scheduler entry is unbound. Top-level
`timeout:` may be `null` (disable the invocation timer) or a duration/number
overriding the selected connection's or harness's timeout. Preview a task-file
conversion with `akm migrate status <task-file>`.

## Agent Dispatch

```sh
akm run agents/architect --prompt "..."         # Embody a bundle agent asset (system prompt, model)
akm run agents/architect --model reasoning --prompt "..." # Model override (alias fast|balanced|reasoning, or an exact name)
akm run agents/architect --harness claude --prompt "..."  # Run on a named harness (or --connection <name>)
akm run commands/release                       # Reusable-command dispatch
akm exec --prompt "summarize open proposals"    # A prompt on your default agent, no asset (Experimental: needs experimental.exec true)
```

`akm agent` and `akm command` are Deprecated and removed in 0.11; use `akm run <ref>`.

## Health, Info, and the Event Log

`akm health`, `info`, `metrics` and `log` still work; they are deprecated for the `akm doctor` forms below.

```sh
akm doctor info                                # Capabilities, bundle dir, index stats, semantic-search status, connections and harnesses
akm doctor                                     # Runtime diagnostics, connections and harnesses; exit 0 ok / 4 warn / 1 fail
akm doctor --report                            # Adds accept-rate metrics
akm doctor metrics                             # Usage, feedback, utility, LLM tokens, tasks, workflows (last 30d, read-only)
akm doctor metrics --since 7d                  # Narrow the window
akm doctor log                                 # Append-only event stream (mutations, feedback, indexing)
akm doctor log --ref <ref>                     # One asset's event trail
akm doctor log --since @offset:<id>            # Durable row-id cursor — poll this to follow the stream
akm doctor log --run <run-id>                  # Events for one workflow-engine run
```

## Output Control

Result-envelope commands accept `--format` and `--detail` flags:

- `--format json` (default) — structured JSON
- `--format jsonl` — one JSON object per line (streaming-friendly)
- `--format text` — human-readable plain text
- `--format yaml` — YAML output
- `--format md` — Markdown output
- `--detail brief` (default) — compact output
- `--detail normal` — adds tags, refs, origins
- `--detail full` — includes scores, paths, timing, debug info
- `--detail agent` — deprecated, removed in 0.11: `curate` and `show` return its fields without it; on `search` use `--detail normal`

Run `akm help <command>` or `akm <command> -h` for per-command help. Run
`akm --help` for the sectioned command overview.

### Piping JSON to jq

For any akm command emitting more than ~64KB of JSON, prefer
`akm <cmd> | cat | jq …` over the direct pipe. A known Bun stdout chunking
interaction with `jq 1.6` can truncate the stream mid-document on direct
pipes; `cat` re-buffers and presents a clean pipe to jq. `jq 1.7+` tolerates
the chunked writes without the workaround.

## Error Shapes and Exit Codes

Every command returns JSON by default. On success, the shape is command-specific.
On failure, every command emits a JSON envelope on **stderr** (stdout is
normally left empty):

```json
{"ok": false, "error": "<message>", "code": "<optional machine-readable code>", "hint": "<optional remediation hint>"}
```

`code` is present for errors akm classifies (e.g. `INVALID_FLAG_VALUE`,
`ASSET_NOT_FOUND`, `UNKNOWN_COMMAND`); an unexpected internal error omits it.
The `hint` field is present only when there is an actionable next step (a
suggested flag or alternate command).

Exit codes:

| Code | Meaning | Error class |
| --- | --- | --- |
| 0 | Success | — |
| 1 | Not found or command-reported failure | `NotFoundError`, command result |
| 2 | Usage / bad input | `UsageError` |
| 4 | Health warning (`akm doctor`) | — |
| 70 | Internal / unclassified error | unexpected throw |
| 75 | Transient: retry shortly | `TransientError` (another akm process holds a lock) |
| 78 | Configuration error | `ConfigError` |

To detect failure reliably, check either:

- `ok === false` in the parsed JSON response, or
- a non-zero exit code (`$?` in shell, process exit code in SDK calls)

On result-envelope surfaces, both signals are always set consistently. The JSON
envelope is the preferred signal for agents parsing output programmatically;
the exit code is the preferred signal for shell scripts. Passthrough surfaces
below preserve the child's own streams and status instead.

`exec`, `env run`, `secret run`, and `migrate` are process passthroughs and preserve
the spawned process's exact status. `akm run` on a task preserves configuration failures
as exit 78; successful task results exit 0 and other failures exit 1, while a
command child's exact status remains in `result.detail.exitCode`. `agent` maps
a failed dispatch to 1 and retains the child status in its final result envelope.

`akm lint` is the one command that does not follow the exit-code table above:
it exits **0 on every successful run regardless of findings**. Read
`summary.flagged` to detect issues, or pass `--fail-on-flagged` to opt into
the CI-friendly "exit 1 when findings exist" behavior:

```sh
akm lint | jq '.summary.flagged'              # always exit 0; read the count
akm lint --fail-on-flagged && deploy          # exit 1 if any flagged issues
```
