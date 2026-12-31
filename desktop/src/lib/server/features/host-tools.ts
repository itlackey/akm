// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { type ChildProcessWithoutNullStreams, execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { activity } from "akm-cli/workspace";
import { children, plugins } from "akm-cli/workspace";

type Env = NodeJS.ProcessEnv;
// Native CLI output is untyped JSON; each reader below checks the fields it uses.
// biome-ignore lint/suspicious/noExplicitAny: parsed output of host commands
type Loose = any;
type Run = (file: string, args: string[], options: { env?: Env; home?: string; timeout?: number }) => Promise<string>;
type Find = (name: string, env?: Env) => Promise<string | undefined>;
export interface PluginState {
  state: "installed" | "disabled" | "missing" | "configured" | "unknown";
  version?: string;
  note?: string;
  spec?: string;
  file?: string;
  /** Why a plugin could not be verified: the underlying error, for the Details line. */
  detail?: string;
}
export interface Detected {
  id: string;
  installed: boolean;
  path?: string;
  version?: string;
  runnable?: boolean;
  plugin?: PluginState;
  major?: number;
}
/** The lifecycle fields of an `akm upgrade` result, never its migration or file payloads. */
export interface UpgradeSummary {
  currentVersion?: string;
  latestVersion?: string;
  newVersion?: string;
  updateAvailable?: boolean;
  upgraded?: boolean;
  installMethod?: string;
  channel?: string;
  currentChannel?: string;
  targetChannel?: string;
  /** Why akm could not save the channel it was asked to follow. */
  channelNotRecorded?: string;
  /**
   * Each harness plugin akm found: the channel it follows (`latest`, `next`, `pinned`), what it did or, under
   * `--check`, would do (`outcome`, with the version it moves from and to), and akm's `reason` where it left one out
   * or could not change it.
   */
  plugins?: Array<{
    harness: string;
    channel?: string;
    outcome?: string;
    from?: string;
    to?: string;
    reason?: string;
  }>;
  /** The status of the migration the upgrade ran: `current`, `applied`, `blocked`, `failed`, and so on. */
  migration?: string;
  postUpgradeFailed?: boolean;
}
export interface StartOptions {
  checkUpgrade?: (plan: UpgradeSummary) => ReturnType<typeof activity.hostVersion>["upgrade"];
  /** The person agreed to replace what is there (the CLI binary) or to use what is there (an existing marketplace). */
  consent?: boolean;
}
export interface HostState {
  phase: string;
  cli: Detected | null;
  /** Where Install AKM CLI puts akm, as the person would write it. */
  cliDirectory: string;
  /** The Claude Code and Codex plugin hooks run on Bun (`bun akm-hook.ts`); the standalone akm CLI does not provide it. */
  bun: (Detected & { installCommand: string }) | null;
  harnesses: Detected[];
  /** What went wrong, in words for the person using the app. */
  error?: string;
  /** The underlying cause (message and the command's stderr tail), shown under the error. */
  errorDetail?: string;
  receipt?: string;
  upgrade?: UpgradeSummary;
  /** When akm last answered what an update would do. */
  checkedAt?: string;
  /** Where Install AKM CLI would put akm is where the detected akm is, so Desktop may repair it with consent. */
  cliManaged?: boolean;
  /** What waits for the person's consent (`cli` or a harness id) after its action stopped to ask. */
  consent?: string;
  /** An action that timed out: its outcome is unknown until a check confirms it, and no other action may start. */
  unsettled?: string;
}

// OpenCode 1 and 2 are the same `opencode` program; its `--version` says which plugin it takes. What each harness
// reports about the plugin, and the commands that install it, come from akm (`plugins.state`, `plugins.installPlan`).
export const harnessIds = ["claude", "codex", "opencode"];
/** Bun's own installer, shown for the person to run: Desktop never runs it. https://bun.sh/docs/installation */
export const bunInstallCommand = (platform: string) =>
  platform === "win32" ? 'powershell -c "irm bun.sh/install.ps1 | iex"' : "curl -fsSL https://bun.sh/install | bash";
/**
 * Where the release installer puts akm for Desktop: `~/.local/bin` on Linux and macOS, and on Windows install.ps1's own
 * default, `%LOCALAPPDATA%\akm`, which it also adds to the user's PATH.
 */
function cliDirectory(platform: string, env: Env, home: string) {
  return platform === "win32"
    ? { path: path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "akm"), shown: "%LOCALAPPDATA%\\akm" }
    : { path: path.join(home, ".local/bin"), shown: "~/.local/bin" };
}
const versionOf = (text: string | undefined) => text?.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?/)?.[0];
/** A failure said in words for the person; `detail` is akm's own reason, shown under it. */
class SoftwareError extends Error {
  readonly detail?: string;
  constructor(message: string, detail?: string) {
    super(message);
    this.detail = detail;
  }
}

export async function hostEnvironment(
  env: Env = process.env,
  home = os.homedir(),
  platform: string = process.platform,
) {
  const next = { ...env };
  // Electron's Node child uses a launcher for bundled workspace commands.
  // Never pass it (or the web secret) to the real host CLI/harnesses.
  for (const key of Object.keys(next))
    if (
      /^AKM_(?:LAUNCHER_|DESKTOP_)/.test(key) ||
      ["AKM_WEB_SECRET", "ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_PATH"].includes(key)
    )
      delete next[key];
  const paths = (next.PATH ?? "").split(path.delimiter).filter((item) => path.isAbsolute(item));
  const extra = [".local/bin", ".bun/bin", ".opencode/bin"].map((item) => path.join(home, item));
  if (platform === "win32") extra.push(cliDirectory(platform, next, home).path);
  try {
    const nvm = path.join(next.NVM_DIR || path.join(home, ".nvm"), "versions/node");
    // asset-io: host host tool probe
    const versions = (await readdir(nvm))
      .filter((item) => /^v\d+\.\d+\.\d+$/.test(item))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    extra.push(...versions.map((item) => path.join(nvm, item, "bin")));
  } catch {
    /* NVM is optional; do not run shell startup files. */
  }
  next.PATH = [...new Set([...paths, ...extra])].join(path.delimiter);
  return next;
}

export const findProgram: Find = async (name, env = process.env) => {
  // Windows programs carry their extension; akm and Bun install as .exe there.
  const names = process.platform === "win32" ? [`${name}.exe`, name] : [name];
  for (const directory of (env.PATH ?? "").split(path.delimiter).filter((item) => path.isAbsolute(item))) {
    for (const file of names.map((item) => path.join(directory, item))) {
      try {
        // asset-io: host host tool probe
        await access(file, constants.X_OK);
        return file;
      } catch {
        /* keep looking */
      }
    }
  }
  return undefined;
};

/** Kill a command and everything it started: its process group (POSIX) or tree (Windows). */
function killTree(pid: number | undefined) {
  if (!pid) return;
  try {
    if (process.platform === "win32")
      execFile(
        path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
        ["/pid", String(pid), "/T", "/F"],
        { windowsHide: true },
      );
    else process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

export const runHost: Run = (file, args, { env, home, timeout = 30_000 }) =>
  new Promise((resolve, reject) => {
    // Its own process group on POSIX, so the timeout can end installer children as well as the command itself.
    const child = children.spawnChild(file, args, {
      env,
      cwd: home,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    let stdout = "";
    let stderr = "";
    let stopped: "timeout" | "output" | undefined;
    const stop = (why: typeof stopped) => {
      stopped ??= why;
      killTree(child.pid);
    };
    const timer = setTimeout(() => stop("timeout"), timeout);
    const collect = (kind: "stdout" | "stderr") => (chunk: string) => {
      if (kind === "stdout") stdout += chunk;
      else stderr += chunk;
      if (stdout.length + stderr.length > 4 * 1024 * 1024) stop("output");
    };
    child.stdout.setEncoding("utf8").on("data", collect("stdout"));
    child.stderr.setEncoding("utf8").on("data", collect("stderr"));
    child.stdin.on("error", () => undefined);
    child.stdin.end(); // Native consent must not hang on an unattended input pipe.
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(Object.assign(error, { stdout, stderr }));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0 && !stopped) return resolve(stdout);
      const error = new Error(`Command failed: ${[file, ...args].join(" ")}`);
      reject(
        Object.assign(error, {
          code: stopped === "timeout" ? "ETIMEDOUT" : stopped === "output" ? "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" : code,
          killed: Boolean(stopped),
          signal,
          stdout,
          stderr,
        }),
      );
    });
  });

function json(text: string): Loose {
  const value = JSON.parse(text);
  // AKM's normal JSON is the payload; tolerate an explicitly enveloped response.
  if (value?.ok === false) throw new Error("akm reported a failure.");
  return value?.data ?? value;
}

function errorMessage(error: Loose) {
  if (error instanceof SoftwareError) return error.message;
  if (error?.code === "EACCES" || error?.code === "EPERM")
    return "Permission denied. Use the installer that owns this CLI; Desktop will not use sudo.";
  if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
    return "The command produced too much output and was stopped. Check for updates before you try again.";
  if (error?.killed || error?.code === "ETIMEDOUT")
    return "The command timed out. Check for updates before you try again.";
  return "The command did not complete. What it printed is below.";
}

/** The underlying cause of a failure: its message and the end of the command's stderr, bounded. */
export function errorDetail(error: unknown): string | undefined {
  if (error instanceof SoftwareError) return error.detail;
  const cause = error as { message?: unknown; stderr?: unknown };
  const parts = [cause?.message, typeof cause?.stderr === "string" ? cause.stderr.trim().slice(-500) : undefined]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .map((part) => part.trim());
  return parts.length ? [...new Set(parts)].join("\n").slice(0, 1000) : undefined;
}

/** Host lifecycle only. All upgrades/migration/plugin writes are native commands. */
export class HostTools {
  home: string;
  sourceEnv: Env;
  run: Run;
  find: Find;
  fetcher: typeof fetch;
  platform: string;
  desktopVersion?: string;
  state: HostState;
  pending?: Promise<void>;
  constructor({
    home = os.homedir(),
    env = process.env,
    run = runHost,
    find = findProgram,
    fetcher = fetch,
    platform = process.platform,
    desktopVersion = process.env.AKM_DESKTOP_VERSION,
  }: {
    home?: string;
    env?: Env;
    run?: Run;
    find?: Find;
    fetcher?: typeof fetch;
    platform?: string;
    desktopVersion?: string;
  } = {}) {
    this.home = home;
    this.sourceEnv = env;
    this.run = run;
    this.find = find;
    this.fetcher = fetcher;
    this.platform = platform;
    this.desktopVersion = desktopVersion;
    this.state = {
      phase: "idle",
      cli: null,
      cliDirectory: cliDirectory(platform, env, home).shown,
      bun: null,
      harnesses: [],
      error: undefined,
      receipt: undefined,
    };
  }
  snapshot() {
    return structuredClone(this.state);
  }
  async environment() {
    return hostEnvironment(this.sourceEnv, this.home, this.platform);
  }
  async invoke(file: string, args: string[], env: Env, timeout?: number) {
    return this.run(file, args, { env, home: this.home, timeout });
  }
  async detect(name: string, env: Env): Promise<Detected> {
    const file = await this.find(name, env);
    if (!file) return { id: name, installed: false };
    try {
      const version = versionOf(await this.invoke(file, ["--version"], env));
      return { id: name, installed: true, path: file, version, runnable: Boolean(version) };
    } catch {
      return { id: name, installed: true, path: file, runnable: false };
    }
  }
  async inventory(env: Env) {
    const cli = await this.detect("akm", env);
    const bun = { ...(await this.detect("bun", env)), installCommand: bunInstallCommand(this.platform) };
    const harnesses = await Promise.all(
      harnessIds.map(async (harnessId) => {
        const harness = await this.detect(harnessId, env);
        if (!harness.runnable || !harness.path) return harness;
        try {
          harness.plugin = await plugins.state({
            harness: harnessId as "claude" | "codex" | "opencode",
            version: harness.version,
            env: { HOME: this.home, ...env },
            run: (args) => this.invoke(harness.path as string, args, env),
          });
          if (harnessId === "codex" && harness.plugin.state === "installed")
            harness.plugin.note = "Run /hooks in Codex and trust the akm hooks.";
          if (harnessId === "opencode") harness.major = Number(harness.version?.split(".")[0]);
        } catch (error) {
          harness.plugin = {
            state: "unknown",
            note: "Look at the plugin in the agent before you install it.",
            detail: errorDetail(error),
          };
        }
        return harness;
      }),
    );
    const target = cliDirectory(this.platform, env, this.home).path;
    const file = path.join(target, this.platform === "win32" ? "akm.exe" : "akm");
    // Desktop's own install is a regular file where its installer puts it, and a standalone binary as akm itself reports (so only after a check): a link, or a file akm has not yet reported as a standalone binary, is not Desktop's to replace.
    // asset-io: host host tool probe
    const stat = await lstat(file).catch(() => undefined);
    const method = this.state.upgrade?.installMethod;
    const cliManaged = cli.path === file && stat?.isFile() === true && method === "binary";
    Object.assign(this.state, { cli, bun, harnesses, cliManaged });
  }
  /**
   * `channel` is a release channel the person just chose: akm records it before the action runs.
   * `checkUpgrade` applies the workspace version policy to the plan immediately before an upgrade.
   */
  start(action: string, harness?: string, channel?: "latest" | "next", options: StartOptions = {}) {
    if (
      !["check", "install-cli", "upgrade-cli", "install-plugin"].includes(action) ||
      (action === "install-plugin" && !harnessIds.includes(harness as string)) ||
      (channel !== undefined && !["latest", "next"].includes(channel))
    )
      throw new Error("Invalid software action.");
    if (this.pending) throw new Error("A software operation is already running.");
    if (action !== "check" && this.state.unsettled)
      throw new Error(
        `The last installation was stopped and may still be running. Check for updates before you try again.`,
      );
    if (channel)
      try {
        plugins.followChannel(channel);
      } catch (error) {
        // akm's reason names its config file and what is wrong in it.
        throw new Error(`The channel was not saved. ${(error as Error).message}`);
      }
    if (action !== "check" && process.send) process.send({ type: "desktop-host-operation", busy: true });
    this.state.phase = action;
    this.state.error = undefined;
    this.state.errorDetail = undefined;
    this.state.receipt = undefined;
    this.state.consent = undefined;
    // The channel the page shows is the one akm is asked for: the one akm follows. akm moves itself and every plugin
    // onto it, which changes nothing once they are there.
    const flags = () => (this.state.cli?.version ? ["--channel", this.followedChannel()] : []);
    this.pending = Promise.resolve()
      .then(async () => {
        const env = await this.environment();
        await this.inventory(env);
        let notDone: SoftwareError | undefined;
        if (action === "install-cli") await this.installCli(env, options);
        if (action === "upgrade-cli") {
          if (!this.state.cli?.runnable || !this.state.cli.path) throw new SoftwareError("Install akm first.");
          const asked = flags();
          await this.verifyTarget(env, asked, options.checkUpgrade);
          // An update akm reports as not finished may still have changed things: what is there is read again below,
          // and then the page says it did not finish.
          const upgraded = await this.upgrade(env, asked).catch((error) => {
            if (!(error instanceof SoftwareError)) throw error;
            notDone = error;
          });
          // akm's own word on itself; each plugin's row says its own state.
          if (upgraded?.upgraded && upgraded.newVersion)
            this.state.receipt = `akm is updated to ${upgraded.newVersion}.`;
        }
        // A plugin is installed on the channel akm follows.
        if (action === "install-plugin")
          await this.installPlugin(harness as string, this.followedChannel(), env, options);
        // Installing a plugin has looked again itself, and a check has changed nothing.
        if (action === "install-cli" || action === "upgrade-cli") await this.inventory(env);
        if (this.state.cli?.runnable && this.state.cli.path) {
          try {
            const summary = summarizeUpgrade(
              json(
                await this.invoke(
                  this.state.cli.path,
                  ["upgrade", "--check", ...flags(), "--format", "json"],
                  env,
                  120_000,
                ),
              ),
            );
            this.state.upgrade = summary;
            this.state.checkedAt = new Date().toISOString();
          } catch (error) {
            if (action === "check") throw error;
            // The plan on the page was made before the change: with no new one, none is shown.
            this.state.upgrade = undefined;
            this.state.error = notDone?.message ?? "The change was made, but the check after it failed.";
            this.state.errorDetail = errorDetail(notDone ?? error);
            return;
          }
        }
        if (action === "check") this.state.unsettled = undefined;
        if (notDone) {
          this.state.error = notDone.message;
          this.state.errorDetail = notDone.detail;
        }
      })
      .catch(async (error) => {
        this.state.error = errorMessage(error);
        this.state.errorDetail = errorDetail(error);
        if (action !== "check" && (error?.killed || error?.code === "ETIMEDOUT")) this.state.unsettled = action;
        // A failed or partial action may still have changed what is installed: show what is there now.
        if (action !== "check")
          await this.environment()
            .then((env) => this.inventory(env))
            .catch(() => undefined);
      })
      .finally(() => {
        this.state.phase = "idle";
        this.pending = undefined;
        if (action !== "check" && process.send) process.send({ type: "desktop-host-operation", busy: false });
      });
    return this.snapshot();
  }
  /** The channel the installed akm follows. */
  followedChannel(): "latest" | "next" {
    const version = this.state.cli?.version;
    if (!version) throw new SoftwareError("Install akm and the agent first.");
    return plugins.followedChannel(version);
  }
  /** Run `akm upgrade`; a nonzero exit still carries akm's own result, which is where the reason comes from. */
  async upgrade(env: Env, flags: string[]): Promise<UpgradeSummary> {
    let result: Loose;
    try {
      result = json(
        await this.invoke(this.state.cli?.path as string, ["upgrade", ...flags, "--format", "json"], env, 30 * 60_000),
      );
    } catch (error) {
      let partial: UpgradeSummary | undefined;
      let said: string | undefined;
      try {
        const value = JSON.parse((error as { stdout?: string }).stdout ?? "");
        partial = summarizeUpgrade(value?.data ?? value);
        said = bounded((value?.data ?? value)?.message);
      } catch {
        /* no structured result: the generic message and Details stand */
      }
      if (!partial) throw error;
      throw upgradeFailure(partial) ?? new SoftwareError(unfinished(partial, said));
    }
    const summary = summarizeUpgrade(result);
    const failure = upgradeFailure(summary);
    if (failure) throw failure;
    return summary;
  }
  /**
   * Ask akm which release the upgrade would install, right before it runs, so the guard never rests on an earlier
   * check. A target Desktop cannot read, or one that cannot be verified, stops the upgrade before anything changes.
   */
  async verifyTarget(env: Env, flags: string[], checkUpgrade?: StartOptions["checkUpgrade"]) {
    if (!checkUpgrade || !this.state.cli?.path) return;
    let summary: UpgradeSummary;
    try {
      summary = summarizeUpgrade(
        json(
          await this.invoke(this.state.cli.path, ["upgrade", "--check", ...flags, "--format", "json"], env, 120_000),
        ),
      );
    } catch {
      throw new SoftwareError(
        "Nothing was changed, because the new version could not be looked up. Check the network connection, then check for updates again.",
      );
    }
    this.state.upgrade = summary;
    const decision = checkUpgrade(summary);
    if (decision === "unknown")
      throw new SoftwareError(
        "Nothing was changed, because the new version could not be verified. Check for updates and try again.",
      );
    if (decision === "held")
      throw new SoftwareError(`Update AKM Desktop first. akm ${summary.latestVersion} is newer than this app can use.`);
  }
  async installCli(env: Env, options: StartOptions) {
    if (!["linux", "darwin", "win32"].includes(this.platform))
      throw new SoftwareError("akm can be installed from here on Linux, macOS and Windows.");
    const windows = this.platform === "win32";
    // The official installer verifies the release checksum and installs a
    // standalone binary. No Node/Bun prerequisite, npm-global shadow copy or sudo.
    const target = cliDirectory(this.platform, env, this.home);
    const directory = target.path;
    const targetFile = path.join(directory, windows ? "akm.exe" : "akm");
    const detected = this.state.cli;
    // Never overwrite an install Desktop did not make: one elsewhere belongs to the installer that put it there.
    if (detected?.installed && !this.state.cliManaged)
      throw new SoftwareError(
        `akm at ${detected.path} was installed another way, such as by a package manager. Update it the same way.`,
      );
    await mkdir(directory, { recursive: true });
    // asset-io: host host tool probe
    await access(directory, constants.W_OK);
    // A binary already in the install directory (even off PATH, or one that does not run) is replaced only on request.
    // asset-io: host host tool probe
    const found = await lstat(targetFile).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    });
    if (found && !found.isFile())
      throw new SoftwareError(`${targetFile} was put there by another installer. Update it the same way.`);
    const present = Boolean(found);
    if (present && !options.consent) {
      this.state.consent = "cli";
      throw new SoftwareError(
        `${
          detected?.runnable ? `akm ${detected.version} is` : "An akm that does not run is"
        } already in ${target.shown}. Replacing it installs the release that matches this app. Nothing was changed.`,
      );
    }
    // The installer of Desktop's own release, told that release's tag (it defaults to `latest`), installs the same akm
    // version, so host and engine start equal. A development run keeps desktop/package.json's unstamped 0.0.0, has no
    // release and takes the latest.
    const stamped = this.desktopVersion && this.desktopVersion !== "0.0.0" ? this.desktopVersion : undefined;
    const tag = stamped ? [`v${stamped}`] : [];
    const release = stamped ? `download/v${stamped}` : "latest/download";
    const script = windows ? "install.ps1" : "install.sh";
    const response = await this.fetcher(`https://github.com/itlackey/akm/releases/${release}/${script}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error("The installer could not be downloaded.");
    const text = await response.text();
    if (text.length > 128 * 1024 || !text.startsWith(windows ? "#Requires" : "#!/usr/bin/env bash"))
      throw new Error("The installer that was downloaded is not the expected one.");
    const temporary = await mkdtemp(path.join(os.tmpdir(), "akm-desktop-install-"));
    const file = path.join(temporary, script);
    try {
      // asset-io: scratch downloaded installer
      await writeFile(file, text, { mode: 0o600 });
      const installEnv = { ...env, AKM_INSTALL_DIR: directory };
      if (windows) {
        // A downloaded script is blocked by the default execution policy; Bypass applies to this one process only.
        await this.invoke(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...tag],
          installEnv,
          10 * 60_000,
        );
      } else {
        await this.invoke("/bin/bash", [file, ...tag], installEnv, 10 * 60_000);
      }
    } finally {
      // asset-io: scratch downloaded installer
      await rm(temporary, { recursive: true, force: true });
    }
    const installed = await this.detect("akm", env);
    if (!installed.runnable) throw new Error("akm was installed but did not start.");
    if (stamped && installed.version !== stamped)
      throw new SoftwareError(
        `The installer put akm ${installed.version} in place, not the ${stamped} that matches this app.`,
      );
    this.state.receipt = `akm is installed in ${target.shown}. ${
      windows ? "Open a new terminal to use it." : "To use it in a terminal, add that folder to your PATH."
    }`;
  }
  async installPlugin(harnessId: string, channel: string, env: Env, options: StartOptions) {
    const harness = this.state.harnesses.find((item) => item.id === harnessId);
    if (!harness?.runnable || !harness.path || !this.state.cli?.runnable)
      throw new SoftwareError("Install akm and the agent first.");
    const harnessPath = harness.path;
    if (harness.plugin?.state !== "missing")
      throw new SoftwareError("Nothing was changed. The plugin is already there or could not be checked.");
    const command = (args: string[]) => this.invoke(harnessPath, args, env, 180_000);
    if (harnessId !== "opencode" && !this.state.bun?.installed)
      throw new SoftwareError("Install Bun first. The akm plugin needs it.");
    const plan = await plugins.installPlan({
      harness: harnessId as "claude" | "codex" | "opencode",
      version: harness.version,
      env: { HOME: this.home, ...env },
      channel: channel as "latest" | "next",
      run: (args) => this.invoke(harnessPath, args, env),
    });
    // The marketplace's own channel is its ref, which only an explicit channel switch changes: installing from one that
    // is already there uses that channel, so the prerelease choice is not applied until the person agrees.
    if (plan.keepsMarketplace && channel === "next" && !options.consent) {
      this.state.consent = harnessId;
      throw new SoftwareError(
        "Nothing was changed. The akm-plugins marketplace is already set up and keeps its own release channel.",
      );
    }
    for (const args of plan.steps) await command(args);
    const kept = plan.keepsMarketplace;
    await this.inventory(env);
    const after = this.state.harnesses.find((item) => item.id === harnessId)?.plugin;
    if (!after || !["installed", "configured"].includes(after.state))
      throw new Error("The plugin was installed but could not be checked.");
    this.state.receipt =
      (harnessId === "codex"
        ? "The akm plugin is installed. Run /hooks in Codex and trust the akm hooks."
        : "The akm plugin is installed. Restart the agent to load it.") +
      (kept ? " The existing akm-plugins marketplace was kept; its channel was not changed." : "");
  }
}

const bounded = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 400) : undefined;

/**
 * Why an upgrade did not finish, from its summary: the steps that failed, in words, with akm's own reason for each
 * under them; undefined when it finished.
 */
function upgradeFailure(summary: UpgradeSummary): SoftwareError | undefined {
  // akm prints more about these two than its result carries; for a plugin or the channel, its reason is all there is.
  const inAkm = [
    summary.migration === "blocked" || summary.migration === "failed" ? `the migration ${summary.migration}` : "",
    summary.postUpgradeFailed ? "rebuilding the index failed" : "",
  ].filter(Boolean);
  const failed = (summary.plugins ?? []).filter((item) => item.outcome === "failed");
  const parts = [
    ...inAkm,
    summary.channelNotRecorded ? "akm could not save the release channel" : "",
    ...failed.map((item) => `the ${plugins.label(item.harness)} plugin could not be updated`),
  ].filter(Boolean);
  if (!parts.length) return undefined;
  const reasons = [
    summary.channelNotRecorded,
    ...failed.map((item) => item.reason && `${plugins.label(item.harness)}: ${item.reason}`),
  ].filter(Boolean);
  const more = inAkm.length
    ? ` Run akm upgrade${summary.targetChannel ? ` --channel ${summary.targetChannel}` : ""} in a terminal to see more.`
    : "";
  return new SoftwareError(
    `The update did not finish: ${parts.join(", ")}. The versions shown are the ones installed now.${more}`,
    reasons.join("\n") || undefined,
  );
}

/** A nonzero exit with no failed step: a plugin left as it was (its row says which, and what to do), else akm's own sentence. */
function unfinished(summary: UpgradeSummary, message: string | undefined): string {
  if (summary.plugins?.some((item) => item.outcome === "deferred" || item.outcome === "skipped"))
    return "The update did not finish: a plugin was not updated. Its row says what to do.";
  return summary.upgraded === false && message
    ? `The update did not finish. akm reported: ${message.replace(/\.$/, "")}.`
    : "The update did not finish, and akm gave no reason. Run akm upgrade in a terminal to see more.";
}

export function summarizeUpgrade(result: Loose): UpgradeSummary {
  const summary: UpgradeSummary = Object.fromEntries(
    [
      "currentVersion",
      "latestVersion",
      "newVersion",
      "updateAvailable",
      "upgraded",
      "installMethod",
      "channel",
      "currentChannel",
      "targetChannel",
      "channelNotRecorded",
    ]
      .filter((key) => ["string", "boolean"].includes(typeof result?.[key]))
      .map((key) => [key, result[key]]),
  );
  // Which plugin follows which channel, what the run did or would do with it, and akm's reason for one it leaves alone
  // (which says what the person does) or could not change. The host's akm may be an older one that wrote its log of the
  // run into every entry.
  if (Array.isArray(result?.plugins)) {
    summary.plugins = result.plugins
      .filter((entry: Loose) => typeof entry?.harness === "string")
      .map((entry: Loose) => ({
        harness: entry.harness as string,
        ...(typeof entry.channel === "string" ? { channel: entry.channel as string } : {}),
        ...(typeof entry.outcome === "string" ? { outcome: entry.outcome as string } : {}),
        ...(typeof entry.from === "string" ? { from: entry.from as string } : {}),
        ...(typeof entry.to === "string" ? { to: entry.to as string } : {}),
        ...(["skipped", "failed"].includes(entry.outcome) && bounded(entry.message)
          ? { reason: bounded(entry.message) }
          : {}),
      }));
  }
  if (typeof result?.migration?.status === "string") summary.migration = result.migration.status;
  if (result?.postUpgrade?.ok === false) summary.postUpgradeFailed = true;
  return summary;
}
