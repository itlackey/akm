// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createFixture } from "../scripts/fixture.mjs";
import { withFreePort } from "./support.mjs";

const appRoot = process.env.AKM_DESKTOP_TEST_APP_ROOT ?? fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const electron = process.env.AKM_DESKTOP_TEST_RUNTIME ?? require("electron");

/** Logs in with the login form, as a person does; returns the session cookie. */
async function login(origin, secret) {
  const response = await fetch(`${origin}/api/session`, {
    method: "POST",
    redirect: "manual",
    headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ secret }),
  });
  assert.equal(response.status, 303);
  return response.headers.get("set-cookie").split(";")[0];
}

async function launch(t, { runtime = process.execPath, electronMode = false, configure } = {}) {
  const secret = randomBytes(32).toString("hex");
  const fixture = await createFixture({ packageRoot: appRoot });
  t.after(() => fixture.cleanup());
  await configure?.(fixture);
  const child = fork(path.join(appRoot, "server/server.mjs"), [], {
    execPath: runtime,
    execArgv: [],
    env: { ...fixture.env, AKM_WEB_SECRET: secret, ...(electronMode ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  t.after(async () => {
    if (child.exitCode !== null) return;
    await new Promise((resolve) => {
      child.once("exit", resolve);
      child.send("shutdown");
    });
  });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Startup timed out: ${stderr}`)), 15000);
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exit ${code}: ${stderr}`));
    });
    child.once("message", (message) => {
      clearTimeout(timer);
      resolve(message);
    });
  });
  const cookie = await login(ready.origin, secret);
  const request = (route, body, extra = {}) =>
    fetch(`${ready.origin}/api${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Cookie: cookie,
        ...(body === undefined ? {} : { Origin: ready.origin, "Content-Type": "application/json" }),
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { ...ready, fixture, secret, cookie, request, child };
}

test("loopback session, authentication and strict write origin", async (t) => {
  const app = await launch(t);
  const denied = await fetch(`${app.origin}/api/meta`);
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).code, "UNAUTHORIZED");
  assert.equal(
    (
      await fetch(`${app.origin}/api/meta`, {
        headers: { Cookie: `akm_desktop_session_${new URL(app.origin).port}=invalid` },
      })
    ).status,
    401,
  );
  assert.equal(
    (await app.request("/documents/create-file", { name: "bad", content: "# bad" }, { Origin: "http://evil.example" }))
      .status,
    403,
  );
  assert.equal(
    (await app.request("/documents/create-file", { name: "bad", content: "# bad" }, { Origin: "" })).status,
    403,
  );
  assert.equal(
    (await app.request("/documents/create-file", { name: "bad", content: "# bad" }, { "Content-Type": "text/plain" }))
      .status,
    415,
  );
  assert.equal((await app.request("/unknown")).status, 404);
  assert.equal((await fetch(`${app.origin}/api/desktop/software`)).status, 401);
  assert.equal(
    (await app.request("/desktop/software", { action: "install-cli" }, { Origin: "http://evil.example" })).status,
    403,
  );
  assert.equal(
    (await app.request("/desktop/software", { action: "desktop-menu-install" }, { Origin: "http://evil.example" }))
      .status,
    403,
  );
  assert.equal((await app.request("/desktop/software", { action: "shell", command: "anything" })).status, 400);
  assert.equal(
    (await app.request("/desktop/software", { action: "install-plugin", harness: "unexpected" })).status,
    400,
  );
  const software = (await (await app.request("/desktop/software")).json()).data;
  assert.equal(software.host.phase, "idle", "Reading status must not invoke installers or model-backed operations");
  assert.equal(
    software.desktop.menu.supported,
    false,
    "A server without Electron must not claim it can install a menu entry",
  );
  const badHost = await new Promise((resolve, reject) => {
    const req = http.get(`${app.origin}/api/meta`, { headers: { Host: "evil.example", Cookie: app.cookie } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.once("error", reject);
  });
  assert.equal(badHost, 403);
  assert.equal((await app.request("/meta", undefined, { "x-akm-desktop-protocol": "https" })).status, 200);
  const rawAction = (body) =>
    fetch(`${app.origin}/api/feedback`, {
      method: "POST",
      headers: { Cookie: app.cookie, Origin: app.origin, "Content-Type": "application/json" },
      body,
    });
  assert.equal((await rawAction("{")).status, 400);
  assert.equal((await rawAction(" ".repeat(65_537))).status, 413);
  const page = await fetch(app.origin, { headers: { Cookie: app.cookie } });
  assert.equal(page.status, 200, "Serve the completed production build before checking its CSP");
  const csp = page.headers.get("content-security-policy");
  assert.match(csp, /script-src[^;]*'nonce-/);
  assert.doesNotMatch(csp.match(/script-src[^;]*/)[0], /unsafe-inline/);
  const desktop = await (await app.request("/desktop")).json();
  assert.equal(desktop.ok, true);
  assert.equal(typeof desktop.data.hostname, "string");
  assert.equal(typeof desktop.data.akmVersion, "string");
  assert.equal((await (await app.request("/desktop/preferences")).json()).data.theme, "system");
  assert.equal((await app.request("/desktop/preferences", { theme: "invalid" })).status, 400);
  // An unknown field is ignored (with one warning), never an error.
  assert.equal((await app.request("/desktop/preferences", { theme: "dark", unrelated: true })).status, 200);
  assert.equal((await (await app.request("/desktop/preferences")).json()).data.theme, "dark");
  assert.equal(
    JSON.parse(await readFile(path.join(app.fixture.env.XDG_CONFIG_HOME, "akm-desktop/preferences.json"), "utf8"))
      .theme,
    "dark",
  );
  // Desktop's own update channel is saved beside the theme and validated (F3).
  assert.equal((await app.request("/desktop/preferences", { updateChannel: "weekly" })).status, 400);
  assert.equal((await app.request("/desktop/preferences", { updateChannel: "prerelease" })).status, 200);
  assert.deepEqual((await (await app.request("/desktop/preferences")).json()).data, {
    theme: "dark",
    updateChannel: "prerelease",
  });
  // The channel of akm and its plugins is akm's own (F14): with none recorded and no akm checked yet, the one this
  // app's akm came from. Only a channel akm has can be chosen.
  assert.equal(software.channel, /-/.test(desktop.data.akmVersion) ? "next" : "latest");
  assert.equal((await app.request("/desktop/software", { action: "check", channel: "beta" })).status, 400);
  const configResponse = await app.request("/config");
  const configText = await configResponse.text();
  assert.ok(!configText.includes(app.secret), "The secret must never be returned by AKM config inspection");
  const config = JSON.parse(configText).data;
  assert.equal(
    config.env.find((item) => item.name === "AKM_WEB_SECRET"),
    undefined,
    "the secret is removed from the server environment",
  );
});

test("existing AKM reads, revision-safe editing, creation and non-overwriting copy", async (t) => {
  const app = await launch(t);
  const sourceRoute = `/desktop/file?ref=${encodeURIComponent(app.fixture.refs.document)}`;
  const source = (await (await app.request(sourceRoute)).json()).data;
  assert.equal(source.content, app.fixture.content);
  const saved = await app.request("/desktop/file/save", {
    ref: source.ref,
    revision: source.revision,
    content: `${source.content}\nA verified extra step.\n`,
  });
  assert.equal(saved.status, 200, await saved.text());
  const conflict = await app.request("/desktop/file/save", {
    ref: source.ref,
    revision: source.revision,
    content: "# obsolete",
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, "ASSET_CONTENT_CHANGED");
  const created = await app.request("/documents/create-file", {
    name: "created-in-test",
    type: "knowledge",
    bundle: "personal",
  });
  assert.equal(created.status, 200, await created.text());
  const copyTo = (extra = {}) => ({
    bundle: "vendor",
    from: "knowledge/vendor-backup.md",
    toBundle: "personal",
    folder: "knowledge",
    name: "vendor-copy.md",
    ...extra,
  });
  const copied = await app.request("/desktop/files/copy", copyTo());
  assert.equal(copied.status, 200, await copied.text());
  const repeat = await app.request("/desktop/files/copy", copyTo());
  assert.notEqual(repeat.status, 200);
  assert.notEqual(
    (await app.request("/desktop/files/copy", copyTo({ force: true }))).status,
    200,
    "an unknown force field is ignored; a copy never overwrites",
  );
  const vendor = await app.request(`/desktop/file?ref=${encodeURIComponent(app.fixture.refs.vendor)}`);
  assert.equal(vendor.status, 200, "the owner may read any file in a configured bundle");
  const history = await app.request(`/asset/history?ref=${encodeURIComponent(app.fixture.refs.document)}`);
  assert.equal(history.status, 200);
  assert.match(await readFile(app.fixture.documentPath, "utf8"), /verified extra step/);
  const memory = (await (await app.request(`/desktop/file?ref=${encodeURIComponent(app.fixture.refs.memory)}`)).json())
    .data;
  assert.equal(memory.type, "memory");
  const memorySaved = await app.request("/desktop/file/save", {
    ref: memory.ref,
    revision: memory.revision,
    content: `${memory.content}\nVerify the copy regularly.\n`,
  });
  assert.equal(memorySaved.status, 200, await memorySaved.text());
});

test("Electron Node child loads native SQLite and existing CLI-spawning workspace actions", async (t) => {
  const app = await launch(t, { runtime: electron, electronMode: true });
  const search = await app.request("/search?q=backup");
  assert.equal(search.status, 200, await search.text());
  // feedback executes AKM's existing argument-validated CLI subprocess.
  const action = await app.request("/feedback", { ref: app.fixture.refs.document, signal: "positive" });
  assert.equal(action.status, 200, await action.text());
  const proposals = await app.request("/proposals");
  assert.equal(proposals.status, 200, await proposals.text());
  const missing = await app.request("/proposals/nonexistent/accept", {});
  assert.equal(missing.status, 404);
});

test("a request before the app has loaded gets the 503 error shape the renderer reads", async (t) => {
  const { mkdtemp, mkdir, copyFile, writeFile, rm, symlink } = await import("node:fs/promises");
  const os = await import("node:os");
  const root = await mkdtemp(path.join(os.tmpdir(), "akm-desktop-starting-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "server"));
  await mkdir(path.join(root, "build"));
  for (const file of ["server.mjs", "shutdown.mjs"])
    await copyFile(path.join(appRoot, "server", file), path.join(root, "server", file));
  await copyFile(path.join(appRoot, "package.json"), path.join(root, "package.json"));
  // The server records the children akm-cli starts, so it loads akm-cli as the packaged app does.
  await symlink(path.join(appRoot, "node_modules"), path.join(root, "node_modules"), "junction");
  // A stand-in app that reports the listening origin, then finishes loading only when told to.
  await writeFile(
    path.join(root, "build/handler.js"),
    `process.send({ type: 'loading', origin: globalThis.__akmWeb.origin });
await new Promise(resolve => process.on('message', message => { if (message === 'load') resolve(); }));
export const handler = (req, res) => res.end('loaded');
`,
  );
  const child = fork(path.join(root, "server/server.mjs"), [], {
    execArgv: [],
    // Native mode reads no akm config.
    env: { ...process.env, HOME: root, AKM_DESKTOP_NATIVE: "1", AKM_WEB_SECRET: "s".repeat(32) },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  t.after(() => child.kill());
  const loading = await new Promise((resolve) =>
    child.on("message", (message) => {
      if (message.type === "loading") resolve(message);
    }),
  );
  const response = await fetch(`${loading.origin}/api/meta`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, code: "STARTING", error: "AKM Desktop is still starting." });
  const ready = new Promise((resolve) =>
    child.on("message", (message) => {
      if (message.type === "ready") resolve();
    }),
  );
  child.send("load");
  await ready;
  assert.equal(await (await fetch(`${loading.origin}/`)).text(), "loaded");
});

/**
 * Starts the server with the flags `argsFor(port)` gives for a free port (see `withFreePort`), then talks to its bind
 * address while claiming the configured host name.
 */
test("the channel an older AKM Desktop saved for akm and its plugins is recorded in akm once, and leaves the preferences", async (t) => {
  let preferences;
  const app = await launch(t, {
    configure: async (fixture) => {
      preferences = path.join(fixture.env.XDG_CONFIG_HOME, "akm-desktop/preferences.json");
      await mkdir(path.dirname(preferences), { recursive: true });
      await writeFile(preferences, '{"theme":"dark","updateChannel":"stable","pluginChannel":"next"}\n');
    },
  });
  const config = path.join(app.fixture.env.AKM_CONFIG_DIR, "config.json");
  const carried = async () => JSON.parse(await readFile(config, "utf8")).upgrade?.channel === "next";
  for (let tries = 0; tries < 100 && !(await carried().catch(() => false)); tries++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(await carried(), "akm's config has the channel");
  for (let tries = 0; tries < 100 && (await readFile(preferences, "utf8")).includes("pluginChannel"); tries++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await readFile(preferences, "utf8"), '{"theme":"dark","updateChannel":"stable"}\n');
  assert.equal((await (await app.request("/desktop/software")).json()).data.channel, "next");
});

test("a channel akm has recorded already is kept, and the older AKM Desktop's one leaves the preferences", async (t) => {
  let preferences;
  let config;
  const app = await launch(t, {
    configure: async (fixture) => {
      preferences = path.join(fixture.env.XDG_CONFIG_HOME, "akm-desktop/preferences.json");
      await mkdir(path.dirname(preferences), { recursive: true });
      await writeFile(preferences, '{"theme":"dark","pluginChannel":"next"}\n');
      config = path.join(fixture.env.AKM_CONFIG_DIR, "config.json");
      const saved = JSON.parse(await readFile(config, "utf8"));
      await writeFile(config, `${JSON.stringify({ ...saved, upgrade: { channel: "latest" } })}\n`);
    },
  });
  for (let tries = 0; tries < 100 && (await readFile(preferences, "utf8")).includes("pluginChannel"); tries++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await readFile(preferences, "utf8"), '{"theme":"dark"}\n');
  assert.equal(JSON.parse(await readFile(config, "utf8")).upgrade.channel, "latest");
  assert.equal((await (await app.request("/desktop/software")).json()).data.channel, "latest");
});

async function launchWith(t, argsFor) {
  const secret = randomBytes(32).toString("hex");
  const fixture = await createFixture({ packageRoot: appRoot });
  t.after(() => fixture.cleanup());
  const { port, args, ready } = await withFreePort(async (port) => {
    const args = argsFor(port);
    const child = fork(path.join(appRoot, "server/server.mjs"), args, {
      execArgv: [],
      env: { ...fixture.env, AKM_WEB_SECRET: secret },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    t.after(() => child.kill());
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const ready = await new Promise((resolve, reject) => {
      child.once("exit", (code) => reject(new Error(`Server exit ${code}: ${stderr.trim()}`)));
      child.once("message", resolve);
    });
    return { port, args, ready };
  });
  const send = (route, { host = new URL(ready.origin).host, method = "GET", headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: args.includes("--origin") ? "127.0.0.1" : new URL(ready.origin).hostname.replace(/[[\]]/g, ""),
          port: new URL(ready.origin).port,
          path: route,
          method,
          headers: { Host: host, ...headers },
        },
        (res) => {
          res.resume();
          res.once("end", () => resolve({ status: res.statusCode, headers: res.headers }));
        },
      );
      req.once("error", reject);
      req.end(body);
    });
  const bearer = { Authorization: `Bearer ${secret}` };
  /** The login form's post: a session cookie for this server. */
  const login = async () => {
    const response = await send("/api/session", {
      method: "POST",
      headers: { Origin: ready.origin, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret }).toString(),
    });
    assert.equal(response.status, 303);
    return response.headers["set-cookie"][0];
  };
  return { ready, port, secret, bearer, send, login };
}

test("a configured --origin and --host serve under that address, with every check still on", async (t) => {
  const app = await launchWith(t, (port) => [
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--origin",
    `http://akm.test:${port}`,
  ]);
  const { port } = app;
  const origin = `http://akm.test:${port}`;
  assert.deepEqual(app.ready, { type: "ready", origin });
  const setCookie = await app.login();
  assert.match(setCookie, new RegExp(`^akm_desktop_session_${port}=`));
  assert.doesNotMatch(setCookie, /Secure/);
  const cookie = setCookie.split(";")[0];
  assert.equal((await app.send("/api/desktop", { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await app.send("/api/desktop")).status, 401, "no session");
  assert.equal(
    (await app.send("/api/desktop", { host: `127.0.0.1:${port}`, headers: { Cookie: cookie } })).status,
    403,
    "a Host other than the configured origin",
  );
  const write = (originHeader) =>
    app.send("/api/feedback", {
      method: "POST",
      headers: { Cookie: cookie, Origin: originHeader, "Content-Type": "application/json", "Content-Length": "2" },
    });
  assert.equal((await write("http://evil.example")).status, 403, "a write from another origin");
  assert.notEqual((await write(origin)).status, 403, "a write from the configured origin passes the origin check");
});

test("an https origin marks the session cookie Secure", async (t) => {
  const app = await launchWith(t, (port) => ["--port", String(port), "--origin", `https://akm.test:${port}`]);
  assert.match(await app.login(), /; Secure$/);
});

// Without IPv6 a listen on `::` fails with EAFNOSUPPORT. Skip then, unless CI, which has it and must keep the coverage.
const ipv6 = await new Promise((resolve) => {
  const probe = net.createServer();
  probe.once("error", () => resolve(false));
  probe.listen(0, "::", () => probe.close(() => resolve(true)));
});

/** Runs the server with these arguments until it exits; resolves with its exit code and stderr. */
async function exitOf(args, env = {}) {
  const child = spawn(process.execPath, [path.join(appRoot, "server/server.mjs"), ...args], {
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, AKM_WEB_SECRET: "s".repeat(32), ...env },
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const [code] = await new Promise((resolve) => child.once("exit", (...exit) => resolve(exit)));
  return { code, stderr };
}

test("host spellings are normalised, and wildcard spellings need --origin", {
  skip: !ipv6 && !process.env.CI && "no IPv6",
}, async (t) => {
  const app = await launchWith(t, (port) => ["--host", "Localhost", "--port", String(port)]);
  const url = new URL(app.ready.origin);
  assert.equal(url.port, String(app.port));
  assert.ok(["127.0.0.1", "[::1]"].includes(url.hostname), url.hostname);
  assert.equal((await app.send("/api/session", { headers: app.bearer })).status, 200);
  for (const host of ["::0", "0", "0:0:0:0:0:0:0:0"]) {
    const { code, stderr } = await exitOf(["--host", host]);
    assert.notEqual(code, 0, host);
    assert.match(stderr, /--origin/, host);
  }
});

test("an --origin without http(s) exits non-zero and names the flag", async () => {
  for (const origin of ["my-server:4444", "ftp://my-server"]) {
    const { code, stderr } = await exitOf(["--origin", origin]);
    assert.notEqual(code, 0, origin);
    assert.match(stderr, /--origin must be http\(s\):\/\/host/, origin);
  }
});

test("instances on different ports use different cookie names", async (t) => {
  // Port 0: each server takes a free port itself, so no other process can take it between choosing and binding.
  const names = [];
  for (let i = 0; i < 2; i++) {
    const app = await launchWith(t, () => ["--port", "0"]);
    names.push((await app.login()).split("=")[0]);
  }
  assert.notEqual(names[0], names[1]);
});

test("a wildcard --host without --origin exits non-zero and says why", async () => {
  const { code, stderr } = await exitOf(["--host", "0.0.0.0"]);
  assert.notEqual(code, 0);
  assert.match(stderr, /--origin/);
});
