# AKM Desktop

A local workspace for reviewing and maintaining what your agents know.
SvelteKit supplies the UI and server-side routes; Electron supplies the desktop
window and Node runtime. Existing `akm-cli/workspace` functions own every AKM
operation. This app does not implement another asset store or proposal engine.

Linux development build. The task-first v1 includes:
website-like search and reading, a bundle-folder workspace for curation, a focused
desk for reviewing suggested changes, and separate technical views for health and metrics.
Home says what waits for you first.
The compact top bar and established AKM palette remain. This does not claim
that the larger asset-manager design is complete.
Desktop's version is the version of the AKM it embeds (one version, one release); the commit ID is shown separately.
The same web process also runs on a server or in a container as `akm-web` (see [Run it on a server](#run-it-on-a-server)).
See [verification](docs/verification.md) for evidence and limits.

## Use it

The packaged app includes its own AKM dependency and runtime. On Linux, launch
the executable `.AppImage`; on macOS open the dmg and drag AKM Desktop to Applications; on Windows
run the installer. Alternatively launch `akm-desktop` from an unpacked application directory. No separate Node, Bun, or global AKM installation is
required at runtime.

It uses your normal local AKM configuration and bundles. Existing `AKM_*`
configuration overrides work as they do in the CLI. The computer's name is in the
top bar and the version is at the foot of every page and in Settings → Software. Nothing is copied from another machine.
Until there is a library, the app opens on Setup, and the sections that need a library lead there; Settings stays open.

- **Home:** the default starting page: the suggested changes that wait for you, each a link to its review, then
  what needs attention, each with the one place to go for it: the same list as Activity → Health has. The runs that
  failed in the last seven days are one item, whatever ran. With nothing to say it is one sentence. The page refreshes
  when you return. akm's health checks run by themselves in the background: those of this computer when their result is
  ten minutes old or you changed something, and those that ask your connections and look for new versions over the
  network at most once an hour, or with **Check again**.
  A figure or a list that could not be read is named as missing, never shown as zero or as all well.
- **Library:** search and read like a website, or switch to Files to browse real
  bundle folders with a keyboard-operable tree and breadcrumbs. Edit
  Markdown as it reads, or with its marks showing, and other text as source.
  Follow recorded connections, compare stored cosine similarity, organise files
  and folders in the tree like a file manager (rename, move, copy, delete, new
  folder; a move is a rename on disk and the asset keeps its history), copy whole
  skills between bundles and edit their `SKILL.md`. Create, compare, copy,
  inspect history and record feedback. Diffs start inline.
  Environment files and secrets open masked; use **Show / Hide** to read them.
  Create, edit and delete them directly; values and edits stay in memory only,
  never in retained drafts. Leaving unsaved edits asks before discarding them.
- **Review:** read a suggested change, a new asset as the document it will be and a changed one as its differences,
  then accept or reject it; the next one opens by itself. The message that follows offers Revert after replacing an asset and Undo after rejecting. A change whose
  asset was changed since is out of date: it can be rejected, or the asset edited. Recent decisions shows who
  decided and what each change did, and can revert or reopen it. Batch decisions keep each outcome.
- **Activity:** Health lists what needs attention, each with its next step, and
  every other check by how it is. Runs is one list of every task, workflow and
  improve run, and each opens on its own page: what failed in words, its output,
  timeline and model use. Insights says whether searches find something and
  whether accepted changes were kept. Replay plays a period's activity over the
  library map, and Source history lists the commits of a bundle. Library has a
  map of every asset and link, and an asset's Related tab a map of its own
  links: see [visualizations](docs/visualizations.md).
- **Settings:** full bundle management and grouped, validated settings with
  scoped saves. Changing one settings group does not discard another's edits.
  Each bundle has a page of its own that says what it holds, with **Edit** (its name and two settings) and, under
  **More**, Update and Remove. A rename does not move its folder.
  **Configuration → Semantic search** turns it on or off and sets its embedding model: the built-in embedder (where akm
  offers it), a model served by the default connection, or a remote endpoint with its model and key, saved as `akm setup` saves them. A
  `$VAR` key is written as the block's `apiKey`; a typed key goes to `credentials.json` for that endpoint and is never
  shown again. Changing the model makes the next `akm index` embed each entry again; **Refresh the index**, there and on
  Bundles, runs it. **Configuration → Background learning** is where the connection of improve runs is chosen. When the
  one it names was removed, Home, Health and Set up akm say so and lead there.
  **Configuration → All settings** lists what the config sets, apart from bundles, connections and projects, which have
  pages of their own. Opening one changes or removes it; **Add a setting** lists the rest of what akm accepts.
  **Software** manages the host CLI and harness plugins.

Writes use AKM's normal policy: a Git-backed bundle may commit and push changes.
Read the confirmation and operation receipt. Copy preserves the original and
refuses an existing destination. Removing a registration is an explicit AKM
operation, not a generic file deletion tool.

Document edits detect concurrent source changes and keep your draft: **Compare and save**
shows the file as it is now against your draft before anything is written over it.
Unsaved drafts survive section changes and reloads in the same window, but are
not durable backups: save before closing the application.
Leaving an edited document asks whether to stay or leave and keep the draft;
moving focus or expanding the folder tree does not interrupt editing.

Library shows whether a draft is unsaved or restored, and offers an explicit
discard action that never changes the saved asset. Review's single-key shortcuts
are off by default; **Shortcuts** lists them and turns them on for the current window.
They work only while focus is inside Review, not while typing.

Appearance (System, Light, Dark; the icon in the top bar) is saved separately from AKM settings in
`$XDG_CONFIG_HOME/akm-desktop/preferences.json` (normally
`~/.config/akm-desktop/preferences.json`). Other workspace state is session-local.

## Build from source

Use Bun 1.3.14 (the CI-pinned toolchain), Node 22.18+ (Node 24 LTS tested),
and tar. Desktop is an optional, isolated package in this repository; installing
the CLI does not install Electron or Svelte. No published workspace package or
private repository access is required.

```sh
git clone https://github.com/itlackey/akm.git
cd akm
bun install --frozen-lockfile
bun run desktop:setup
cd desktop
node node_modules/electron/install.js
npm run check
npm run build
npm start
```

`npm start` opens your real local AKM workspace. For synthetic verification use
the test commands below instead. A first-time user is taken through setup (`/setup`):
the library, the akm CLI and the harness plugins, then a check that an agent reaches the
library ([Software](docs/software.md#first-run-setup)).

Setup disables dependency lifecycle scripts. The explicit Electron command above
downloads the pinned development runtime; nothing is downloaded at app startup.
Rerun `bun run desktop:setup` from the repository root after changing core.
It rebuilds and packs this checkout, then installs that package using Desktop's
own frozen Bun lockfile. Change dependencies with Bun in the relevant package;
use the CI-pinned Bun when regenerating the lockfile so CI can read its format.
Do not edit lockfiles by hand. Core dependency changes may also require refreshing
`desktop/bun.lock` with `bun install --ignore-scripts` after packing.

```sh
npm test
npm run test:e2e
npm run test:usability
npm run test:electron
npm run package
```

### Linux AppImage

```sh
npm run dist
```

This rebuilds core and the app and creates `dist/AKM-Desktop-<akm version>-x86_64.AppImage`
(architecture-specific name) with a `.sha256` checksum and the `latest-linux.yml` update
metadata beside it. On macOS it builds a dmg and a zip, on Windows an NSIS installer, the same
way. Releases come from the release workflow, not from here: `node scripts/package.mjs --release`
refuses a dirty tree and an engine that is not the released tarball. The output is executable: copy
it wherever you prefer and double-click it to test. No installer, global AKM,
or background service is needed. It uses your normal AKM configuration.

Build on Linux with internet access for the pinned packaging tools on first use.
The app keeps Chromium sandboxing enabled; it does not silently disable it on
unsupported hosts. If FUSE is unavailable, run the AppImage with
`--appimage-extract-and-run` instead. The build does not publish anything or
automatically copy files to Downloads.

To launch it from your OS menu, open the AppImage and select **Settings →
Software → Add to application menu**. Close the download and use **AKM Desktop**
in your application menu afterward. This installs a stable per-user copy without
sudo and leaves the original download untouched. See [menu installation and
updates](docs/software.md).

Browser tests need Playwright Chromium (`npx playwright install chromium`).
Finish the build before starting tests; do not rebuild their shared output while
test servers are using it.
Native-window tests need a working desktop/display server. Test suites create
isolated synthetic bundles and never read your normal AKM configuration.
See [verification](docs/verification.md) for coverage and packaged-app checks.

`npm run package` writes an unsigned application for the current OS/architecture
under `out/<timestamp>/`. Keep the entire output directory together. `npm run smoke`
starts the newest package headless and checks that it answers with the right version.
CI packages and starts Desktop on Linux, macOS and Windows; the installers are unsigned.

`npm run dev` starts a loopback-only Vite preview at `http://127.0.0.1:5173`. It logs in with
`AKM_WEB_SECRET` when that is set, otherwise with a secret it makes and prints. It uses your configured AKM data
unless you supply isolated environment paths. Do not share that secret.

## Run it on a server

AKM Desktop needs none of this. It starts the web process on `127.0.0.1` on a free port, with a secret it makes
for that launch, and shows it in its own window. There is nothing to configure and no login to see, and nothing in
`experimental.web` changes how it starts.

`akm-web` is the same web process alone, with no Electron and no display, for a server or an Assistant container. It
replaces `akm ui` for headless installs and manages the library of the user that runs it. Everything below is
**Advanced**.

### Advanced: a host, programs and embedding

This is for people who understand origins, proxies, cookies and TLS. Listening on another host, or showing the UI
inside another app, may need infrastructure akm does not provide: TLS, a reverse proxy, DNS and network rules. Over
plain HTTP the secret and any revealed secret cross the network unencrypted.

`akm-web` needs one secret. There are three ways to use it:

- A **person** types it into the login form and gets a session cookie.
- A **program that forwards requests** (a proxy, another app's server) sends it in a header on each request.
- A **program that wants a browser logged in without typing** trades it for a one-time login link.

Nothing else grants access, and `akm-web` prints no credential.

#### Run it on a host or in a container

```sh
npm install -g akm-web   # Node 22.18 or later
export AKM_WEB_SECRET="$(openssl rand -hex 32)"
akm-web --host 0.0.0.0 --port 4444 --origin http://my-server:4444
```

The secret is at least 32 characters. Give it as the environment variable `AKM_WEB_SECRET`, or as
`experimental.web.secret` in the akm config, which holds a reference (`$NAME`, `${NAME}` or `${secrets/<name>}`),
never the secret itself. When both are set, `AKM_WEB_SECRET` wins. The secret is read once at startup and removed from
the server's environment under every name that holds it (`AKM_WEB_SECRET`, and the variable a configured `$NAME`
reference names), so the processes the server starts do not inherit it. To rotate it, change it and restart.

The other settings live under `experimental.web` in the akm config
([reference](../docs/reference/configuration.md#experimental-web-settings)) and are Experimental: names and behaviour
may change in 0.11. Flags apply to one run and override the config key of the same name.

| Key | Flag | Meaning | Default |
| --- | --- | --- | --- |
| `host` | `--host <addr>` | Address to listen on. | `127.0.0.1` |
| `port` | `--port <n>` | Port to listen on. | a free port |
| `origin` | `--origin <url>` | The address the browser uses: `http(s)://host[:port]`, no path. It differs from the listen address behind a Docker port mapping or a proxy. It is required with a wildcard host (`0.0.0.0`, `::`). An `https` origin marks the session cookie `Secure`. | the bound address |
| `secret` | | Reference to the secret. | none |
| `allowedHosts` | | Extra `Host` values to accept, for a proxy that reaches `akm-web` under a private name. Each entry is a host name or address with an optional port (`akm-internal`, `akm-internal:8080`, `[::1]:3000`), no scheme and no path. Without a port it accepts that host on any port; with a port, only that port. The origin's default port (80 for `http`, 443 for `https`) is the same as no port. | none: only the origin's host |
| `frameParents` | | Origins allowed to show the UI in a frame. Exact origins only: a wildcard is refused. | none: framing is denied |
| | `--open` | Open the UI in the default browser. Nothing opens without it. | |
| | `--auto-login` | With `--open`: the browser arrives logged in, through a one-time login link that is not printed. Without it, the browser shows the login form. | |

With `--open --auto-login` the one-time code is part of the address passed to the browser opener, so it is briefly
visible in the process list. It works once and expires after 60 seconds.

`akm-web` exits with status 2 and a message that says what to set when there is no secret, when the secret is shorter
than 32 characters, when `--auto-login` is given without `--open`, when the origin has a path, query or fragment, or when
an `allowedHosts` or `frameParents` entry is invalid. The config schema refuses the same entries.

When the server answers authenticated requests it prints one line, `{"type":"ready","origin":"..."}`. It has no URL and
no credential. Open the origin and type the secret into the login form. A failed `--open` prints one line to stderr
and the server keeps running.

##### Shutdown

On `SIGINT`, `SIGTERM` or a `shutdown` message the server stops accepting connections and waits up to 10 seconds for
requests in flight and for running child processes (host tools, the akm CLI, git, harness runs) and what they started.
It then closes the remaining connections and terminates what still runs: each child's process group gets `SIGTERM`,
and `SIGKILL` 2 seconds later. It waits until nothing of those groups is left, writes one line to stderr that names what
it stopped (`Shutdown: stopped …`), and exits 0. A shutdown takes at most 13 seconds. A launcher should wait 15 seconds
before it force-kills the server (`SHUTDOWN_WAIT_MS` in `server/shutdown.mjs`, which AKM Desktop and the tests use).

On Linux and macOS the server starts every child in a process group of its own, and that group is stopped even after
the child that led it has exited. Limits: a process that leaves its group (a new session of its own) is not found. On
Windows there are no process groups: a child is ended without the processes it started.

In Docker, publish the port, pass the secret and name the address the browser will use:

```sh
docker run -p 4444:4444 -e AKM_WEB_SECRET my-image akm-web --host 0.0.0.0 --port 4444 --origin http://localhost:4444
```

##### Sessions

The login form posts the secret in the request body and receives a session: a random identifier in an `HttpOnly`,
host-only cookie. The secret is never in a cookie. The page that was asked for opens after the login.

Sessions are kept in memory, in a bounded table, and end after 8 hours without use, on logout (the "Log out" button in the page's
top bar, which calls `POST /api/session/logout`), or when the server restarts. "Log out" is shown only to a person with a session cookie, not in AKM Desktop or behind a proxy that sends the
header. Logout ends your own session only; there is no way to end someone else's short of a restart. The lifetimes are
constants, not settings: 8 hours without use for a session, 60 seconds and one use for a login link. The cookie name carries the port, so two instances on one host do not share
sessions.

The login form stands at every address and comes back to it. When a session ends while the UI is open, the next request
opens the form; with something not saved the UI says "You were logged out" first, and whether the draft is kept.

##### Checks that are always on

None can be turned off, whichever way you come in.

- `Host` must be the origin's host or one of `allowedHosts`; anything else gets `403` with code `HOST_NOT_ALLOWED`. The
  message names the `Host` received, and the server writes one line to stderr for each distinct refused `Host`
  (`Refused a request with Host "…"; accepted: …`), so you can see what a proxy really sends.
- Every write (any method other than `GET` and `HEAD`) must carry an `Origin` equal to the configured origin. This holds for
  requests that carry the header too.
- No CORS, and `Cache-Control: no-store`.

#### Programs

A program sends the secret in an `Authorization: Bearer <secret>` header on each request. No session is made, so it
needs no cookie, and a restart does not log it out. Only a `Bearer` credential is the secret's header. Another scheme
(a proxy's HTTP Basic) is ignored: the session cookie or the login form applies. A wrong `Bearer` secret is refused
with `401` and never falls back to the cookie, even when the request also has a valid session cookie.

**A program must send `Origin` itself on every write.** A browser does this by itself; a server does not. Set
`Origin` to the configured origin. With no `Origin`, or another one, the write is refused with `403`.

- `GET /api/session` returns `{"ok":true,"active":<boolean>,"session":<boolean>}`; `session` is true when the request
  was allowed by a session cookie rather than the header (the UI shows "Log out" only then). It tells "listening" from "ready": until the server
  answers authenticated requests, every request gets `503` with code `STARTING`. `active` is true while a request
  other than this one is being served or a host-tool operation is running, so a launcher can ask before an idle
  shutdown.
- `POST /api/session/link`, with the header and `Origin`, returns `{"url":"<origin>/?login=<code>"}`. Opening that
  address in a browser sets a session cookie and shows the UI. A link works once and expires after 60 seconds. The
  address has no path: an app that serves the UI under a path puts that path in front (`<origin>/akm/?login=<code>`).
- `POST /api/session/logout` ends the caller's session and clears its cookie.

```sh
curl -X POST http://my-server:4444/api/session/link \
  -H "Authorization: Bearer $AKM_WEB_SECRET" \
  -H "Origin: http://my-server:4444"
```

A request without a session or the header gets the structured `401`; a browser navigation gets the login form.

#### Show the UI inside another app

If your app supplies its own authenticated request function, use the [packaged hosted page](docs/hosted-client.md).
To frame the running server, choose one of the two options below. Both trust whoever holds the secret with the owner's full authority (see
[Limits](#limits-stated-plainly)).

##### Through the app's own server, under a path

The browser talks only to the app, and the app forwards. The assistant takes no public traffic.

```
browser --https--> app (public)  /akm/...  --private network--> akm-web (not public)
                   - checks its own signed-in user
                   - removes the /akm prefix
                   - adds Authorization: Bearer <secret>
                   - forwards the request and streams the response back
```

The proxy removes the path before forwarding, replaces any `Authorization` header from the browser with its own, and
leaves the browser's `Origin` as it is. The app decides who may reach which assistant: `akm-web` trusts every request
that carries the secret. The UI's links (those inside rendered documents too) and API calls work from whatever path it
is served under; there is no setting for the path.

What the app must do:

- Redirect `/akm` to `/akm/`. Without the trailing slash the page's base is the site root, and every asset and API
  call leaves the path.
- Send `Origin: <configured origin>` on any write it makes itself, such as asking for a login link. A browser sends
  its own `Origin`, which the proxy leaves as it is.
- Serve one public origin only. `origin` is a single value, so a write from the same app under another host name
  gets `403`.
- Keep the platform's TCP probe. An HTTP probe gets `403` (its `Host` is the replica's address) or `401`.
- Use one replica if people log in with the form or with login links. With the header nothing is per replica, but
  login sessions and login links are kept in memory by each process, so a link issued by one replica fails at another.
- Give a sandboxed frame `allow-same-origin`, `allow-forms` and `allow-scripts`. Without `allow-same-origin` the
  frame sends `Origin: null` and the login form and every write are refused; the UI needs the scripts, and its login
  form needs `allow-forms`.
- Put its path in front of a login link: the link is `<origin>/?login=<code>` and has no path
  (`<origin>/akm/?login=<code>`).

Configure the assistant with:

- `origin`: the app's public origin, because that is where the browser is. Writes are checked against it.
- `allowedHosts`: the private name the app calls it by, unless the proxy sends the origin's host.
- `frameParents`: the app's origin, if the page shows the UI in a frame.
- `secret`: usually `$AKM_WEB_SECRET`, filled from the platform's secret store.

The user is never prompted and their browser never holds an akm credential. Because the header needs no session,
restarts and more than one replica do not log anyone out.

If a person's session ends while they use the UI (idle, a restart, a logout elsewhere), the page reloads once and shows
the login form. Under the header a `401` is shown as an error, because the person has no session to lose.

##### Two instances behind one authenticated proxy

Suppose the app at `https://app.example` serves two private AKM Web instances. Give each instance a stable path.
Configure the first instance in `config.json` as follows, and use the second instance's private host for the other.

```json
{
  "experimental": {
    "web": {
      "host": "0.0.0.0",
      "port": 4444,
      "origin": "https://app.example",
      "allowedHosts": ["first.internal:4444"],
      "frameParents": ["https://app.example"]
    }
  }
}
```

Limit network access to the proxy and set a different `AKM_WEB_SECRET` on each instance. After checking the signed-in user's access on **every request**,
the proxy strips the matching prefix and sets the corresponding instance's bearer header.

| Browser path | Private destination |
| --- | --- |
| `/first/library/search` | `http://first.internal:4444/library/search` |
| `/second/api/bundles` | `http://second.internal:4444/api/bundles` |

Forward the whole site under each prefix, including scripts, styles and API calls. Preserve the browser's
`Origin` on writes. Use a website session the proxy can verify on iframe requests. An iframe navigation won't
attach a bearer header that the parent normally adds to its own JavaScript requests.

```html
<iframe title="Knowledge library" src="/first/"></iframe>
```

Switch the frame to `/second/` to open the other instance. In the same tab, AKM keeps unsaved drafts separate
by path even when both instances have the same bundle and filename. Keep the paths stable and never reuse a
path for a different owner. Drafts made before this change have no path and are only visible at the site root.
Save pending edits before upgrading a path-based deployment.

Paths do not isolate scripts or storage from other pages on the same origin. Only serve trusted UI code this
way. Each authorized user has the [owner's full access](#limits-stated-plainly) to the selected instance.

##### In a frame pointed at the server

For setups where the user's browser can reach the assistant. Set `frameParents` to the page's origin. Then the
response allows exactly those origins (`Content-Security-Policy: frame-ancestors`, with no `X-Frame-Options`); with no
`frameParents`, framing is denied.

- Without automatic login, the frame shows the login form and the user types the secret.
- With automatic login, the app's server, holding the secret, asks for a one-time login link (sending `Origin`) and
  uses it as the frame's address.

If the page and the assistant are on the same site (the same machine, or one parent domain), this works over `http`
or `https`. On different sites the origin must be `https`: the cookie then becomes `SameSite=None; Secure;
Partitioned`, which is what a browser needs before it sends a cookie inside a frame on another site. It still depends
on the browser accepting it, and some browsers block cookies in frames from another site, so this will not work for
everyone. Without `frameParents` the cookie is `SameSite=Strict`.

##### Match the app's look

The UI's colours, fonts, type sizes, radii, shadows, focus ring, spacing and page dimensions are CSS custom properties.
An app sets them with its own CSS on `#akm-web`, added to the UI's document (or sent to a frame on another origin
as a message). [Theming](docs/theming.md) lists every token with its light and dark defaults, and shows how.

#### Example: Azure Container Apps

An assistant and a broker app (the one the user's browser talks to) in one Container Apps environment. The platform
gives the broker only the hostname it assigns.

- The assistant app has internal ingress only, with `host` set to `0.0.0.0`. No public traffic reaches it.
- The broker app has external ingress and reaches the assistant by its internal address in the same environment.
- On the assistant, `origin` is the broker's public origin and `allowedHosts` holds the assistant's internal name.
- One Container Apps secret is given to both apps, as `AKM_WEB_SECRET` on the assistant and in the broker's
  `Authorization` header.
- The platform's probe is a TCP probe, which shows only that the port is open. Keep it: an HTTP probe gets `403` or
  `401`. The broker, which holds the secret, calls `GET /api/session` before it shows the UI.

Serving under a path, and the arrangement of different internal and public host names, are checked by tests with a
local proxy (`tests/path-prefix.test.mjs`, `tests/web-access.test.mjs`). The Azure arrangement itself has not been run
by the project. To find the `Host` internal ingress sends, start the assistant, open it through the broker, and read
the stderr line `Refused a request with Host "…"; accepted: …`. Put that name in `allowedHosts`. Whether the broker's
proxy streams responses and leaves `Origin` untouched is for you to confirm.

#### Limits, stated plainly

- Anyone who gets in has the owner's full authority over that assistant's library: editing files, revealing secrets,
  installing host tools.
- A user who is not shown the secret can still find it, with that authority. Keeping the assistant off the public
  network is what stops them using it directly.
- An allowed frame parent is trusted with the user's clicks, because it can draw over the frame.
- Some browsers block cookies in frames from another site, so a frame on another site will not work for everyone.
- Logout ends a person's own session. There is no way to end someone else's, short of a restart.
- Over plain HTTP the secret and any revealed secret cross the network unencrypted. Use a private network or a TLS
  proxy that keeps the `Host` header (or lists its name in `allowedHosts`).
- akm provides no TLS, no user accounts and no roles.

## AKM dependency

The generated, ignored `.core/` directory contains the ordinary CLI package built
and packed from this repository. Application code imports `akm-cli/workspace`,
not a global CLI or a sibling checkout. Native packaging installs this same
package and Desktop's frozen production dependency graph into a temporary stage.
The package retains AKM's license and notices. See [architecture](docs/architecture.md).

Desktop's version is the AKM version it embeds. The release workflow builds Desktop on
Linux, macOS and Windows from the released tarball and attaches the installers to the AKM
release; the app updates itself from those GitHub releases (see [Software](docs/software.md)).

## Deliberate limits

See [Software](docs/software.md) for the application menu, host CLI
installation and harness plugin management.

No bulk retirement, proposal amendment/rebase, or model-backed scheduling UI.
Secret/environment files have explicit masked viewing, create, edit and delete
actions; generated sessions remain read-only. Large result lists expose their limit and can be narrowed
with filters. This v1 is a foundation for human curation, not a claim that the
larger file-manager design is complete.

Files lists actual folders, including unindexed files, without rebuilding the
index. Any text file in an enabled bundle, including a skill's supporting files,
can be viewed with plain file operations, and edited in a bundle AKM writes to
(the edit refuses a file that changed since it was opened, and a link out of the
bundle); `env/` and `secrets/`
have their own masked view. Saving asks AKM to refresh the index for that file.
Markdown is edited in [aragonite](https://github.com/voithos-labs/aragonite).
**Write** draws the document as you type: headings, lists, tables, highlighted
code, Mermaid diagrams, alerts, footnotes and `<details>`. Type `/` for blocks,
select text to format it, drag a block by its handle, and press Ctrl/⌘+F to find
and replace. Tab goes on to the next block or control; in a list and in code it
indents, and Escape, then Tab, leaves the text. **Markdown** is the whole
file as text, its properties included. An edit
changes only the lines it touches; the rest of the file, the frontmatter included,
stays as written. Images are not loaded: their alt text is shown. **Edit**
opens the document where you read it, and saving or closing shows it again. The
reading page supports a safe Markdown subset, so diagrams, footnotes and
`<details>` show there as source.

Local source history depends on the bundle's Git history. Existing native
authentication, model configuration, hooks and task execution remain AKM/CLI
responsibilities.

## Related assets and file management

### Searching

A result shows the asset's title, its description, and its type, bundle and folder.
The list shows 50 at a time and says how many match; **Show more** adds the next 50,
up to the 200 AKM returns for one search. **Filters** has bundle, type and status, and
under **More filters** who made the asset. A search opened from a project
(`/library/search?project=<name>`) covers only what that project uses, says so, and
has a link to search the whole library. **Searches with no results**
(`/library/search?tab=misses`) lists the searches of the last 30 days that found
nothing, each with **Create asset**. **Compare assets** asks for two results and shows
their differences. **Create asset** stands at the end of the results of a search, and
starts from its words. The words, filters, length of the list and the chosen assets are in
the address, so a link or the Back button returns to the same list.

### An asset's page

The header has the title, the description, the type and bundle, the date and tags of the
frontmatter, **Edit**, and a **More** menu. Above it stands the way back: the page the asset
was opened from, by its name (**Review**, **Map**, **Replay**, **Runs**), or the **Search
results**. Archiving the asset goes there too. The address holds that page as `returnTo`,
which is ignored unless it is a page of this application. Under the header, each view has
its own address:

- **Read** shows the text with its outline. A relative link whose file is gone is shown as a broken link. Properties that the header does not show are
  folded above it. Below it, **Was this useful?** records feedback; **Correct a mistake**
  replaces one piece of text at once and offers Undo.
- **Related** lists the links in both directions, as a list or a map: the ones an asset
  declares, and the `[[links]]` and relative Markdown links in its text (`assets.links`). It is
  not the retired LLM entity graph. **Find similar** compares existing, compatible stored
  embeddings across all enabled bundles or just the current one, without a model request.
  The percentage describes indexed content, not a verdict that something is a duplicate.
- **History** lists the Git versions of the file. A bundle that is not in Git keeps none.
- **Source** is the whole file.
- **Details** has the ID, the file's place, use in the last 90 days, feedback and
  suggested changes.

### Organising files

In **Files**, every file and folder has the same menu: right-click it, press the
menu key (or Shift+F10) on it in the tree, or use the **Actions for …** button on
its row. It offers Create asset and New folder (on a folder), Rename, Move to…, Copy
to…, Archive, Delete and, in the desktop app, Show in the file manager. A control is
offered when AKM says the action is allowed for that file, and shown disabled with
AKM's reason when it is not (a read-only bundle, a bundle of another adapter, a
protected file, `.git/`, a skill's `SKILL.md`), so no control fails after the click.

- **Rename** is inline (F2 in the tree). A name typed without an ending keeps the old one. **Move to…** and **Copy to…** open a
  folder picker that is the same tree; dragging a file or folder onto a folder is
  the same move, and asks once, naming both. A move or rename is a plain rename on
  disk followed by AKM's index (`bundles.index`), which pairs the file with the
  asset it was: its usage, feedback and proposal history go with it, and the open
  page follows the file to its new place. A copy is a new file.
- Links in other assets that still name the old place, by its ID or by a relative path, are reported by AKM; a
  notice counts them and **Update N links** rewrites exactly those, after you
  choose it. A read-only bundle is counted and not written, with AKM's reason.
- **Create asset** asks for a name, a type and a bundle, makes the file with the text
  its type starts with, and opens the editor. The name is the file's name and its title, as typed; from a
  search the title is the search's words. A skill gets a folder of its own with its `SKILL.md`. The open folder chooses the type AKM
  says it holds and its bundle, and the file goes into that folder; with another type
  or bundle it goes where AKM keeps that type. An environment file or a secret goes on
  in the protected editor. New folder makes a folder.
- **Copy to…** is one operation, from the tree and from an asset's More menu: AKM's
  `assets.copyEntry` copies a file or folder to the folder you choose, staged, indexed
  and committed by the bundle's policy, and records an asset's origin in `sources`.
- **Delete** removes an empty folder or a file that is no asset after one
  confirmation. An asset is archived, as below.
- The list shows each entry's size and modified time. A Git bundle with uncommitted
  files has a **Commit** button that counts them. It opens every file the commit would
  take (`akm sync`), whether each was added, modified or deleted, and a message to edit,
  and says when the commit is also pushed. Environment files and secrets come first, and a
  line names them. An asset opened from a search has the same button, and so has the
  message that a document was saved. Nothing commits by itself. When nothing is left to
  commit and commits wait for `origin`, the button is **Push 1 commit**; the list of
  bundles in Settings counts them too. A push that failed says why, with **Try again** and
  Git's own text. When `origin` has newer commits, Try again merges
  them first. Nothing is ever force-pushed.

Reading and editing show a file's **Properties**: in the header and folded under it
for every kind, and in the editor as one line above the document. The line opens to
a field for each property in use and each one AKM requires; **Add property** offers
the others AKM knows for the type and takes any name of your own, and **Edit as text**
shows the whole file in one box. Changes are applied by AKM
(`documents.applyFrontmatter`), so unknown keys, quoting and the body stay as written.
A script reads as code, a task as YAML, and **Source** is the whole file. AKM checks the
text as you write: **N problems** lists its findings with their lines. Text AKM could
not read as the asset stops the save, with **Save anyway**, and the file is then shown as not indexed
with AKM's reason. Installed schedules are not changed when a task moves or is
archived: run `akm doctor scheduler sync`. Edits and copies follow AKM's write, Git
and indexing policy. Desktop keeps no backup copies of its own.

**More → Archive** archives a single-file asset at once. akm records it as an
accepted retirement, so it appears in Review and Activity and follows the same
lifecycle as an agent-proposed one: the archive is purged after the grace
period at the next improve run (git-backed bundles). There is no reason form or
approval step. You return to the results or the folder, where **Undo** reverts it,
moving the exact files back without overwriting newer work; you can also revert it
later from Review.
Memory parents carry their derived twin. Existing links, waiting changes and
installed schedules are not silently rewritten or approved. Agent-proposed
retirements still require review. Part of a skill cannot be archived; a skill moves as its folder.

### Environment files, secrets and bundle names

In **Files**, choose **Create asset** with the type **Environment file** or **Secret**, which the `env/` and `secrets/` folders choose for you, and **Continue**. Enter the file's text,
then create it. Open an existing file to **Edit** or **Delete** it, including
files not yet indexed. Env files use `.env`; secrets are files under `secrets/`.
Saving preserves existing newlines, uses private file permissions and follows
AKM's Git policy. Deletes confirm the exact path, remove its sensitive marker
and leave the index to `akm index`, as the CLI does; you return to the folder. They have no Undo; existing Git history is unchanged.
Protected-file editing creates no recovery copies or browser-storage drafts.

In **Settings → Bundles**, open the bundle, choose **Rename…**, enter
the new name and preview the impact. AKM updates its configuration, indexed
references and operational state, and reconciles its task bindings. The folder
stays in place. References inside authored files and frozen workflow plans are
reported for manual review, not silently rewritten.
