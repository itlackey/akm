// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { activity } from "akm-cli/workspace";
import { HostTools, hostEnvironment, runHost, summarizeUpgrade } from "../src/lib/server/features/host-tools.ts";
import { planIsFor, planText } from "../src/lib/upgrade-outcome.ts";

const temporary = [];
after(() => Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true }))));
// The channel akm follows is read from, and recorded in, akm's config: each fixture has its own, never this computer's.
const akmDirs = {
  XDG_CONFIG_HOME: ".config",
  XDG_CACHE_HOME: ".cache",
  XDG_DATA_HOME: ".data",
  XDG_STATE_HOME: ".state",
};
/** Points akm's own directories (config, and the cache its config backups go to) under `home`. */
const akmHome = (home) => {
  for (const [key, dir] of Object.entries(akmDirs)) process.env[key] = path.join(home, dir);
};
for (const key of Object.keys(process.env)) if (/^AKM_.*_(DIR|FILE)$/.test(key)) delete process.env[key];
temporary.push(await mkdtemp(path.join(os.tmpdir(), "akm-host-config-")));
akmHome(temporary[0]);

test("host environment finds conventional user tools without running profiles or leaking desktop/launcher state", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "akm-host-env-"));
  temporary.push(home);
  await mkdir(path.join(home, ".nvm/versions/node/v24.18.0"), { recursive: true });
  const env = await hostEnvironment(
    {
      PATH: "/usr/bin:.:relative",
      NODE_OPTIONS: "secret",
      AKM_LAUNCHER_NODE: "/bundled/electron",
      ELECTRON_RUN_AS_NODE: "1",
      AKM_WEB_SECRET: "secret",
      AKM_CONFIG_DIR: "/test-config",
    },
    home,
  );
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.AKM_LAUNCHER_NODE, undefined);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.AKM_WEB_SECRET, undefined);
  assert.equal(env.AKM_CONFIG_DIR, "/test-config");
  assert.ok(env.PATH.includes(path.join(home, ".local/bin")));
  assert.ok(env.PATH.includes(path.join(home, ".nvm/versions/node/v24.18.0/bin")));
  assert.ok(!env.PATH.split(":").includes("."));
});

async function hostFixture({
  absent = false,
  failure = false,
  desktopVersion,
  bun = true,
  platform = "linux",
  opencodeVersion = "1.18.34",
  installerVersion,
  latestVersion = "0.10.261105",
  checkFails = false,
  cliVersion = "0.10.261104",
  upgradeResult,
  marketplace = false,
  extra,
} = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), "akm-host-test-"));
  temporary.push(home);
  const calls = [],
    installerUrls = [],
    installed = new Set(),
    configured = new Set(marketplace ? ["claude", "codex"] : []);
  let cli = !absent;
  let hasBun = bun;
  const env = {
    HOME: home,
    PATH: "/fixture/bin",
    XDG_CONFIG_HOME: path.join(home, ".config"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
  };
  akmHome(home);
  const manager = new HostTools({
    home,
    env,
    platform,
    desktopVersion,
    find: async (name) =>
      (name === "akm" && !cli) || (name === "bun" && !hasBun) ? undefined : `/fixture/bin/${name}`,
    fetcher: async (url) => {
      installerUrls.push(url);
      const first = url.endsWith(".ps1") ? "#Requires -Version 5.1" : "#!/usr/bin/env bash";
      return { ok: true, text: async () => `${first}\n# fixture; never executed\n` };
    },
    run: async (file, args, options) => {
      assert.equal(options.home, home);
      assert.equal(options.env.AKM_LAUNCHER_NODE, undefined);
      calls.push({ file, args, installDir: options.env.AKM_INSTALL_DIR });
      const name = path.basename(file);
      if (args[0] === "--version") return name === "opencode" ? opencodeVersion : cliVersion;
      if (name === "akm") {
        if (checkFails && args.includes("--check")) throw new Error("offline");
        if (extra) {
          const reply = extra(args);
          if (reply !== undefined) return reply;
        }
        if (upgradeResult && !args.includes("--check")) {
          cliVersion = upgradeResult.after ?? cliVersion;
          if (upgradeResult.exit)
            throw Object.assign(new Error("Command failed: akm upgrade"), {
              code: 1,
              stdout: JSON.stringify(upgradeResult.body),
              stderr: "",
            });
          return JSON.stringify(upgradeResult.body);
        }
        if (failure && !args.includes("--check"))
          throw Object.assign(new Error("Command failed: akm upgrade"), {
            code: 1,
            stderr: `${"x".repeat(900)}CAUSE-SENTINEL\n`,
          });
        return JSON.stringify({
          currentVersion: cliVersion,
          latestVersion,
          updateAvailable: true,
          currentChannel: cliVersion.includes("-") ? "next" : "latest",
          plugins: [],
          migration: { status: "current" },
        });
      }
      if (name === "bash" || name === "powershell.exe") {
        cli = true;
        // The installers take the release tag as their only argument; with none they install the latest.
        cliVersion = installerVersion ?? args.find((arg) => /^v\d/.test(arg))?.slice(1) ?? "0.10.261105";
        return "installed";
      }
      if (args.slice(0, 2).join(" ") === "plugin list")
        return JSON.stringify(
          name === "codex"
            ? { installed: installed.has(name) ? [{ pluginId: "akm@akm-plugins", version: "0.10.261105" }] : [] }
            : installed.has(name)
              ? [{ id: "akm@akm-plugins", version: "0.10.261105", scope: "user" }]
              : [],
        );
      if (args.slice(0, 3).join(" ") === "plugin marketplace list")
        return JSON.stringify(
          name === "codex"
            ? { marketplaces: configured.has(name) ? [{ name: "akm-plugins" }] : [] }
            : configured.has(name)
              ? [{ name: "akm-plugins" }]
              : [],
        );
      if (args.slice(0, 3).join(" ") === "plugin marketplace add") {
        configured.add(name);
        return "{}";
      }
      if (name === "opencode") {
        const configDir = path.join(home, ".config/opencode");
        await mkdir(configDir, { recursive: true });
        let config = {};
        try {
          config = JSON.parse(await readFile(path.join(configDir, "opencode.json"), "utf8"));
        } catch {}
        const v2 = opencodeVersion.startsWith("2.");
        config[v2 ? "plugins" : "plugin"] = [args[v2 ? 2 : 1]];
        await writeFile(path.join(configDir, "opencode.json"), JSON.stringify(config));
      } else installed.add(name);
      return "{}";
    },
  });
  return { manager, home, calls, installed, configured, installerUrls, installBun: () => (hasBun = true) };
}

const UPGRADED = {
  after: "0.10.261105",
  body: { currentVersion: "0.10.261104", newVersion: "0.10.261105", upgraded: true, plugins: [] },
};

test("host checks are read-only and upgrades invoke the existing CLI, not the bundled engine", async () => {
  const f = await hostFixture({ upgradeResult: UPGRADED });
  f.manager.start("check");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().upgrade.updateAvailable, true);
  assert.ok(
    f.calls.every(
      (call) => call.args.includes("--version") || call.args.includes("--check") || call.args.includes("list"),
    ),
  );
  f.calls.length = 0;
  f.manager.start("upgrade-cli");
  assert.throws(() => f.manager.start("install-cli"), /already running/);
  await f.manager.pending;
  assert.ok(
    f.calls.some(
      (call) => call.file === "/fixture/bin/akm" && call.args.join(" ") === "upgrade --channel latest --format json",
    ),
  );
  assert.ok(!f.calls.some((call) => call.args.includes("--allow-downgrade") || call.args.includes("--next")));
  assert.equal(f.manager.snapshot().receipt, "akm is updated to 0.10.261105.");
  assert.deepEqual(
    summarizeUpgrade({ latestVersion: "1.0.0", credentials: "secret", migration: { files: ["private"] } }),
    { latestVersion: "1.0.0" },
  );
  // Which plugin follows which channel, what the run did or would do with it, and its message are kept; the entries'
  // backups are not.
  assert.deepEqual(
    summarizeUpgrade({
      plugins: [
        { harness: "claude-code", channel: "latest", outcome: "pending", from: "0.10.1", to: "0.10.2", backups: ["x"] },
        { harness: "codex", outcome: "skipped" },
      ],
    }),
    {
      plugins: [
        { harness: "claude-code", channel: "latest", outcome: "pending", from: "0.10.1", to: "0.10.2" },
        { harness: "codex", outcome: "skipped" },
      ],
    },
  );
  // A skipped plugin keeps its reason, so Desktop says why the run left it alone.
  assert.deepEqual(
    summarizeUpgrade({ plugins: [{ harness: "opencode", outcome: "skipped", message: "config names @next" }] }).plugins,
    [{ harness: "opencode", outcome: "skipped", reason: "config names @next" }],
  );
});

test("each entry of akm's plan reads in words from akm's fields alone: the plan, the stays, the not-checked and the deferred", () => {
  const { plugins } = summarizeUpgrade({
    plugins: [
      {
        harness: "claude-code",
        outcome: "pending",
        channel: "latest",
        targetChannel: "next",
        from: "0.10.261130",
        to: "0.10.261131-beta",
        message: "would configure channel latest → next",
      },
      {
        harness: "codex",
        outcome: "current",
        channel: "next",
        from: "0.10.261131-beta",
        to: "0.10.261131-beta",
        // What akm 0.10.261214 sends for a plugin it leaves alone: its own log of the run, not a reason.
        message:
          "codex stays at 0.10.261131-beta; next has nothing newer; engine skew: akm@akm-plugins (Codex): installed 0.10.261131-beta (next channel) — newest release was not probed — bundles akm-cli 0.10.261130, older than the running CLI 0.10.261131; both share the same databases",
      },
      { harness: "opencode", outcome: "deferred", channel: "latest", message: "OpenCode is running" },
      { harness: "opencode-v2", outcome: "unknown", channel: "next" },
      { harness: "codex", outcome: "unknown", channel: "latest", message: "the newest release could not be read" },
      // The channel asked for holds the build the plugin has: only the channel changes.
      { harness: "claude-code", outcome: "pending", channel: "latest", from: "0.10.261130", to: "0.10.261130" },
    ],
  });
  assert.deepEqual(plugins.map(planText), [
    "Update installs 0.10.261131-beta.",
    "Up to date.",
    "Waiting. Close the agent, then update again.",
    "Could not check for a newer release. Check for updates again.",
    "Could not check for a newer release. Check for updates again.",
    "Update changes its release channel.",
  ]);
  // A plugin akm leaves alone says what to do about it, in akm's words; one it could not update says where to look.
  assert.equal(
    planText({
      harness: "codex",
      outcome: "skipped",
      reason:
        "the akm-plugins marketplace does not come from Git, so it has no release channels; `akm upgrade` with no channel updates the plugin from its source",
    }),
    "Left as it is: the akm-plugins marketplace does not come from Git, so it has no release channels; `akm upgrade` with no channel updates the plugin from its source.",
  );
  assert.equal(
    planText({ harness: "codex", outcome: "failed", reason: "`codex plugin marketplace upgrade` failed: boom" }),
    "akm could not check it. Run akm upgrade --check in a terminal to see why.",
  );
});

test("missing CLI uses official user-local installer and verifies the result", async () => {
  // A development run (unstamped 0.0.0) has no release of its own and takes the latest installer.
  const f = await hostFixture({ absent: true, desktopVersion: "0.0.0" });
  f.manager.start("install-cli");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().error, undefined);
  assert.equal(f.manager.snapshot().cli.runnable, true);
  assert.match(f.manager.snapshot().receipt, /installed in ~\/.local\/bin/);
  assert.equal(f.calls.filter((call) => call.file === "/bin/bash").length, 1);
  f.manager.start("install-cli");
  await f.manager.pending;
  assert.match(
    f.manager.snapshot().error,
    /was installed another way, such as by a package manager\. Update it the same way/,
  );
  assert.deepEqual(f.installerUrls, ["https://github.com/itlackey/akm/releases/latest/download/install.sh"]);
});

test("the installer comes from Desktop's own release, so the host CLI starts equal to the engine", async () => {
  const f = await hostFixture({ absent: true, desktopVersion: "0.10.261105-beta" });
  f.manager.start("install-cli");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().error, undefined);
  assert.deepEqual(f.installerUrls, ["https://github.com/itlackey/akm/releases/download/v0.10.261105-beta/install.sh"]);
});

test("on Windows the CLI installs through install.ps1 of Desktop's release, into %LOCALAPPDATA%\\akm", async () => {
  const f = await hostFixture({ absent: true, desktopVersion: "0.10.261105", platform: "win32" });
  assert.equal(f.manager.snapshot().cliDirectory, "%LOCALAPPDATA%\\akm");
  f.manager.start("install-cli");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().error, undefined);
  assert.deepEqual(f.installerUrls, ["https://github.com/itlackey/akm/releases/download/v0.10.261105/install.ps1"]);
  const [install] = f.calls.filter((call) => call.file === "powershell.exe");
  assert.deepEqual(install.args.slice(0, 5), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
  assert.equal(path.basename(install.args[5]), "install.ps1");
  assert.equal(install.args[6], "v0.10.261105", "the script takes the release tag as its argument");
  assert.equal(install.installDir, path.join(f.home, "AppData", "Local", "akm"));
  assert.ok(!f.calls.some((call) => call.file === "/bin/bash"));
  assert.match(f.manager.snapshot().receipt, /installed in %LOCALAPPDATA%\\akm/);
  const env = await hostEnvironment({ PATH: "", LOCALAPPDATA: "/la" }, f.home, "win32");
  assert.ok(env.PATH.split(path.delimiter).includes(path.join("/la", "akm")), "Desktop finds what it installed");
});

test("all three harnesses use standard native installation commands and verify afterward", async () => {
  const f = await hostFixture();
  for (const id of ["claude", "codex", "opencode"]) {
    f.manager.start("install-plugin", id, "next");
    await f.manager.pending;
    assert.equal(f.manager.snapshot().error, undefined, id);
    assert.ok(
      ["installed", "configured"].includes(f.manager.snapshot().harnesses.find((item) => item.id === id).plugin.state),
    );
  }
  const commands = f.calls.map((call) => [path.basename(call.file), ...call.args].join(" "));
  assert.ok(commands.includes("claude plugin marketplace add itlackey/akm-plugins@next"));
  assert.ok(commands.includes("claude plugin install akm@akm-plugins --scope user"));
  assert.ok(commands.includes("codex plugin marketplace add itlackey/akm-plugins --ref next"));
  assert.ok(commands.includes("codex plugin add akm@akm-plugins"));
  assert.ok(commands.includes("opencode plugin akm-opencode@next --global"));
  assert.ok(!commands.some((command) => /trust|approve|--force/.test(command)));
  const count = commands.length;
  f.manager.start("install-plugin", "codex");
  await f.manager.pending;
  assert.match(f.manager.snapshot().error, /Nothing was changed\. The plugin is already there/);
  assert.ok(
    f.calls
      .slice(count)
      .every((call) => call.args.includes("--version") || call.args.includes("list") || call.args.includes("--check")),
  );
});

// OpenCode 2 is the same `opencode` program; its major picks the v2 plugin and there is no separate row for it (F2).
test("OpenCode 2 is detected by its version on the one OpenCode row and takes the v2 plugin", async () => {
  const f = await hostFixture({ opencodeVersion: "2.1.4" });
  f.manager.start("check");
  await f.manager.pending;
  assert.deepEqual(
    f.manager.snapshot().harnesses.map((item) => item.id),
    ["claude", "codex", "opencode"],
  );
  const opencode = f.manager.snapshot().harnesses.find((item) => item.id === "opencode");
  assert.equal(opencode.major, 2);
  assert.equal(opencode.plugin.state, "missing");
  f.manager.start("install-plugin", "opencode", "next");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().error, undefined);
  const commands = f.calls.map((call) => [path.basename(call.file), ...call.args].join(" "));
  assert.ok(commands.includes("opencode plugin add akm-opencode-v2@next"));
  const after = f.manager.snapshot().harnesses.find((item) => item.id === "opencode").plugin;
  assert.deepEqual([after.state, after.spec, after.note], ["configured", "akm-opencode-v2@next", undefined]);
});

test("Claude and Codex plugins need Bun, which Desktop shows the official command for and re-detects but never runs", async () => {
  const f = await hostFixture({ bun: false });
  f.manager.start("check");
  await f.manager.pending;
  assert.deepEqual(f.manager.snapshot().bun, {
    id: "bun",
    installed: false,
    installCommand: "curl -fsSL https://bun.sh/install | bash",
  });
  for (const id of ["claude", "codex"]) {
    f.manager.start("install-plugin", id);
    await f.manager.pending;
    assert.match(f.manager.snapshot().error, /Install Bun first/, id);
  }
  // OpenCode installs its own copy of akm and has no Bun hooks, so it is not held back.
  f.manager.start("install-plugin", "opencode");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().error, undefined);
  assert.ok(!f.calls.some((call) => call.args.includes("marketplace")));
  // The person installs Bun and rechecks; the same action then goes through.
  f.installBun();
  f.manager.start("check");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().bun.installed, true);
  f.manager.start("install-plugin", "claude");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().error, undefined);
  assert.ok(!f.calls.some((call) => path.basename(call.file) === "bash" || /bun\.sh/.test(call.args.join(" "))));
});

test("Bun's install command follows the platform", async () => {
  const { bunInstallCommand } = await import("../src/lib/server/features/host-tools.ts");
  assert.match(bunInstallCommand("win32"), /^powershell .*bun\.sh\/install\.ps1/);
  assert.equal(bunInstallCommand("darwin"), bunInstallCommand("linux"));
});

test("a failed native command is not reported as success; its cause is bounded detail, not the user-facing message", async () => {
  const f = await hostFixture({ failure: true });
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().receipt, undefined);
  const snapshot = f.manager.snapshot();
  assert.match(snapshot.error, /did not complete/);
  assert.ok(!snapshot.error.includes("CAUSE-SENTINEL"), "the message for the person stays generic");
  assert.match(snapshot.errorDetail, /Command failed: akm upgrade/);
  assert.match(snapshot.errorDetail, /CAUSE-SENTINEL/, "the end of stderr is the cause");
  assert.ok(snapshot.errorDetail.length <= 1000, "detail is bounded");
  assert.throws(() => f.manager.start("shell", "rm"), /Invalid/);
  assert.throws(() => f.manager.start("install-plugin", "other"), /Invalid/);
});

test("both installers are told Desktop's exact release tag and the installed version is verified (#1609-1)", async () => {
  for (const platform of ["linux", "win32"]) {
    const f = await hostFixture({ absent: true, desktopVersion: "0.11.261201-beta.1", platform });
    f.manager.start("install-cli");
    await f.manager.pending;
    const installer = f.calls.find((call) => call.file === (platform === "win32" ? "powershell.exe" : "/bin/bash"));
    assert.equal(installer.args.at(-1), "v0.11.261201-beta.1", platform);
    assert.equal(f.manager.snapshot().error, undefined, platform);
    assert.equal(f.manager.snapshot().cli.version, "0.11.261201-beta.1");
  }
  // An installer that put another version in place is not a success.
  const wrong = await hostFixture({
    absent: true,
    desktopVersion: "0.11.261201-beta.1",
    installerVersion: "0.10.261117",
  });
  wrong.manager.start("install-cli");
  await wrong.manager.pending;
  assert.match(wrong.manager.snapshot().error, /0\.10\.261117 in place, not the 0\.11\.261201-beta\.1/);
  assert.equal(wrong.manager.snapshot().receipt, undefined);
});

test("the CLI upgrade asks akm for its target right before it runs and refuses one Desktop cannot read (#1609-3)", async () => {
  const checkUpgrade = (plan) => activity.hostVersion(plan).upgrade;
  // No earlier check and no cache: the guard's own check runs first, then the upgrade.
  const ok = await hostFixture({ latestVersion: "0.10.261105" });
  ok.manager.start("upgrade-cli", undefined, undefined, { checkUpgrade });
  await ok.manager.pending;
  const order = ok.calls.filter((call) => call.args[0] === "upgrade").map((call) => call.args.join(" "));
  assert.deepEqual(order.slice(0, 2), [
    "upgrade --check --channel latest --format json",
    "upgrade --channel latest --format json",
  ]);
  assert.equal(ok.manager.snapshot().error, undefined);
  // The target appeared since the last check: refused, and the mutating command never ran.
  const newer = await hostFixture({ latestVersion: "999.0.0" });
  newer.manager.start("upgrade-cli", undefined, undefined, { checkUpgrade });
  await newer.manager.pending;
  assert.match(newer.manager.snapshot().error, /Update AKM Desktop first/);
  assert.ok(!newer.calls.some((call) => call.args.join(" ") === "upgrade --channel latest --format json"));
  // The check itself failed: unverifiable, so refused with guidance and nothing changed.
  const offline = await hostFixture({ checkFails: true });
  offline.manager.start("upgrade-cli", undefined, "latest", { checkUpgrade });
  await offline.manager.pending;
  assert.match(offline.manager.snapshot().error, /^Nothing was changed/);
  assert.ok(!offline.calls.some((call) => call.args.join(" ") === "upgrade --channel latest --format json"));
  // A target that is not a version cannot be verified either.
  const odd = await hostFixture({ latestVersion: "soon" });
  odd.manager.start("upgrade-cli", undefined, undefined, { checkUpgrade });
  await odd.manager.pending;
  assert.match(odd.manager.snapshot().error, /could not be verified/);
  // The CLI is already on a release past the engine and stays: only plugins would change, so nothing is held.
  const there = await hostFixture({
    extra: (args) =>
      args.includes("--check")
        ? JSON.stringify({
            currentVersion: "999.0.0",
            latestVersion: "999.0.0",
            updateAvailable: false,
            currentChannel: "latest",
            plugins: [],
            migration: { status: "current" },
          })
        : undefined,
  });
  there.manager.start("upgrade-cli", undefined, undefined, { checkUpgrade });
  await there.manager.pending;
  assert.equal(there.manager.snapshot().error, undefined);
  assert.ok(there.calls.some((call) => call.args.join(" ") === "upgrade --channel latest --format json"));
});

test("a nonzero upgrade says what did not finish, and the page's plan is a fresh check with the version installed now (#1609-6)", async () => {
  const f = await hostFixture({
    upgradeResult: {
      exit: true,
      after: "0.10.261105",
      body: {
        currentVersion: "0.10.261104",
        upgraded: true,
        migration: { status: "blocked", files: ["/home/secret/index.db"], credentials: "TOKEN-SENTINEL" },
        plugins: [
          { harness: "opencode", outcome: "failed", message: "line one\nnpm ERR", backups: ["/home/secret/x.bak"] },
        ],
      },
    },
  });
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  const snapshot = f.manager.snapshot();
  // Each step that failed is named, and akm's own reason for the plugin is the detail under it.
  assert.equal(
    snapshot.error,
    "The update did not finish: the migration blocked, the OpenCode plugin could not be updated. The versions shown are the ones installed now. Run akm upgrade in a terminal to see more.",
  );
  assert.equal(snapshot.errorDetail, "OpenCode: line one npm ERR");
  assert.equal(snapshot.cli.version, "0.10.261105", "inventory is refreshed after the partial change");
  // The plan is what akm answers after the update, never the update's own result: Update can be verified and tried again.
  assert.deepEqual(upgradeCalls(f).slice(-2), [
    "upgrade --channel latest --format json",
    "upgrade --check --channel latest --format json",
  ]);
  assert.equal(typeof snapshot.upgrade.latestVersion, "string");
  assert.notEqual(snapshot.upgrade.migration, "blocked");
  assert.equal(snapshot.receipt, undefined);
  const shown = JSON.stringify(snapshot);
  assert.ok(!shown.includes("TOKEN-SENTINEL") && !shown.includes("/home/secret"), "no raw payloads");
});

test("a plugin akm could not update is named with akm's reason, and no terminal command is offered for it", async () => {
  const install = "`claude plugin install akm@akm-plugins --scope user`";
  const reason = `${install} failed: boom. Claude Code removed the plugin for the switch and it is not back as it was; run ${install}`;
  const f = await hostFixture({
    upgradeResult: {
      exit: true,
      body: {
        currentVersion: "0.10.261104",
        newVersion: "0.10.261104",
        upgraded: false,
        targetChannel: "next",
        channelNotRecorded: "Failed to parse config JSON at /home/person/.config/akm/config.json",
        migration: { status: "current" },
        plugins: [
          { harness: "claude-code", outcome: "failed", targetChannel: "next", message: reason },
          {
            harness: "opencode-v2",
            outcome: "failed",
            message: "`opencode plugin update akm-opencode-v2` failed: boom",
          },
          { harness: "codex", outcome: "updated", channel: "next" },
        ],
      },
    },
  });
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  const snapshot = f.manager.snapshot();
  assert.equal(
    snapshot.error,
    "The update did not finish: akm could not save the release channel, the Claude Code plugin could not be updated, the OpenCode 2 plugin could not be updated. The versions shown are the ones installed now.",
  );
  assert.equal(
    snapshot.errorDetail,
    [
      "Failed to parse config JSON at /home/person/.config/akm/config.json",
      `Claude Code: ${reason}`,
      "OpenCode 2: `opencode plugin update akm-opencode-v2` failed: boom",
    ].join("\n"),
  );
});

test("the channel of akm and its plugins is akm's own: akm is asked for the one it follows, and a choice is recorded in akm's config", async () => {
  // With none recorded: the one the installed akm came from.
  const f = await hostFixture();
  f.manager.start("check");
  await f.manager.pending;
  assert.equal(upgradeCalls(f).at(-1), "upgrade --check --channel latest --format json");
  const prerelease = await hostFixture({ cliVersion: "0.10.261105-beta.1" });
  prerelease.manager.start("check");
  await prerelease.manager.pending;
  assert.equal(upgradeCalls(prerelease).at(-1), "upgrade --check --channel next --format json");
  // A choice is recorded before the check, so the check and every later action ask akm for it.
  const chosen = await hostFixture();
  const config = path.join(chosen.home, ".config", "akm", "config.json");
  chosen.manager.start("check", undefined, "next");
  await chosen.manager.pending;
  assert.equal(JSON.parse(await readFile(config, "utf8")).upgrade.channel, "next");
  assert.equal(upgradeCalls(chosen).at(-1), "upgrade --check --channel next --format json");
  chosen.manager.start("upgrade-cli");
  await chosen.manager.pending;
  assert.ok(upgradeCalls(chosen).includes("upgrade --channel next --format json"));
  // A config akm cannot load cannot take the choice: nothing is started, and the reason names the file.
  await writeFile(config, "{ not json");
  assert.throws(
    () => chosen.manager.start("check", undefined, "latest"),
    /^Error: The channel was not saved\. Failed to parse config JSON at .*config\.json/,
  );
  assert.equal(chosen.manager.pending, undefined);
});

test("a nonzero upgrade with no failed step says a plugin was not updated, and leaves the reason to its row", async () => {
  const f = await hostFixture({
    upgradeResult: {
      exit: true,
      body: {
        currentVersion: "0.10.261104",
        newVersion: "0.10.261104",
        upgraded: false,
        message: "akm v0.10.261104 is already the latest version",
        migration: { status: "current" },
        plugins: [
          { harness: "claude-code", outcome: "current", channel: "next" },
          { harness: "opencode", outcome: "deferred", channel: "next", message: "OpenCode is running" },
        ],
      },
    },
  });
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  const snapshot = f.manager.snapshot();
  assert.equal(snapshot.error, "The update did not finish: a plugin was not updated. Its row says what to do.");
  assert.equal(upgradeCalls(f).at(-1), "upgrade --check --channel latest --format json");
});

test("a nonzero upgrade that reports nothing unfinished says akm gave no reason", async () => {
  const f = await hostFixture({
    upgradeResult: { exit: true, body: { currentVersion: "0.10.261104", upgraded: true, plugins: [] } },
  });
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  assert.match(f.manager.snapshot().error, /did not finish, and akm gave no reason/);
});

test("a plugin akm deferred is in the plan after the update, from the check that follows (#1609-7)", async () => {
  // akm defers the plugin of a running agent in the update and in the check after it.
  const body = {
    currentVersion: "0.10.261104",
    latestVersion: "0.10.261104",
    updateAvailable: false,
    plugins: [{ harness: "opencode", outcome: "deferred", message: "OpenCode is running", backups: ["/secret"] }],
  };
  const f = await hostFixture({ extra: (args) => (args[0] === "upgrade" ? JSON.stringify(body) : undefined) });
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  let snapshot = f.manager.snapshot();
  assert.deepEqual(snapshot.upgrade.plugins, [{ harness: "opencode", outcome: "deferred" }]);
  assert.equal(snapshot.receipt, undefined, "akm stayed where it was, so nothing is said of it");
  // The follow-up check fails after the action went through: a partial outcome, the receipt stays.
  const g = await hostFixture({
    upgradeResult: UPGRADED,
    extra: (args) => {
      if (args.includes("--check") && g.after) throw new Error("offline");
      if (args[0] === "upgrade" && !args.includes("--check")) g.after = true;
      return undefined;
    },
  });
  g.manager.start("upgrade-cli");
  await g.manager.pending;
  snapshot = g.manager.snapshot();
  assert.equal(snapshot.receipt, "akm is updated to 0.10.261105.");
  assert.match(snapshot.error, /change was made, but the check after it failed/);
  // The plan made before the update is not left on the page as if it still held.
  assert.equal(snapshot.upgrade, undefined);
});

test("a timed-out parent and its descendants are ended, and no overlapping retry starts until a check (#1609-9)", async (t) => {
  if (process.platform === "win32") return t.skip("process groups are POSIX");
  const dir = await mkdtemp(path.join(os.tmpdir(), "akm-descendant-"));
  temporary.push(dir);
  const marker = path.join(dir, "child-ran");
  // A parent that starts a child which would write the marker after the parent's timeout.
  await assert.rejects(
    runHost("/bin/sh", ["-c", `(sleep 1; echo ran > "${marker}") & sleep 5`], {
      env: process.env,
      home: dir,
      timeout: 200,
    }),
    (error) => error.killed === true && error.code === "ETIMEDOUT",
  );
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await assert.rejects(readFile(marker), { code: "ENOENT" }, "the descendant was ended with its parent");

  let hang = true;
  const f = await hostFixture({
    extra: (args) => {
      if (hang && args[0] === "upgrade" && !args.includes("--check"))
        throw Object.assign(new Error("timed out"), { killed: true, code: "ETIMEDOUT" });
      return undefined;
    },
  });
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  assert.match(f.manager.snapshot().error, /timed out/);
  assert.equal(f.manager.snapshot().unsettled, "upgrade-cli");
  hang = false;
  assert.throws(() => f.manager.start("upgrade-cli"), /may still be running/);
  assert.throws(() => f.manager.start("install-cli"), /may still be running/);
  f.manager.start("check");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().unsettled, undefined);
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().error, undefined);
});

test("a prerelease choice is not silently dropped when akm-plugins already exists; consent installs from it as it is (#1609-5)", async () => {
  const f = await hostFixture({ marketplace: true });
  f.manager.start("install-plugin", "claude", "next");
  await f.manager.pending;
  const stopped = f.manager.snapshot();
  assert.match(stopped.error, /already set up and keeps its own release channel/);
  assert.equal(stopped.consent, "claude");
  assert.ok(!f.calls.some((call) => call.args.includes("install") || call.args.includes("add")), "nothing was changed");
  f.manager.start("install-plugin", "claude", "next", { consent: true });
  await f.manager.pending;
  const done = f.manager.snapshot();
  assert.equal(done.error, undefined);
  assert.equal(done.consent, undefined);
  assert.match(done.receipt, /existing akm-plugins marketplace was kept; its channel was not changed/);
  assert.ok(!f.calls.some((call) => call.args.slice(0, 3).join(" ") === "plugin marketplace add"));
  // Stable on an existing marketplace needs no question, and a missing marketplace is added on the chosen channel.
  const stable = await hostFixture({ marketplace: true });
  stable.manager.start("install-plugin", "codex", "latest");
  await stable.manager.pending;
  assert.equal(stable.manager.snapshot().error, undefined);
  const fresh = await hostFixture();
  fresh.manager.start("install-plugin", "claude", "next");
  await fresh.manager.pending;
  assert.ok(fresh.calls.some((call) => call.args.includes("itlackey/akm-plugins@next")));
});

const upgradeCalls = (f) => f.calls.filter((call) => call.args[0] === "upgrade").map((call) => call.args.join(" "));

test("Check and Update ask akm for the channel the page shows: the saved one, else the one the installed akm follows", async () => {
  for (const [channel, flag, cliVersion] of [
    [undefined, " --channel latest", "0.10.261104"],
    [undefined, " --channel next", "0.10.261104-beta.1"],
    ["latest", " --channel latest", "0.10.261104-beta.1"],
    ["next", " --channel next", "0.10.261104"],
  ]) {
    const f = await hostFixture({ cliVersion });
    f.manager.start("check", undefined, channel);
    await f.manager.pending;
    f.manager.start("upgrade-cli", undefined, channel);
    await f.manager.pending;
    assert.deepEqual(upgradeCalls(f), [
      `upgrade --check${flag} --format json`,
      `upgrade${flag} --format json`,
      `upgrade --check${flag} --format json`,
    ]);
    assert.ok(!f.calls.some((call) => call.args.includes("--next") || call.args.includes("--quiet")));
  }
  const f = await hostFixture();
  assert.throws(() => f.manager.start("upgrade-cli", undefined, "beta"), /Invalid software action/);
});

test("with no host akm there is nothing to check and nothing to install a plugin into", async () => {
  const bare = await hostFixture({ absent: true });
  bare.manager.start("install-plugin", "claude");
  await bare.manager.pending;
  assert.match(bare.manager.snapshot().error, /Install akm and the agent first/);
  assert.deepEqual(upgradeCalls(bare), []);
  bare.manager.start("install-cli");
  await bare.manager.pending;
  assert.deepEqual(upgradeCalls(bare), ["upgrade --check --channel latest --format json"]);
});

test("a check runs each program once", async () => {
  const f = await hostFixture();
  f.manager.start("check");
  await f.manager.pending;
  const run = f.calls.map((call) => [path.basename(call.file), ...call.args].join(" "));
  assert.deepEqual(run, [...new Set(run)], "no program is asked the same thing twice");
  assert.equal(run.filter((call) => call.startsWith("akm upgrade")).length, 1);
});

test("a prerelease CLI with Claude and Codex on stable and the channel on Prerelease: the plan shows both moving, and Update runs --channel next", async () => {
  let updated = false;
  const entry = (harness, from) => ({
    harness,
    channel: updated ? "next" : "latest",
    targetChannel: "next",
    ...(updated
      ? { outcome: "current", from: "0.10.261131-beta", to: "0.10.261131-beta" }
      : { outcome: "pending", from, to: "0.10.261131-beta" }),
  });
  const f = await hostFixture({
    cliVersion: "0.10.261131-beta",
    extra: (args) => {
      if (args[0] !== "upgrade") return undefined;
      if (!args.includes("--check")) updated = true;
      const body = {
        currentVersion: "0.10.261131-beta",
        latestVersion: "0.10.261131-beta",
        updateAvailable: false,
        currentChannel: "next",
        channel: "next",
        targetChannel: "next",
        plugins: [entry("claude-code", "0.10.261130"), entry("codex", "0.10.261130")],
        migration: { status: "current" },
      };
      return JSON.stringify(body);
    },
  });
  f.manager.start("check", undefined, "next");
  await f.manager.pending;
  assert.deepEqual(upgradeCalls(f), ["upgrade --check --channel next --format json"]);
  const plan = f.manager.snapshot().upgrade;
  assert.deepEqual(
    plan.plugins.map((item) => [item.harness, item.channel, item.outcome, item.from, item.to]),
    [
      ["claude-code", "latest", "pending", "0.10.261130", "0.10.261131-beta"],
      ["codex", "latest", "pending", "0.10.261130", "0.10.261131-beta"],
    ],
  );
  assert.equal(plan.updateAvailable, false, "the CLI itself stays");
  f.manager.start("upgrade-cli", undefined, "next", {
    checkUpgrade: (plan) => activity.hostVersion(plan).upgrade,
  });
  await f.manager.pending;
  const done = f.manager.snapshot();
  assert.equal(done.error, undefined, "a CLI that stays holds nothing, though its release is past the engine");
  assert.ok(f.calls.some((call) => call.args.join(" ") === "upgrade --channel next --format json"));
  assert.deepEqual(
    done.upgrade.plugins.map((item) => [item.channel, item.outcome]),
    [
      ["next", "current"],
      ["next", "current"],
    ],
  );
});

test("a CLI that does not run is repaired only with consent and only where Desktop installed it (#1609-12)", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "akm-repair-"));
  temporary.push(home);
  const target = path.join(home, ".local/bin/akm");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, "broken");
  let repaired = false;
  const calls = [];
  const manager = new HostTools({
    home,
    env: { HOME: home, PATH: "/fixture/bin" },
    platform: "linux",
    desktopVersion: "0.10.261117",
    find: async (name) => (name === "akm" ? target : undefined),
    fetcher: async () => ({ ok: true, text: async () => "#!/usr/bin/env bash\n" }),
    run: async (file, args) => {
      calls.push([file, ...args]);
      if (args[0] === "--version") {
        if (repaired) return "0.10.261117";
        throw new Error("exec format error");
      }
      if (path.basename(file) === "bash") repaired = true;
      return args[0] === "upgrade" ? JSON.stringify({ currentChannel: "latest" }) : "{}";
    },
  });
  // An earlier check reported a standalone binary; before that Desktop does not claim the file.
  manager.start("install-cli");
  await manager.pending;
  assert.equal(manager.snapshot().cliManaged, false);
  assert.ok(!calls.some((call) => path.basename(call[0]) === "bash"));
  manager.state.upgrade = { installMethod: "binary" };
  manager.start("install-cli");
  await manager.pending;
  assert.equal(manager.snapshot().cliManaged, true);
  assert.equal(manager.snapshot().consent, "cli");
  assert.match(manager.snapshot().error, /does not run is already in ~\/\.local\/bin/);
  assert.ok(!calls.some((call) => path.basename(call[0]) === "bash"), "nothing was replaced without consent");
  manager.start("install-cli", undefined, undefined, { consent: true });
  await manager.pending;
  assert.equal(manager.snapshot().error, undefined);
  assert.deepEqual(calls.find((call) => path.basename(call[0]) === "bash").slice(2), ["v0.10.261117"]);
  // An akm somewhere else is never replaced, even with consent.
  const other = await hostFixture();
  other.manager.start("install-cli", undefined, undefined, { consent: true });
  await other.manager.pending;
  assert.match(other.manager.snapshot().error, /akm at \/fixture\/bin\/akm was installed another way/);
  assert.ok(!other.calls.some((call) => path.basename(call.file) === "bash"));
});

test("a link in the install directory is another installer's: never Desktop's to replace, and a non-standalone akm is not managed (#1609-12)", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "akm-link-"));
  temporary.push(home);
  const target = path.join(home, ".local/bin/akm");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(path.join(home, "real-akm"), "elsewhere");
  await symlink(path.join(home, "real-akm"), target);
  const calls = [];
  const manager = new HostTools({
    home,
    env: { HOME: home, PATH: "/fixture/bin" },
    platform: "linux",
    desktopVersion: "0.10.261117",
    find: async (name) => (name === "akm" ? target : undefined),
    fetcher: async () => ({ ok: true, text: async () => "#!/usr/bin/env bash\n" }),
    run: async (file, args) => {
      calls.push([file, ...args]);
      if (args[0] === "--version") throw new Error("broken");
      return "{}";
    },
  });
  manager.start("install-cli", undefined, undefined, { consent: true });
  await manager.pending;
  assert.equal(manager.snapshot().cliManaged, false);
  assert.match(
    manager.snapshot().error,
    /was installed another way, such as by a package manager\. Update it the same way/,
  );
  assert.ok(!calls.some((call) => path.basename(call[0]) === "bash"));
  // A regular file that akm itself reports as a package-manager install is not Desktop's either.
  const regular = await hostFixture();
  await mkdir(path.join(regular.home, ".local/bin"), { recursive: true });
  await writeFile(path.join(regular.home, ".local/bin/akm"), "x");
  regular.manager.find = async () => path.join(regular.home, ".local/bin/akm");
  regular.manager.state.upgrade = { installMethod: "npm" };
  await regular.manager.inventory(await regular.manager.environment());
  assert.equal(regular.manager.state.cliManaged, false);
  regular.manager.state.upgrade = undefined;
  await regular.manager.inventory(await regular.manager.environment());
  assert.equal(regular.manager.state.cliManaged, false, "not Desktop's until akm reports a standalone binary");
  regular.manager.state.upgrade = { installMethod: "binary" };
  await regular.manager.inventory(await regular.manager.environment());
  assert.equal(regular.manager.state.cliManaged, true);
});

test("an Update checks the chosen channel afterwards, a timed-out check is not unsettled, and output over the cap is (#1609)", async () => {
  const f = await hostFixture();
  f.manager.start("upgrade-cli", undefined, "next");
  await f.manager.pending;
  assert.equal(f.manager.snapshot().error, undefined);
  const last = f.calls
    .filter((call) => call.args[0] === "upgrade")
    .at(-1)
    .args.join(" ");
  assert.equal(last, "upgrade --check --channel next --format json");
  let hang = true;
  const g = await hostFixture({
    extra: (args) => {
      if (hang && args.includes("--check"))
        throw Object.assign(new Error("timed out"), { killed: true, code: "ETIMEDOUT" });
      return undefined;
    },
  });
  g.manager.start("check");
  await g.manager.pending;
  assert.equal(g.manager.snapshot().unsettled, undefined, "a read-only check changes nothing, so nothing is unsettled");
  hang = false;
  g.manager.start("upgrade-cli");
  await g.manager.pending;
  assert.equal(g.manager.snapshot().error, undefined);
});

test("output over the cap stops the command and leaves its action unsettled like a timeout (#1609-9)", async (t) => {
  const f = await hostFixture({
    extra: (args) => {
      if (args[0] === "upgrade" && !args.includes("--check"))
        throw Object.assign(new Error("flood"), { killed: true, code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
      return undefined;
    },
  });
  f.manager.start("upgrade-cli");
  await f.manager.pending;
  assert.match(f.manager.snapshot().error, /too much output/);
  assert.equal(f.manager.snapshot().unsettled, "upgrade-cli");
  if (process.platform === "win32") return t.skip("POSIX shell");
  await assert.rejects(
    runHost("/bin/sh", ["-c", "head -c 6000000 /dev/zero | tr '\\0' x"], {
      env: process.env,
      home: os.tmpdir(),
      timeout: 20_000,
    }),
    (error) => error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && error.killed === true,
  );
});

test("akm's plan describes a channel only when it was made for that channel", () => {
  assert.equal(planIsFor({ channel: "next" }, "next"), true);
  assert.equal(planIsFor({ channel: "latest" }, "next"), false);
  assert.equal(planIsFor(undefined, "next"), false);
});

// The plugin state shown for each host does not depend on the host's akm: none, one that cannot answer a check, or a current one.
test("each host's plugin state is the same with no akm, an old akm and a current akm", async () => {
  const claudeRow = (extra) =>
    JSON.stringify([{ id: "akm@akm-plugins", version: "0.10.261105", scope: "user", ...extra }]);
  const codexRow = JSON.stringify({ installed: [{ pluginId: "akm@akm-plugins", version: "0.10.261105" }] });
  const failing = () => Promise.reject(new Error("native inventory failed"));
  const config = (value) => ({ file: "opencode.json", value });
  const cases = [
    ["claude", "missing", { list: "[]" }, { state: "missing" }],
    ["claude", "installed", { list: claudeRow({}) }, { state: "installed", version: "0.10.261105" }],
    ["claude", "disabled", { list: claudeRow({ enabled: false }) }, { state: "disabled", version: "0.10.261105" }],
    ["claude", "project only", { list: claudeRow({ scope: "project" }) }, { state: "missing" }],
    ["claude", "unrecognised", { list: '{"not":"a list"}' }, { state: "unknown" }],
    ["claude", "failing", { list: failing }, { state: "unknown" }],
    ["codex", "missing", { list: '{"installed":[]}' }, { state: "missing" }],
    ["codex", "installed", { list: codexRow }, { state: "installed", version: "0.10.261105" }],
    ["codex", "failing", { list: failing }, { state: "unknown" }],
    ["opencode", "1 missing", { opencode: "1.18.34" }, { state: "missing", major: 1 }],
    [
      "opencode",
      "1 configured",
      { opencode: "1.18.34", ...config({ plugin: ["akm-opencode@next"] }) },
      { state: "configured", spec: "akm-opencode@next", major: 1 },
    ],
    [
      "opencode",
      "1 unreadable",
      { opencode: "1.18.34", ...config("{ not json") },
      { state: "unknown", major: undefined },
    ],
    [
      "opencode",
      "1 not a list",
      { opencode: "1.18.34", ...config({ plugin: "akm-opencode" }) },
      { state: "unknown", major: undefined },
    ],
    ["opencode", "2 missing", { opencode: "2.1.4" }, { state: "missing", major: 2 }],
    [
      "opencode",
      "2 configured",
      { opencode: "2.1.4", ...config({ plugins: ["akm-opencode-v2"] }) },
      { state: "configured", spec: "akm-opencode-v2", major: 2 },
    ],
    [
      "opencode",
      "2 unreadable",
      { opencode: "2.1.4", ...config("{ not json") },
      { state: "unknown", major: undefined },
    ],
    [
      "opencode",
      "2 not a list",
      { opencode: "2.1.4", ...config({ plugins: "akm-opencode-v2" }) },
      { state: "unknown", major: undefined },
    ],
    ["opencode", "unsupported major", { opencode: "3.0.0" }, { state: "unknown", major: undefined }],
  ];
  for (const akm of [{ absent: true }, { checkFails: true }, {}]) {
    for (const [id, name, input, expected] of cases) {
      const f = await hostFixture({ ...akm, opencodeVersion: input.opencode });
      if (input.file) {
        await mkdir(path.join(f.home, ".config/opencode"), { recursive: true });
        await writeFile(
          path.join(f.home, ".config/opencode", input.file),
          typeof input.value === "string" ? input.value : JSON.stringify(input.value),
        );
      }
      const run = f.manager.run;
      f.manager.run = async (file, args, options) =>
        input.list && path.basename(file) === id && args[1] === "list"
          ? typeof input.list === "function"
            ? input.list()
            : input.list
          : run(file, args, options);
      f.manager.start("check");
      await f.manager.pending;
      const host = f.manager.snapshot().harnesses.find((item) => item.id === id);
      const { state, version, spec } = host.plugin;
      assert.deepEqual(
        { state, version, spec, major: host.major },
        { version: undefined, spec: undefined, major: undefined, ...expected },
        `${id} ${name} with ${JSON.stringify(akm)}`,
      );
    }
  }
});

test("an install runs exactly the steps akm plans, each through the harness's own program", async () => {
  const mutating = (f) =>
    f.calls
      .filter((call) => !["--version", "list", "--check"].some((word) => call.args.includes(word)))
      .map((call) => [path.basename(call.file), ...call.args].join(" "));
  const expected = {
    claude: [
      "claude plugin marketplace add itlackey/akm-plugins",
      "claude plugin install akm@akm-plugins --scope user",
    ],
    codex: ["codex plugin marketplace add itlackey/akm-plugins", "codex plugin add akm@akm-plugins"],
    opencode: ["opencode plugin akm-opencode@latest --global"],
  };
  for (const [id, commands] of Object.entries(expected)) {
    const f = await hostFixture();
    f.manager.start("install-plugin", id, "latest");
    await f.manager.pending;
    assert.equal(f.manager.snapshot().error, undefined, id);
    assert.deepEqual(mutating(f), commands, id);
  }
});
