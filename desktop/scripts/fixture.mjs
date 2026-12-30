// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

/**
 * No AKM import occurs here. Apply returned env before any AKM import.
 * @param {{ runtime?: string, index?: boolean, packageRoot?: string, assetCount?: number, git?: boolean, empty?: boolean }} [options]
 * `empty` is a new user's machine: no config, no library and no index, and akm's default library location.
 */
export async function createFixture({
  runtime = process.execPath,
  index = true,
  packageRoot,
  assetCount = 0,
  git = false,
  empty = false,
} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "akm-desktop-fixture-"));
  // Allow only host runtime/display basics. Never inherit credentials, agent
  // sockets, provider endpoints, NODE_OPTIONS or the caller's AKM overrides.
  const allowed = [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "LANG",
    "LC_ALL",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
  ];
  const env = Object.fromEntries(
    allowed.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]),
  );
  // `npm run` puts this package's own programs on PATH, akm among them. Software would find that akm on "this computer"
  // and have it look for a release, so what a test sees would depend on how it was started.
  if (env.PATH)
    env.PATH = env.PATH.split(path.delimiter)
      .filter((item) => !item.endsWith(path.join("node_modules", ".bin")))
      .join(path.delimiter);
  Object.assign(env, {
    HOME: path.join(root, "home"),
    USERPROFILE: path.join(root, "home"),
    XDG_CONFIG_HOME: path.join(root, "xdg-config"),
    XDG_DATA_HOME: path.join(root, "xdg-data"),
    XDG_CACHE_HOME: path.join(root, "xdg-cache"),
    XDG_STATE_HOME: path.join(root, "xdg-state"),
    APPDATA: path.join(root, "appdata"),
    LOCALAPPDATA: path.join(root, "localappdata"),
    TMPDIR: path.join(root, "tmp"),
    TEMP: path.join(root, "tmp"),
    TMP: path.join(root, "tmp"),
    AKM_CONFIG_DIR: path.join(root, "config"),
    AKM_DATA_DIR: path.join(root, "data"),
    AKM_CACHE_DIR: path.join(root, "cache"),
    AKM_STATE_DIR: path.join(root, "state"),
    AKM_BUNDLE_DIR: path.join(root, "personal"),
    NO_PROXY: "127.0.0.1,localhost",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    ALL_PROXY: "http://127.0.0.1:1",
    NO_COLOR: "1",
    AKM_DESKTOP_UPDATES: "off",
  });
  const put = async (/** @type {string} */ relative, /** @type {string} */ content) => {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
    return file;
  };
  for (const key of [
    "HOME",
    "TMPDIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "AKM_DATA_DIR",
    "AKM_STATE_DIR",
  ])
    await mkdir(String(env[key]), { recursive: true });
  // `crontab` reads the user's table whatever HOME says, so a stub first on PATH keeps the table in the fixture: no
  // test reads or writes the host's scheduled tasks. With no table it answers as a new account does (exit 1).
  if (process.platform !== "win32") {
    const table = path.join(root, "crontab.txt");
    const crontab = await put(
      "host-stubs/crontab",
      `#!/bin/sh\ncase "$1" in -l) [ -f "${table}" ] && exec /bin/cat "${table}"; echo "no crontab for fixture" >&2; exit 1;; -) exec /bin/cat > "${table}";; esac\n`,
    );
    await chmod(crontab, 0o755);
    env.PATH = [path.dirname(crontab), env.PATH].filter(Boolean).join(path.delimiter);
  }
  const require = createRequire(packageRoot ? path.join(packageRoot, "package.json") : import.meta.url);
  const launcher = path.join(path.dirname(require.resolve("akm-cli/package.json")), "dist", "cli-node.mjs");
  const cleanup = async () => {
    // A process the server started can outlive its shutdown by a moment and write into the fixture (an akm run records
    // its usage in data/metrics.db as it exits), so removing the directory is retried rather than failing.
    if (!process.env.AKM_DESKTOP_KEEP_FIXTURES) await rm(root, { recursive: true, force: true, maxRetries: 10 });
  };
  if (empty) {
    delete env.AKM_BUNDLE_DIR;
    return { root, env, launcher, cleanup };
  }
  const bundles = Object.fromEntries(
    ["personal", "shared", "vendor"].map((name) => [
      name,
      { path: path.join(root, name), writable: name !== "vendor" },
    ]),
  );
  // A stand-in agent, so tests can queue proposals through the CLI (`akm proposal new --harness fake`) with no model:
  // it prints the reply file the test chose. Nothing else uses it.
  const fakeAgent = await put("fake-agent", '#!/bin/sh\ncat "$AKM_FIXTURE_REPLY"\n');
  await chmod(fakeAgent, 0o755);
  await put(
    "config/config.json",
    JSON.stringify(
      {
        semanticSearchMode: "off",
        defaultBundle: "personal",
        defaultWriteTarget: "personal",
        bundles,
        harnesses: { fake: { platform: "aider", bin: fakeAgent } },
      },
      null,
      2,
    ),
  );
  const content =
    "---\ntitle: Restore a laptop\ndescription: Synthetic backup and recovery checklist\n---\n# Restore a laptop\n\nVerify the checksum before restoring a backup.\n";
  const documentPath = await put("personal/knowledge/restore-laptop.md", content);
  await put(
    "personal/memories/backup-preference.md",
    "---\ntitle: Backup preference\ndescription: Synthetic durable preference for edit verification\n---\n# Backup preference\n\nKeep one verified offline copy.\n",
  );
  await put(
    "personal/commands/check-recovery.md",
    "---\ndescription: Synthetic recovery command\n---\n# Check recovery\n\nReview the recovery evidence for $ARGUMENTS before proceeding.\n",
  );
  await put(
    "personal/agents/recovery-reviewer.md",
    "---\ndescription: Synthetic recovery reviewer\nmode: subagent\n---\n# Recovery reviewer\n\nExplain which recovery checks are incomplete.\n",
  );
  await put(
    "personal/knowledge/review-example.md",
    "---\ntitle: Review example\ndescription: Synthetic desktop acceptance test guidance\n---\n# Review example\n\nOriginal review guidance retained for the rollback check. Keep the source evidence alongside proposed changes and verify it before accepting an update.\n",
  );
  await put(
    "shared/knowledge/shared-backup.md",
    "---\ntitle: Shared backup\ndescription: Synthetic shared backup checklist\n---\n# Shared backup\n\nKeep the original disk.\n",
  );
  const vendorPath = await put(
    "vendor/knowledge/vendor-backup.md",
    "---\ntitle: Vendor backup\ndescription: Synthetic read-only backup reference\n---\n# Vendor backup\n\nUse the vendor tool.\n",
  );
  await put(
    "personal/skills/backup-check/SKILL.md",
    "---\nname: backup-check\ndescription: Synthetic backup skill with helper files\n---\n# Backup check\n\nInspect [checklist](references/checklist.md).\n",
  );
  await put("personal/skills/backup-check/references/checklist.md", "# Checklist\n\n- Verify checksum\n");
  await put("personal/skills/backup-check/scripts/check.sh", '#!/bin/sh\nprintf "Synthetic only\\n"\n');
  await put(
    "personal/knowledge/untrusted.md",
    '---\ntitle: Untrusted content\ndescription: Synthetic malicious markdown test\n---\n# Untrusted\n<script>window.__akmInjected = true</script>\n<img src=x onerror="window.__akmInjected=true">\n[Unsafe](javascript:alert(1))\n',
  );
  for (let n = 0; n < assetCount; n++)
    await put(
      `personal/knowledge/reference-${String(n).padStart(3, "0")}.md`,
      `---\ntitle: Reference ${n}\ndescription: Synthetic searchable maintenance reference ${n}\ntags: [maintenance, fixture]\n---\n# Reference ${n}\n\nUse the verified maintenance procedure.\n\n## Evidence\n\nRetain the measured result for reference ${n}.\n`,
    );
  if (git) {
    const command = (/** @type {string[]} */ args) =>
      execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: env.AKM_BUNDLE_DIR, env, stdio: "pipe" });
    command(["init", "--quiet"]);
    command(["config", "user.name", "Synthetic UI test"]);
    command(["config", "user.email", "fixture@example.test"]);
    command(["add", "."]);
    command(["commit", "-qm", "Initial synthetic reference library"]);
    await writeFile(documentPath, `${content}\nA committed verification step.\n`);
    command(["add", "knowledge/restore-laptop.md"]);
    command(["commit", "-qm", "Add verified recovery step"]);
  }
  if (index)
    execFileSync(runtime, [launcher, "index", "--full", "--format", "json", "-q"], {
      env,
      timeout: 60000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  return {
    root,
    env,
    launcher,
    content,
    documentPath,
    vendorPath,
    refs: {
      document: "personal//knowledge/restore-laptop",
      memory: "personal//memories/backup-preference",
      shared: "shared//knowledge/shared-backup",
      vendor: "vendor//knowledge/vendor-backup",
      skill: "personal//skills/backup-check",
      malicious: "personal//knowledge/untrusted",
    },
    // Only the temporary directory created above; set AKM_DESKTOP_KEEP_FIXTURES=1 to keep it for diagnosis.
    cleanup,
  };
}
