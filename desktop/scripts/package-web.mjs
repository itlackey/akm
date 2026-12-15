// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Stages the web process alone as an npm package for servers and containers: the built app, `server/`, and a
// manifest that depends on the released `akm-cli`. No Electron. `--release` refuses a dirty tree or an engine that
// is not the released tarball (release-guard.mjs); then `npm publish` the printed directory.
import { execFileSync } from "node:child_process";
import { chmod, cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { releaseRefusal } from "./release-guard.mjs";

/** The published package name; the one place to change it. */
const PACKAGE_NAME = "akm-web";

const root = fileURLToPath(new URL("..", import.meta.url));
const release = process.argv.includes("--release");
const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const core = JSON.parse(await readFile(path.join(root, ".core.json"), "utf8").catch(() => "null"));
const version = JSON.parse(await readFile(path.join(root, ".core/package.json"), "utf8")).version;
const commit = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const dirty = Boolean(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim());
if (release) {
  const refusal = releaseRefusal({ dirty, core });
  if (refusal) throw new Error(refusal);
}
const stage = await mkdtemp(path.join(os.tmpdir(), "akm-web-package-"));
await cp(path.join(root, "build"), path.join(stage, "build"), { recursive: true });
await cp(path.join(root, "server"), path.join(stage, "server"), { recursive: true });
// Source maps would only add weight; the package is not debugged from its tarball.
const removeMaps = async (/** @type {string} */ dir) => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await removeMaps(file);
    else if (entry.name.endsWith(".map")) await rm(file);
  }
};
await removeMaps(path.join(stage, "build"));
// The same client as the Node adapter. Stage the shell separately so the standalone server
// never exposes a hosted entry. Keep Kit's split-bundle bootstrap here, covered by the package browser test.
const { client } = (await import(pathToFileURL(path.join(stage, "build/server/manifest.js")).href)).manifest;
const appVersion = JSON.parse(await readFile(path.join(stage, "build/client/_app/version.json"), "utf8")).version;
if (!client.start || !client.app || !appVersion) throw new Error("Expected a split AKM Web client build.");
const shell = await readFile(path.join(root, "src/app.html"), "utf8");
const start = `<script type="module">
  const frame = window.frameElement;
  const mount = frame?.src && new URL(frame.src);
  if (!mount || mount.origin !== location.origin || !mount.pathname.endsWith("/") ||
      !location.pathname.startsWith(mount.pathname) || typeof frame.akmRequest !== "function") {
    document.body.textContent = "Open AKM Web from its host application.";
  } else {
    const base = mount.pathname.slice(0, -1);
    const kit = await import(new URL(${JSON.stringify(client.start)}, mount));
    kit.init({ base, version: ${JSON.stringify(appVersion)} });
    const app = await import(new URL(${JSON.stringify(client.app)}, mount));
    await kit.start(app, document.querySelector("body > div"));
  }
</script>`;
await writeFile(
  path.join(stage, "hosted.html"),
  shell.replace("%sveltekit.head%", '<meta name="akm-hosted">').replace("%sveltekit.body%", start),
);
// Bundle the route handlers without a SvelteKit server or launcher. Resolve the same
// workspace dependency as the installed Web package.
const output = await mkdtemp(path.join(root, ".svelte-kit/operations-"));
try {
  await build({
    root,
    configFile: false,
    logLevel: "error",
    build: {
      ssr: path.join(root, "src/lib/server/operations.ts"),
      outDir: output,
      rolldownOptions: { output: { entryFileNames: "operations.js" } },
    },
  });
  const module = path.join(output, "operations.js");
  const { apiVersion, operations } = await import(pathToFileURL(module).href);
  await cp(output, stage, { recursive: true });
  await writeFile(
    path.join(stage, "catalog.js"),
    `import { createResolver } from "./server/catalog.mjs";
export const apiVersion = ${apiVersion};
export const catalog = ${JSON.stringify(operations, null, 2)};
export const resolveOperation = createResolver(catalog);
`,
  );
} finally {
  await rm(output, { recursive: true, force: true });
}
await chmod(path.join(stage, "server/server.mjs"), 0o755);
await writeFile(
  path.join(stage, "package.json"),
  `${JSON.stringify(
    {
      name: PACKAGE_NAME,
      version,
      description: "AKM's web interface for a server or container, started with akm-web.",
      license: "MPL-2.0",
      type: "module",
      repository: { type: "git", url: "git+https://github.com/itlackey/akm.git", directory: "desktop" },
      exports: { "./operations": "./operations.js", "./catalog": "./catalog.js", "./*": "./*" },
      bin: { "akm-web": "server/server.mjs" },
      dependencies: { "akm-cli": version, "jsonc-parser": manifest.dependencies["jsonc-parser"] },
      engines: { node: manifest.engines.node },
    },
    null,
    2,
  )}\n`,
);
await writeFile(
  path.join(stage, "build-info.json"),
  `${JSON.stringify({ commit: commit + (dirty ? "-dirty" : "") })}\n`,
);
await cp(path.join(root, "THIRD_PARTY.md"), path.join(stage, "THIRD_PARTY.md"));
await cp(path.join(root, "../LICENSE"), path.join(stage, "LICENSE"));
await writeFile(
  path.join(stage, "README.md"),
  `# ${PACKAGE_NAME}

AKM's web interface for a server or container. It manages the library of the user that runs it.

\`\`\`sh
npm install -g ${PACKAGE_NAME}
export AKM_WEB_SECRET="$(openssl rand -hex 32)"
akm-web --host 0.0.0.0 --port 4444 --origin http://my-server:4444
\`\`\`

It needs one secret of at least 32 characters and does not start without it. Give it in \`AKM_WEB_SECRET\`, or name it
in the akm config as \`experimental.web.secret\` (a reference such as \`$NAME\`, never the value). When it is ready it
prints one JSON line, \`{"type":"ready","origin":"…"}\`, which carries no credential.

For a same-origin iframe using a host request function, serve \`hosted.html\` and the matching
\`build/client/_app/\` assets as described in the [hosted client guide](https://github.com/itlackey/akm/blob/main/desktop/docs/hosted-client.md).
Trusted hosts can use \`akm-web/catalog\` for routing and \`akm-web/operations\` for in-process owner access.
Keep the server files private.

There are three ways in:

- Open the origin in a browser and type the secret into the login form.
- A program sends \`Authorization: Bearer <secret>\` on each request.
- A program that holds the secret asks \`POST /api/session/link\` for a one-time login link and hands it to a browser.

Anyone who gets in can edit the library's files, reveal its secrets and install host tools, and over plain HTTP the
secret is not encrypted: use a private network, or a TLS proxy. For the other settings, running behind a proxy and
showing the UI inside another app, see https://github.com/itlackey/akm/blob/main/desktop/README.md#run-it-on-a-server.
`,
);
console.log(JSON.stringify({ name: PACKAGE_NAME, version, stage }));
