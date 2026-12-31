# Architecture and scope

```text
Electron main
  ├─ sandboxed BrowserWindow → SvelteKit UI
  └─ private Node child → SvelteKit server (loopback)
                          └─ akm-cli/workspace
                               └─ existing AKM domain functions / CLI children
```

The installed package contains AKM and Electron. Workspace operations use the
bundled engine through Electron's Node runtime. They never substitute a global
`akm` or require a sibling checkout. The separate Software view discovers the
host CLI/harnesses strictly for explicit installation and upgrade management.

For a host-supplied transport see the [hosted client contract](hosted-client.md). For new Svelte controls follow the [component boundaries and examples](svelte-components.md).

## Responsibilities

| Layer | Owns |
| --- | --- |
| `electron/` | The privileged shell only: window, local server lifecycle, external browser links, application-menu install |
| `server/` | The web process (`server.mjs`): per-launch secret and sessions, HTTP listener (loopback by default; `--host`/`--origin` and `experimental.web` for `akm-web` on a server), `Host` check, graceful shutdown, the built app. Runs on plain Node or Bun; imports nothing from Electron |
| `src/hooks.server.ts` | Per-launch authentication and same-origin checks |
| `src/lib/server/` and `src/routes/api/` | HTTP shell (`http.ts`: body limits, envelope, scrubbing and the one error-to-status mapping) over one route table (`routes.ts`: each route names a workspace operation and its input; unknown request fields are warned and ignored) |
| `src/lib/server/features/` | Desktop-only features built on `akm-cli/workspace`: plain file editing, secret reveal policy, preferences, native host software orchestration |
| `src/routes/` and `src/params.ts` | Page routes (`ssr = false`): `/`, `/setup`, `/library/[view]`, `/review/[[id]]`, `/activity/[view]`, `/settings/[section]`; `+layout.svelte` is the shell (top bar, appearance, the leave-draft guard in `beforeNavigate`) |
| `src/lib/state/workspace.svelte.ts` | Workspace-wide state (bundles, theme, where each section was last left), from the answers `+layout.ts` asks for; per-view state stays in the page |
| `src/lib/state/proposals.ts` | The changes that wait: one answer for Home, Review and the count in the sidebar |
| `src/lib/drafts.ts` | Stored editor drafts (session storage), the unsaved flag, and re-keying drafts when a bundle is renamed |
| `src/lib/MarkdownEditor.svelte` | The Markdown editor: aragonite, its plugins and Desktop's colours. It takes text and reports edits; `LibraryEditor.svelte` owns the draft and the save, and loads it when a document opens for editing |
| `src/lib/*.svelte` | Presentation and review confirmation |
| `src/lib/navigation.ts` | `goto` for in-app navigation, so Back/forward goes through `beforeNavigate` |
| `src/lib/ui/` | Desktop-owned presentation: design tokens (`tokens.css`, the one place a style value is written), escaped Markdown and diff rendering |
| `akm-cli/workspace` | Typed operations: reads, writes, validation, policy (revisions, leases, writability), proposals, persistence |

The namespace is a set of typed operations grouped by capability (assets, documents, proposals, bundles, config,
feedback, sensitive, setup, activity) with a Node loader entry and hand-written types; it exports no primitive and no
dispatcher. The v1 folder workspace also uses read-only operations in AKM itself:
`assets.bundleFiles` (`GET /api/bundles/files`) lists one actual directory in an enabled, registered
bundle, resolves canonical indexed refs, and reports unindexed files honestly
(it reuses AKM's source roots, containment rules and read-only index connection;
it does not recursively scan, read file bodies, create an index or mutate files),
`assets.links` lists what an asset links to and what links to it, reading the Markdown
files for the links in the text, which akm's index does not keep, and `assets.related` lists the nearest stored embeddings of an asset.
Asset reads carry their physical bundle location for breadcrumbs. These operations
live in AKM core in this repository, not a second Desktop engine. Copy is
`documents.copy`, with overwrite disabled. No raw
arbitrary filesystem mutation is exposed by the app beyond plain file editing inside a bundle.

Related content is AKM's `assets.related`, which reads only stored vectors
(never a provider or a second vector store) through search's own entry filter.
An opened document is one read, `GET /api/desktop/document`, by `ref` or by `bundle` and
`file`: the asset (null for a file that is no asset), the file and its properties, or why
the file or the properties cannot be read.

Desktop is a convenience tool for the human owner of the instance, so it edits
files with plain file operations (`features/files.ts`, `GET /api/desktop/file`
and `POST /api/desktop/file/save`): any UTF-8 text file inside an enabled bundle,
including a skill's support files and files that are no asset. The only
restrictions are real safety. The real path must stay inside the bundle root (a
link cannot leave it), the bundle must be one AKM writes to (an installed
bundle's update would replace the edit), a save is refused when the file's bytes changed since they
were read (the revision is their SHA-256), and the write is atomic (temporary
file, then rename, keeping the mode). Afterwards Desktop asks AKM to refresh the
index for that file with `indexFiles`, the one index operation the
workspace exports. `env/` and `secrets/` (checked on the real path) have their own
masked view. A save does not touch Git; `akm sync` commits it like any other
edit. Asset-level operations (retire,
copy, proposals, env/secret, related content, bundle operations) stay AKM's.

Moving, renaming, making and deleting files and folders are Desktop's plain file
operations (`features/file-operations.ts`, `POST /api/desktop/files/{move,copy,folder,delete,reveal}`),
as in a file manager. AKM says what is allowed: each listing entry carries `actions` and each
listing a `place` verdict (a folder may be made in it, an entry moved in) and a `newFile`
verdict (what a new file there is); Desktop refuses what AKM refuses with AKM's sentence and
decides no type, folder, adapter or protection rule of its own. It never replaces an existing
file. A move or rename is a `rename` on disk, then `bundles.index`: the index pairs the vanished
entry with the file at its new place and carries its history (usage, feedback, proposals,
events) to the new ref, so the result's `moves` and the entries' `assets` are what the page
follows. If the index fails the rename stands and the failure is returned with it. A copy is
a plain recursive copy, indexed as a new file. Links to the old place, refs and relative links in the text, are listed by
`assets.movedLinks` and rewritten, on request, by `assets.updateMovedLinks`. A new file is
`documents.createFile`; a folder is made in a folder AKM's `place` allows. A file that is no
asset or an empty folder is deleted; an asset is retired.

Archiving an asset by hand is core's ordinary retire proposal, minted and accepted at
once and guarded by the displayed source revision. It follows the same
lifecycle as an agent-proposed retirement: the row appears in Review and
Activity, the archive is grace-purged on the same schedule, and Undo is the
existing proposal revert, which moves the archive back without overwriting
newer files and removes it. Desktop adds no archive or restore logic.
Agent-proposed retirements still use the unchanged review workflow.

Protected-file CRUD reuses native env writing/removal, secret writes and
removal (`akm secret remove`), atomic 0600 writes and Git policy, resolved
through the same write-target operations as the CLI (so a dotenv-adapter bundle
is writable). Like the CLI, it does not touch the index and takes no lease of
its own around the revision check (the write itself holds the lease). It accepts
only env/secret paths inside a writable registered source. Save/delete check the
displayed revision; create refuses an existing destination. Values never appear
in operation receipts, argv, retained drafts or recovery copies. Delete uses the
exact confirmed path and clears its sensitive marker. A file listed in Files
without a ref is named with core's `deriveCanonicalAssetName`.

Bundle rename is core's `bundle-rename` workspace action, which runs
`akm bundle rename` (with `--dry-run` for the preview). Desktop adds no identity
migration, scheduler or database logic. It presents native preview/results, refreshes its Library
location and remaps retained document drafts. The physical directory is not
renamed; authored content references are reported, not rewritten.

## Desktop-only features

A feature belongs in AKM when an agent or script would plausibly want it, or when
it owns AKM data or needs AKM's invariants. Everything else is Desktop's, and
lives in `src/lib/server/features/` (server), `electron/` (main-process
privilege) or a renderer view model. Desktop code imports only `akm-cli/workspace`
and `akm-cli/package.json`, never `akm-cli/dist/*` or `../../src/*`, and never
reads or writes AKM's own data paths. A feature may call several AKM operations
and must report a partial outcome as data. `tests/integration-contract.test.mjs`
checks the import rule for server code. Desktop-owned routes are under
`/api/desktop/*`; every other `/api` path is AKM's.

## What Desktop shows

Desktop shows what akm reports. It never infers state from a string's shape (a version pattern, a name or address
substring, the wording of a message), a clock window, a default for a missing field, or the absence of an error.
Unknown is shown as unknown, and a failed read is shown with its reason, never as zero, empty or up to date. A check
and the action it previews call one function with the same inputs. A fact akm does not report is added to akm, which
owns it; Desktop does not rebuild it from other fields.

## Local application boundary

By default the server binds an OS-selected port on `127.0.0.1`. AKM Desktop starts it with fixed settings: loopback, a
free port, the bound address as origin, no extra hosts, no frame parents, and a random secret made for that launch
and passed in `AKM_WEB_SECRET`. It reads none of `experimental.web`, so remote-hosting settings do not change how
Desktop starts. Electron adds the secret to its window's requests as an `Authorization: Bearer` header; the page never
sees it. `akm-web` binds elsewhere from `experimental.web` or flags (see the README section "Run it on a server").

One secret grants access, in three ways: typed into a login form (a session in an HttpOnly cookie, kept in memory and
ended after 8 hours without use, on logout (the UI's "Log out" button, shown only for a cookie session) or on restart), sent as the header by a program that forwards requests, or
traded for a one-time login link (60 seconds, works once; `POST /api/session/link` returns `<origin>/?login=<code>` with no path, so an app serving the UI under a path puts its path in front). The secret is never in a cookie, a URL or the output; the
ready line carries only the origin. The server will not start without a secret of at least 32 characters, and removes
the secret from its environment under every name that holds it (`AKM_WEB_SECRET` and a configured `$NAME`) after reading it, so child processes do not inherit it. These checks are always on: `Host` must be the origin's host
or an allowed host (a name or address with an optional port; checked before the framework sees the request, which is then given the configured origin), and
every write must carry an `Origin` equal to the origin, programs included. Only a `Bearer` credential is the secret's
header; a wrong one is refused with `401` and never falls back to the cookie. The app validates JSON body sizes, does not
enable CORS and sends `Cache-Control: no-store`. The secret is redacted by AKM's configuration inspector. Framing is
denied unless `frameParents` names origins, which then replace the `frame-ancestors` directive; with an `https`
origin the cookie then becomes `SameSite=None; Secure; Partitioned`. On `SIGTERM`, `SIGINT` or the `shutdown` message
the server stops accepting connections and gives requests in flight and running child processes up to 10 seconds. It
then terminates what still runs (the child's process group gets `SIGTERM`, then `SIGKILL` after 2 seconds), waits
until the group is empty, names what it stopped on stderr and exits 0, in at most 13 seconds (`server/shutdown.mjs`).
On Linux and macOS every child gets a process group of its own, which is stopped even after the child itself has exited.
Unless `akm-web` is started with `--host`, this local HTTP listener is implementation detail, **not** a public API server.

The renderer has no Node integration or preload authority. Electron sandboxing
and context isolation remain enabled. Native permission requests, embedded
webviews and downloads are denied; the one exception is the clipboard, for the
app's own page, so the editor can copy and paste. External HTTP(S) links open the user's
browser; custom-scheme links are not handed to the OS. Markdown is sanitized,
with executable content and remote images excluded.

Same-user malware is outside this boundary. The app intentionally has the
operator's existing AKM access; source policy remains enforced by AKM. Closing
the app stops the child server. Navigation never resizes its window.

## UI behavior

- Files: the tree and the list are one file manager. `FileTreeState` holds the folders read from
  AKM (one directory per request); `FileTree` draws them for the Files view and for the folder
  picker; `FileMenu` is the one menu (right-click, the menu key, the row's button), built from
  AKM's verdicts; `FileDialog` asks once for a move, a copy, a drop or a delete. Drag has a
  keyboard form in Move to…. A rename is inline. `CreateAsset` is the one form that makes an asset.
  `BundleChanges` is the one Commit or Push button, in Files and on the page of an asset. `CommitDialog` lists what
  `bundles.status` says a commit would take, read as it opens. Push calls `bundles.push`; `PushFailed` is the one place
  that says why commits stay here, after a commit and after a push.
- The properties block reads the file's frontmatter through `documents.frontmatter`, and the editor's
  fields apply changes through `documents.applyFrontmatter`. A field makes the draft unsaved on its first
  keystroke; the change is sent a moment later, one request at a time, and only the frontmatter is taken
  from the answer, so text typed meanwhile stays. Save waits for them, is stopped by one AKM refuses, and
  runs `documents.check` on the text it will write.

- The column at the edge holds Home, Library, Projects, Review, Activity and Settings. Each is a page
  route, so a view is addressable and reloads where it was; the column returns to where a
  section was last left. Query filters, Back/forward and deep links are ordinary
  SvelteKit navigation; leaving a dirty editor is guarded in `beforeNavigate`, and a draft
  is kept for when the editor is opened again. Folder expansion and focus are local state.
  Page requests are served as the app shell, and the server's protocol comes from a
  server-owned header because adapter-node 6 takes an origin only from a build-time setting.
- Ordinary document drafts are retained per asset in session storage. Leaving an edited asset asks
  whether to stay or leave and retain the draft. Closing a window with drafts prompts; drafts
  are not durable backups. Inputs are disabled during a save.
- Settings saves preserve edits in other groups and refresh the Library's
  current results and non-editing asset inspector. What was typed in Configuration stays while any part of Settings is
  open; leaving Settings asks first. A changed bundle, connection or project form asks when it is left.
- Source saves use the existing revision token. A stale revision cannot silently
  overwrite concurrent changes; the user must review and merge the latest text.
- Proposal decisions use the existing validation and recovery rules. A failed
  batch is not reported as all-success; individual results remain visible.
- Each page has a Kit `load` that names what it shows. `ask` (`src/lib/answers.svelte.ts`) keeps every answer in memory
  by its address: a page that was open before is drawn from it at once, the answer is read again behind it, and only what
  differs changes on screen. A page waits only for what it never read, and no longer than a moment: then a
  place is kept for it. After a write, the page reads again what it
  changed; the others do when they open, and the open page does when its window is opened again. Nothing here is a source
  of truth, so nothing needs to be told of a change. A `load` can run at any moment: it hands on the live answer and
  decides nothing from what was kept, and a page changes its focus, its fields and its address only for the person.
- The health checks start programs and read all of `state.db`. The server runs `akm doctor` for them in a process of its
  own and holds one report (`features/health.ts`), also in a file in the cache folder, so a page has the last one at once
  after a restart. A new run starts when a page asks and the report is ten minutes old or something was written since;
  the probes, which use the network, run at most once an hour, for a changed connection, and when a person asks.
- Environment and secret reads initially return only metadata.
  Desktop's explicit authenticated Show action returns literal text with no-store
  caching, rendered as escaped text rather than Markdown. Hide and navigation
  clear it; late responses cannot reveal a file after leaving it. This local
  viewer does not change core CLI redaction. Explicit Edit opens a plain-text
  editor with no persistent draft storage. Leaving dirty protected-file edits
  asks to keep editing or discard; saves remask values. Window close also guards
  these in-memory edits.
- No new metric definitions or synthetic success scores are invented for charts.
- The appearance setting is Desktop-only presentation state; its small JSON
  file is separate from AKM config. A private validated endpoint reads/writes
  only that preference. Ephemeral server ports do not lose the saved choice.

## Distribution status

Desktop has no version of its own: it is the version of the AKM it embeds, and it ships in
the same release as that AKM (one version, one tag, one changelog). Setup builds and packs
core from this checkout into the ignored `.core/` directory for development and CI.
A distributable build (`scripts/package.mjs --release`) refuses a dirty tree and any engine
that is not the released `akm-cli` tarball (`scripts/core.mjs --tarball`). The release workflow's
`desktop` job runs it on Linux, macOS and Windows, after the npm publish, from the very tarball
that was published, and attaches the installers to the same GitHub release: a Linux AppImage,
a macOS dmg and zip (arm64), and a Windows NSIS installer (x64). They are unsigned;
see [Software](software.md#unsigned-installers). CI packages and starts Desktop on all three
platforms (`scripts/smoke.mjs`), so a change that breaks one is seen before a release.

## Software lifecycle

Electron main installs the per-user application-menu entry and runs the updater
(`electron/updater.mjs`, electron-updater's `github` provider, no token, no other feed). The
server asks it over an allowlisted `status` / `menu-install` / `pick-folder` message (the last opens the
operating system's folder dialog for adding a bundle, `electron/pick-folder.mjs`), and no renderer Node or
preload API is added. A stable build follows stable releases; a build of a stage release follows
prereleases, so the channel is the akm release stage. The Software view compares the built-in
engine with the host `akm` (`src/lib/engine-skew.ts`) and says which one to update. Normal close respects unsaved-work confirmation and waits
for host mutations.

Host CLI installation uses AKM's official checksum-verifying user-local
installer. Upgrades call the detected host `akm upgrade`; they never execute the
bundled workspace dependency's updater. Harness installation calls the native
Claude/Codex marketplace and OpenCode plugin commands. No shell-interpolated
commands, copied config writers, hook approval or forced channel switching are
introduced. Diagnostics expose lifecycle summaries, not raw native output.
See [Software](software.md) for use.
