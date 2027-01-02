# Contributing to akm

Thanks for your interest in contributing! This guide will help you get started.

## Prerequisites

- [Bun](https://bun.sh/), the version `packageManager` in `package.json` names. CI installs that version from there; a different local Bun can write a `bun.lock` CI cannot read.
- [Node.js](https://nodejs.org/) >= 22.15 and npm, for `bun run lint` and everything that runs it, npm package acceptance and global-install workflows. `node` must be Node itself: on Bun's stand-in for it, the lint's import check never ends.

## Setting Up the Dev Environment

```bash
git clone https://github.com/itlackey/akm.git
cd akm
bun install
```

## Changing Dependencies

### Optional Desktop package

Desktop lives in [desktop/](../desktop/README.md), with its own dependency graph
and lockfile. After the root install, `bun run desktop:setup` builds and packs
this checkout's CLI and installs it into Desktop; no private package is needed.
Run the Desktop README's type, browser and native tests when changing it: pull requests run only Desktop's check
and build, and its tests gate releases (the Release workflow's `desktop-tests`, `desktop-e2e` and `desktop-usability`). The
normal CLI build and npm package do not include Desktop or its dependencies.
After a change to the CLI's dependencies, run `bun update akm-cli` in `desktop/`
so `desktop/bun.lock` records them; Bun does not refresh a `file:` dependency's
entry on its own.

### Dependency updates

Change dependencies with Bun's own commands only: `bun add <package>`,
`bun remove <package>` or `bun update <package>`. Never edit `bun.lock` by hand,
and commit it in the same commit as the `package.json` change it belongs to.

A dependency that should resolve to a different package than its name is an
alias, and an alias lives in `package.json` as `npm:<package>@<range>`, nowhere
else. `bun install --frozen-lockfile` accepts a lock whose entry names another
package than `package.json` does; `bun run lint` does not, because it runs
`scripts/lint-lockfile.ts`, which checks every direct dependency's lock entry for
the package it names and for a version inside its range or pin, and every other
entry for a package installed under another name that nothing declares as an
`npm:` alias.

Every dependency is an exact version, with no `^` or `~`; `bunfig.toml` makes
`bun add` write one. npm ignores a package's lockfile, so the version in
`package.json` is the one an npm install of akm-cli gets. A dependency that needs
more than the gates before it moves has a line in `package.json`'s `pinNotes`
saying what to check. Dependencies move once per release branch: see
[Cut a release branch](../docs/maintainers/release-checklist.md#1-cut-a-release-branch).

No package in the tree may declare an install-time script (`preinstall`,
`install`, `postinstall`, or a `binding.gyp` npm would build by default). npm 12
runs none by default, and `tests/docker/Dockerfile.debian-npm` installs with
`--ignore-scripts`.

## Development Workflow

Run the CLI from source during development:

```bash
bun src/cli.ts <command>
```

Use an explicit invocation for the behavior you intend to test:

- Live working-tree source: `bun src/cli.ts <command>`
- Fresh built launcher: `bun run build`, then `node dist/akm <command>`
- Isolated packed-package acceptance: `bun run test:package`
- Intentional machine-wide checkout install: `bun run build:install`

Running `akm` by hand, outside `bun test`, uses the real `HOME` and your
bundles. To try something against scratch data instead, point `HOME`, `XDG_*`,
`AKM_CONFIG_DIR`, `AKM_DATA_DIR` and `AKM_BUNDLE_DIR` at a scratch directory
first.

The global checkout install deliberately replaces the globally resolved `akm`;
do not use it for routine inner-loop testing.
See [Local development](../docs/maintainers/local-development.md) for exact isolated
package-acceptance commands.

### Running Tests

```bash
bun run test:unit
bun run test:integration
bun test tests/<file>.test.ts   # one file, while iterating
```

The [testing workflow](../docs/architecture/testing/testing-workflow.md) says
what each target holds and where a new test goes.

### Linting

```bash
bun run lint:fix   # Biome with --write; read git diff afterwards
bun run lint       # what CI runs: Biome, the secret-resolver and shipped-assets lints, the doc-example lint, the lockfile lint, the import-direction rules (dependency-cruiser, `.dependency-cruiser.cjs`)
```
Every pull request runs the fast gate (`bun run check`: lint, types, the unit
suite), the three architecture checks (`bun run test:architecture`) and the FTA complexity gate (no new file may score over 100,
and none scoring over 75 may score higher than at the branch the pull request merges into; run it locally with
`bun run report:complexity --base origin/<release branch>`); the
integration suite, with the Node fallback smoke and the upgrade rehearsals,
runs only at release, as gates in the Release workflow (see the
[release checklist](../docs/maintainers/release-checklist.md)). Push in batches
that you have verified locally with `bun run check` and the integration tests
your change touches: each push is a CI run.


### Building

```bash
bun run build
```

The build compiles `src/**` only into `dist/`; `tests/release-check.sh` fails if
`dist/tests` appears.

## Required local verification

Before committing, run `bun run lint:fix`, `bunx tsc --noEmit` and the focused
tests for what you changed (`bun test tests/<file>.test.ts`).

Before pushing any branch that changes CLI output, search behavior, docs, or tests:

- run `bun run check`

For faster iteration while changing output contracts, run:

- `bun run check:changed`

`check:changed` is a quick gate for the most failure-prone areas:

- output contract baselines
- CLI end-to-end output expectations
- search-path regressions
- lint
- typecheck

Use it during development, then run `bun run check` before every push.

`bun run check` uses your machine's Bun, as many test shards as it has cores
(up to 8) and no `CI` variable; CI uses the Bun version `ci.yml` pins, 4 shards
and `CI=true`, and a failure that depends on one of those only shows up there.
`bun run check:ci` (Docker required) runs the same check the way CI does, on a
clean install in a container, and leaves your `node_modules` alone. It takes
about four and a half minutes; run it on the batch you are about to push instead
of pushing to find out.

### Why this exists

This repository has repeatedly seen CI failures caused by output-shape changes
that updated implementation without updating end-to-end expectations. The fix is
to treat `bun run check` plus the integration tests your change touches as the
pre-push gate and to use `bun run check:changed` while iterating on
output-related changes.

## Shipping a release — migration notes

Maintainers must also follow the
[release checklist](../docs/maintainers/release-checklist.md). The integration
suite, the Node fallback smoke, the upgrade rehearsals and the semantic, Docker
and native-scheduler gates run as the Release workflow's own jobs on the commit
that ships: on the push to `main` for a stable release, and on the dispatch for
a prerelease.

`akm help migrate <version>` prints a per-release migration note to the
terminal. Each note lives as its own markdown file under
[`docs/migration/release-notes/<version>.md`](../docs/migration/release-notes/)
and is bundled with the published npm package via `package.json` `files[]`.

When you tag a new release:

1. Create `docs/migration/release-notes/<version>.md`. Lead with
   `Migration notes for akm v<version>` so the text matches the pattern the
   tests enforce.
2. Keep the note self-contained — automatic migrations, manual actions,
   publisher changes, breaking CLI/flag moves. Link to the longform guide
   (e.g. `docs/migration/v0.8-to-v0.9.md`) in the last paragraph if one
   exists.
3. Extend the `for ... of` list in `tests/integration/migration-help.test.ts`
   (`"every bundled release-notes file is surfaced by the loader"`) so the
   new version is explicitly exercised.
4. Smoke-test end-to-end: `bun src/cli.ts help migrate <version>`.

No code change is required in `src/commands/sources/migration-help.ts` — the loader discovers
files at runtime from the release-notes directory.

## Submitting Changes

1. Fork the repository and create a feature branch from the open release
   branch (`release/<version>`).
2. Make your changes, keeping commits focused and well-described.
3. Ensure both test targets pass (`bun run test:unit` and
   `bun run test:integration`) and linting is clean (`bun run lint`).
4. Open a pull request against the release branch
   (`gh pr create --base release/<version>`) with a clear description of the
   change. Never against `main`, which is the default base: only a release
   branch merges there, and that merge is a release (see the
   [release checklist](../docs/maintainers/release-checklist.md#branch-model)).

## Code Style

- **TypeScript** in strict mode, using ESM modules.
- **Biome** for formatting and linting; see [Linting](#linting).
- Keep functions small and well-named. Prefer explicit types over `any`.
- Prose, templates and comments follow
  [principle 7](../docs/architecture/akm-core-principles.md#7-prose-lives-in-files-comments-say-why);
  the other rules for how code is written are in
  [Core Principles](../docs/architecture/akm-core-principles.md).
- Lessons from 0.10:
  - No test-only exports from `src/` (`_…ForTests`) where a behaviour test would do.
  - No plumbing without a production caller: a parameter, field or export only a
    test uses is deleted.
  - The CHANGELOG, the migration guide and the docs describe only behaviour that
    shipped and was checked.
  - New code and messages say "connection" and "harness", never "engine".
  - A converter step must not lose entries to key order or name collisions, and a
    test pins that.
  - Instruction files carry no dated counts and no file:line citations.

## Gotchas

- `bun add`, `bun remove` and `bun update` (Bun 1.4) re-encode the `\u2014`
  escapes in `package.json` as literal characters. Put them back, so the diff
  holds only the dependency change.
- Biome intermittently parses a file with the wrong
  grammar (`.ts` as JSON, JSON as JS) and reports errors against correct text:
  re-run it; don't edit the file it names. A misparse under `--write` has
  rewritten valid JSON into invalid JSON once, so read `git diff` after
  `bun run lint:fix`.
- Read a test run's own exit code. Piped through `| tail` or `| grep`, a red run
  reports the pipe's.
- `TMPDIR` must be a `/tmp`-family path (`/tmp/...`, `/var/tmp/...`, or their
  macOS `/private/...` equivalents) and must contain neither `.cache` nor
  `registry`. `tests/integration/setup-tmp-stash-guard.test.ts` exercises a production guard
  (`isTransientStashPath` in `src/core/paths.ts`) that is hardcoded to the real
  OS temp-dir families, not to whatever `TMPDIR` is, so any other `TMPDIR` makes
  that file fail for reasons unrelated to the code under test. A `TMPDIR`
  containing `.cache` or `registry` once masked a real lint-suppression bug
  (fixed in 0.9.5).
- `prepublishOnly` copies `.github/README.npm.md` over `README.md` before
  building, and `postpublish` restores `README.md` with
  `git checkout -- README.md`. That README churn is not a source edit.

## Reporting Issues

If you find a bug or have a feature idea, please open an issue on GitHub. For security vulnerabilities, see [SECURITY.md](../SECURITY.md).

## License

By contributing, you agree that your contributions will be licensed under the [MPL-2.0](../LICENSE) license.
