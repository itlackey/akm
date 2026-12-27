// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Centralized path resolution for all akm directories.
 *
 * Provides platform-aware paths for config, cache, and stash directories,
 * following XDG Base Directory conventions on Unix and standard locations
 * on Windows.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import os from "node:os";
import path from "node:path";
import { isBundleSlug } from "./asset/asset-ref";
import { shortHash } from "./bundle-id";
import { ConfigError } from "./errors";
import { IS_WINDOWS } from "./platform";
import { warnOnce } from "./warn";

const setupBundleDir = new AsyncLocalStorage<string>();

/** Isolate in-process setup's explicit directory to the setup call. */
export function withSetupBundleDir<T>(dir: string, run: () => T): T {
  return setupBundleDir.run(dir, run);
}

/** `~` and `~/notes` as a shell reads them, for a path that came from a form or in quotes. Anything else is returned as it is. */
export function expandHome(p: string): string {
  return /^~(?=$|[\\/])/.test(p) ? path.join(os.homedir(), p.slice(1)) : p;
}

export function getBundleDirOverride(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.AKM_BUNDLE_DIR?.trim() || (env === process.env ? setupBundleDir.getStore() : undefined);
}

/**
 * Returns true when the current process appears to be running under
 * `bun test` (either via the BUN_TEST sentinel Bun sets on the test
 * worker, or via the conventional NODE_ENV=test).
 *
 * Used by getDataDir to enforce that every test which resolves a data
 * directory ALSO sets XDG_DATA_HOME (or the AKM_DATA_DIR override) to a
 * temp directory. Without that pairing, tests silently write SQLite
 * databases, lockfiles, and task history into the developer's real
 * `~/.local/share/akm`.
 */
function isUnderBunTest(env: NodeJS.ProcessEnv): boolean {
  return env.BUN_TEST === "1" || env.NODE_ENV === "test";
}

/**
 * Returns true when the given path is in a directory family the OS may
 * reap (or that the user has clearly designated as a sandbox by virtue
 * of placing it under `/tmp` or a macOS per-user temp dir). Used to
 * decide whether `AKM_BUNDLE_DIR=$tmpdir` should also isolate config +
 * cache writes (so a test harness's `akm setup --yes --dir .` cannot
 * silently clobber the user's `~/.config/akm/config.json`). See
 * the 2026-05-23 setup-clobbers-user-config incident
 * for the incident that motivated this.
 *
 * Both `/var/folders/*` and `/private/var/folders/*` are matched because
 * `os.tmpdir()` on macOS may return either form depending on whether the
 * caller has canonicalised the path (the realpath of `/var/folders` is
 * `/private/var/folders`, but `path.resolve()` does not follow symlinks).
 */
export function isTransientStashPath(p: string): boolean {
  return (
    p.startsWith("/tmp/") ||
    p === "/tmp" ||
    p.startsWith("/var/tmp/") ||
    p === "/var/tmp" ||
    p.startsWith("/private/tmp/") ||
    p.startsWith("/private/var/folders/") ||
    p.startsWith("/var/folders/")
  );
}

/**
 * Build a TEST_ISOLATION_MISSING ConfigError describing which env var(s)
 * must be set so the data path resolves into a temp dir instead of the
 * user's real XDG home.
 */
function testIsolationError(): ConfigError {
  return new ConfigError(
    "Refusing to resolve data directory under bun test: neither XDG_DATA_HOME nor AKM_DATA_DIR is set. " +
      "This guards against tests writing into the developer's real ~/.local/share/akm. " +
      "Set XDG_DATA_HOME (or AKM_DATA_DIR) to a mktemp-d directory in this test's env block.",
    "TEST_ISOLATION_MISSING",
  );
}

// ── Config directory ─────────────────────────────────────────────────────────

export function getConfigDir(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  // The directory of `credentials.json` and `models.json`. A selected config
  // file (`--config`, `AKM_CONFIG_FILE`) never moves it.
  const override = env.AKM_CONFIG_DIR?.trim();
  if (override) return override;

  // Explicit XDG override wins next — tests and operators that pre-arrange
  // an isolated config dir via XDG_CONFIG_HOME (or %APPDATA% on Windows)
  // must be honored as set, so the AKM_BUNDLE_DIR transient-isolation rule
  // below does not silently move config away from where they pointed it.
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) return path.join(appData, "akm");
  } else {
    const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
    if (xdgConfigHome) return path.join(xdgConfigHome, "akm");
  }

  // Isolation safety: when AKM_BUNDLE_DIR points at a transient/sandbox path
  // (/tmp, /var/tmp, /private/var/folders) AND no explicit config dir
  // override is set, route config writes into `${AKM_BUNDLE_DIR}/.akm`
  // instead of the user's host ~/.config/akm. This prevents the documented
  // isolation pattern
  //   AKM_DATA_DIR=/tmp/x AKM_BUNDLE_DIR=/tmp/x akm setup --yes --dir .
  // from silently clobbering the host config. See
  // the 2026-05-23 setup-clobbers-user-config incident.
  // Daily users with a persistent AKM_BUNDLE_DIR=~/my-stash are unaffected.
  // TODO(0.11:reader-conversions): AKM_BUNDLE_DIR is read here; `akm migrate apply` carries it into config
  // (configFile, `carryBundleDir`). 0.11 stops reading it once migrate has converted installs.
  const stashOverride = getBundleDirOverride(env);
  if (stashOverride && isTransientStashPath(stashOverride)) {
    return path.join(stashOverride, ".akm");
  }

  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) return path.join(appData, "akm");

    const userProfile = env.USERPROFILE?.trim();
    if (!userProfile) {
      throw new ConfigError(
        "Unable to determine config directory. Set APPDATA or USERPROFILE.",
        "CONFIG_DIR_UNRESOLVABLE",
      );
    }
    return path.join(userProfile, "AppData", "Roaming", "akm");
  }

  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfigHome) return path.join(xdgConfigHome, "akm");

  const home = env.HOME?.trim();
  if (!home) {
    throw new ConfigError(
      "Unable to determine config directory. Set XDG_CONFIG_HOME or HOME.",
      "CONFIG_DIR_UNRESOLVABLE",
    );
  }
  return path.join(home, ".config", "akm");
}

/** The selected config file, or undefined when `AKM_CONFIG_FILE` is unset or empty (empty warns once and is ignored). */
function configFileOverride(env: NodeJS.ProcessEnv): string | undefined {
  if (env.AKM_CONFIG_FILE === undefined) return undefined;
  if (!env.AKM_CONFIG_FILE.trim()) {
    warnOnce("empty-akm-config-file", "AKM_CONFIG_FILE is empty; ignoring it.");
    return undefined;
  }
  return path.resolve(env.AKM_CONFIG_FILE);
}
export function getConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return configFileOverride(env) ?? path.join(getConfigDir(env), "config.json");
}

// ── Cache directory ──────────────────────────────────────────────────────────

export function getCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AKM_CACHE_DIR?.trim();
  if (override) return override;

  // Explicit XDG/platform overrides win before the transient-stash isolation
  // rule below — tests and operators that pre-arrange XDG_CACHE_HOME (or
  // %LOCALAPPDATA% / %USERPROFILE% / %APPDATA% on Windows) must be honored
  // as set, so the AKM_BUNDLE_DIR transient rule does not silently move cache
  // writes away from where they pointed them.
  if (IS_WINDOWS) {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) return path.join(localAppData, "akm");

    const userProfile = env.USERPROFILE?.trim();
    if (userProfile) return path.join(userProfile, "AppData", "Local", "akm");

    const appData = env.APPDATA?.trim();
    if (appData) {
      // Heuristic fallback: APPDATA points to %APPDATA% (Roaming), so
      // navigate to the sibling "Local" directory. This is typically
      // C:\Users\<name>\AppData\Roaming → C:\Users\<name>\AppData\Local\akm.
      // Preferred: set LOCALAPPDATA to avoid this navigation.
      return path.join(appData, "..", "Local", "akm");
    }
  } else {
    const xdgCacheHome = env.XDG_CACHE_HOME?.trim();
    if (xdgCacheHome) return path.join(xdgCacheHome, "akm");
  }

  // Isolation safety (mirrors getConfigDir): when AKM_BUNDLE_DIR points at a
  // transient path AND no explicit cache override is set, route cache writes
  // into `${AKM_BUNDLE_DIR}/.akm/cache` so that config backups, registry-index
  // cache, and other regenerable artifacts do not pollute the user's host
  // ~/.cache/akm directory.
  // TODO(0.11:reader-conversions): AKM_BUNDLE_DIR is read here; `akm migrate apply` carries it into config
  // (configFile, `carryBundleDir`). 0.11 stops reading it once migrate has converted installs.
  const stashOverride = getBundleDirOverride(env);
  if (stashOverride && isTransientStashPath(stashOverride)) {
    return path.join(stashOverride, ".akm", "cache");
  }

  if (IS_WINDOWS) {
    // None of LOCALAPPDATA / USERPROFILE / APPDATA were set above.
    throw new ConfigError(
      "Unable to determine cache directory. Set LOCALAPPDATA, USERPROFILE, or APPDATA.",
      "CONFIG_DIR_UNRESOLVABLE",
    );
  }

  const home = env.HOME?.trim();
  if (!home) return homelessFallbackDir("akm-cache");

  return path.join(home, ".cache", "akm");
}

/**
 * Last-resort directory when neither the XDG variable nor HOME is set.
 *
 * Scoped by uid. A fixed `/tmp/akm-<kind>` path is world-shared and entirely
 * predictable: on a multi-user host the first uid to run akm owns the
 * directory and every other user then reads and writes the same databases, and
 * any local user can pre-create the path (or a symlink at it) and wait. Adding
 * the uid gives each account its own path; the caller still creates it with
 * restrictive permissions.
 */
function homelessFallbackDir(kind: string): string {
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  return path.join(os.tmpdir(), uid === undefined ? kind : `${kind}-${uid}`);
}

// ── Data directory ───────────────────────────────────────────────────────────

/**
 * Returns the XDG data directory for akm (`~/.local/share/akm` on Linux/macOS,
 * `%LOCALAPPDATA%\akm\data` on Windows).
 *
 * Holds durable, non-regenerable application data: SQLite databases
 * (`index.db`, `state.db`), `akm.lock`, and current data artifacts.
 * Losing this directory loses history and installed state.
 *
 * Env overrides (in priority order):
 *   AKM_DATA_DIR   — point to any directory
 *   XDG_DATA_HOME  — (Linux/macOS) override the XDG base; akm subdir is appended
 */
export function getDataDir(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  const override = env.AKM_DATA_DIR?.trim();
  if (override) return override;

  // Defense-in-depth: under `bun test`, refuse to fall through to the
  // user's real $XDG_DATA_HOME / ~/.local/share/akm under any condition.
  // Any test that needs a data dir must point it at a mktemp-d directory
  // via XDG_DATA_HOME (or AKM_DATA_DIR). The previous carve-out that only
  // fired when AKM_BUNDLE_DIR was set was a loophole: tests calling
  // openDatabase() or getDbPath() without overriding any env var silently
  // wrote into ~/.local/share/akm/index.db (observed: 4,183-row
  // registry-cache pollution). Item 5 of the 0.8.x critical-review plan.
  if (isUnderBunTest(env) && !env.XDG_DATA_HOME?.trim()) {
    throw testIsolationError();
  }

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) return path.join(localAppData, "akm", "data");

    const userProfile = env.USERPROFILE?.trim();
    if (userProfile) return path.join(userProfile, "AppData", "Local", "akm", "data");

    const appData = env.APPDATA?.trim();
    if (!appData) {
      throw new ConfigError(
        "Unable to determine data directory. Set LOCALAPPDATA, USERPROFILE, or APPDATA.",
        "CONFIG_DIR_UNRESOLVABLE",
      );
    }
    return path.join(appData, "..", "Local", "akm", "data");
  }

  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome) return path.join(xdgDataHome, "akm");

  const home = env.HOME?.trim();
  if (!home) return homelessFallbackDir("akm-data");

  return path.join(home, ".local", "share", "akm");
}

export function getDbPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getDataDir(env), "index.db");
}

export function getIndexWriterLockPath(): string {
  return path.join(getDataDir(), "index.db.write.lock");
}

/**
 * Path to the PID-liveness-only rebuild lock every index build acquires (#956). Distinct from {@link getIndexWriterLockPath}'s
 * `index.db.write.lock`, which is the asset-mutation lease and unrelated to
 * indexing since #872 — this lock never blocks: a build that finds it held
 * steps aside instead of contending with a run already in progress.
 */
export function getIndexRebuildLockPath(): string {
  return path.join(getDataDir(), "index.rebuild.lock");
}

/** Path to the state.db file in $DATA. */
export function getStateDbPathInDataDir(): string {
  return path.join(getDataDir(), "state.db");
}

/** Path to the akm.lock file in $DATA. */
export function getLockfilePath(): string {
  return path.join(getDataDir(), "akm.lock");
}

/** Path to the akm.lock.lck write-sentinel in $DATA. */
export function getLockfileLockPath(): string {
  return path.join(getDataDir(), "akm.lock.lck");
}

/** Where every git bundle akm clones lives: `$DATA/bundles/<name>`. */
export function getBundlesDir(): string {
  return path.join(getDataDir(), "bundles");
}

/** A configured working directory, before applying the bundle's optional root. */
export function workingBundleDir(name: string, entry?: { path?: string; git?: string }): string | undefined {
  return entry?.path ?? (entry?.git && isBundleSlug(name) ? bundleCheckoutDir(name) : undefined);
}

/** The one place a git bundle akm clones lives: `$DATA/bundles/<name>`. */
export function bundleCheckoutDir(name: string): string {
  return path.join(getBundlesDir(), name);
}

export function getRegistryCacheDir(): string {
  return path.join(getCacheDir(), "registry");
}

export function getRegistryIndexCacheDir(): string {
  return path.join(getCacheDir(), "registry-index");
}

// ── State directory ──────────────────────────────────────────────────────────

/**
 * Returns the XDG state directory for akm (`~/.local/state/akm` on
 * Linux/macOS, `%LOCALAPPDATA%\akm\state` on Windows).
 *
 * Per-machine runtime state that is neither durable application data
 * (`$DATA`), a purely regenerable cache (`$CACHE`), nor state that must
 * travel with a bundle's own content (`$STASH/.akm`; see "What May Live in
 * $STASH/.akm" in docs/architecture/internals/storage-locations.md).
 *
 * Env overrides (in priority order):
 *   AKM_STATE_DIR  — point to any directory
 *   XDG_STATE_HOME — (Linux/macOS) override the XDG base; akm subdir is appended
 */
export function getStateDir(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  const override = env.AKM_STATE_DIR?.trim();
  if (override) return override;

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) return path.join(localAppData, "akm", "state");

    const userProfile = env.USERPROFILE?.trim();
    if (userProfile) return path.join(userProfile, "AppData", "Local", "akm", "state");

    const appData = env.APPDATA?.trim();
    if (!appData) {
      throw new ConfigError(
        "Unable to determine state directory. Set LOCALAPPDATA, USERPROFILE, or APPDATA.",
        "CONFIG_DIR_UNRESOLVABLE",
      );
    }
    return path.join(appData, "..", "Local", "akm", "state");
  }

  const xdgStateHome = env.XDG_STATE_HOME?.trim();
  if (xdgStateHome) return path.join(xdgStateHome, "akm");

  const home = env.HOME?.trim();
  if (!home) return homelessFallbackDir("akm-state");

  return path.join(home, ".local", "state", "akm");
}

// ── Per-stash state under $STATE / $CACHE (itlackey/akm#890) ─────────────────

/**
 * Deterministic, filesystem-safe key for machine-local state that belongs to
 * one stash but must not live under `$STASH` itself. Namespaces `$STATE`/
 * `$CACHE` writers by the resolved absolute stash directory, so two stashes on
 * one machine never collide. (`state.db` rows follow a bundle's name instead,
 * §0.2 P8; files here belong to the directory.)
 *
 * Reuses {@link shortHash} (bundle-id.ts) rather than growing a second
 * sha256-truncated-hex helper. `shortHash` trims to 8 hex chars (32
 * bits) — fine at its original call site because a collision only ever
 * shortens a batch-unique slug suffix that a retry loop immediately
 * re-disambiguates. Here there is no such retry loop, but a machine
 * realistically has, at most, a handful to a few dozen distinct stash
 * directories ever registered — 32 bits of digest space makes an accidental
 * collision between two of them astronomically unlikely.
 */
export function getStashStateKey(stashDir: string): string {
  const resolved = path.resolve(stashDir).replace(/\\/g, "/");
  const normalized = IS_WINDOWS ? resolved.toLowerCase() : resolved;
  return shortHash(normalized);
}

function stashScopedDir(base: string, stashDir: string): string {
  return path.join(base, getStashStateKey(stashDir));
}

/**
 * `$STATE/locks/<stash>/` — per-stash operational lock files for the improve
 * pipeline (e.g. `improve.lock`). Moved out of `$STASH/.akm/` (itlackey/akm#890).
 */
export function getStashLocksDir(stashDir: string): string {
  return stashScopedDir(path.join(getStateDir(), "locks"), stashDir);
}

/**
 * The directories this akm resolved, as the `AKM_*` variables that name them, so a
 * child that runs `akm` (an exec unit, an agent CLI) uses the same installation even
 * when the parent found them through `XDG_*_HOME`. `AKM_BUNDLE_DIR` is passed only
 * when the parent set one.
 */
export function akmLocations(): Record<string, string> {
  const locations: Record<string, string> = {
    AKM_CONFIG_DIR: getConfigDir(),
    AKM_DATA_DIR: getDataDir(),
    AKM_CACHE_DIR: getCacheDir(),
    AKM_STATE_DIR: getStateDir(),
  };
  if (process.env.AKM_CONFIG_FILE?.trim()) locations.AKM_CONFIG_FILE = getConfigPath();
  // TODO(0.11:reader-conversions): AKM_BUNDLE_DIR is read here; `akm migrate apply` carries it into config
  // (configFile, `carryBundleDir`). 0.11 stops reading it once migrate has converted installs.
  const bundleDir = getBundleDirOverride();
  if (bundleDir) locations.AKM_BUNDLE_DIR = bundleDir;
  return locations;
}

/** `env` without the `AKM_LAUNCHER_*` variables akm's own launcher set for this process: a nested `akm` gets them from its own launcher. */
export function withoutLauncherVars<T extends NodeJS.ProcessEnv>(env: T): T {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("AKM_LAUNCHER_"))) as T;
}

/**
 * The environment of a process akm starts for the user: akm's own, as the program
 * has it when the user runs it from their shell, with {@link akmLocations} set over
 * it. akm filters nothing of the user's, and omits only the `AKM_LAUNCHER_*` variables its own launcher set for
 * this process: a nested `akm` gets them from its own launcher. `host` is the environment akm runs in.
 */
export function childProcessEnv(host: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const inherited: Record<string, string> = {};
  for (const [name, value] of Object.entries(withoutLauncherVars(host))) {
    if (value !== undefined) inherited[name] = value;
  }
  return { ...inherited, ...akmLocations() };
}

// ── Scheduled-task runtime directory (logs; run history lives in state.db) ───

export function getTaskLogDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getCacheDir(env), "tasks", "logs");
}

/** Per-run `akm improve` / `akm index` log files: flat `<ISO>.log` files under `$CACHE/logs/<kind>`. */
export function getRunLogDir(kind: "improve" | "index"): string {
  return path.join(getCacheDir(), "logs", kind);
}

// ── Default stash directory ──────────────────────────────────────────────────

export function getDefaultStashDir(env: NodeJS.ProcessEnv = process.env): string {
  // TODO(0.11:reader-conversions): AKM_BUNDLE_DIR is read here; `akm migrate apply` carries it into config
  // (configFile, `carryBundleDir`). 0.11 stops reading it once migrate has converted installs.
  const override = getBundleDirOverride(env);
  if (override) return override;

  if (IS_WINDOWS) {
    const userProfile = env.USERPROFILE?.trim();
    if (userProfile) return path.join(userProfile, "Documents", "akm");
    return path.join("C:\\", "akm");
  }

  const home = env.HOME?.trim();
  if (!home) {
    throw new ConfigError("Unable to determine default bundle directory. Set HOME.", "STASH_DIR_NOT_FOUND");
  }
  return path.join(home, "akm");
}

// ── Stash directory safety check (#473) ──────────────────────────────────────

/**
 * Refuse stashDir values that would clobber a sensitive system path or the
 * user's home directory itself. Called from `akm init`, `akm setup`, and the
 * setup-wizard validator before any disk write.
 *
 * Refuses:
 *   - The filesystem root (`/` or Windows drive root `C:\`)
 *   - Common system roots (`/etc`, `/var`, `/usr`, `/usr/local`, `/opt`,
 *     `/sys`, `/proc`, `/boot`, `/bin`, `/sbin`, `/lib`, `/lib64`, `/dev`,
 *     `/run`, `/home`, `/root`, `/mnt`, `/media`,
 *     `/Library`, `/System`, `/Applications`)
 *   - The user's home directory itself (exact match — subdirs are fine)
 *   - User-data dotfile parents: `~/.config`, `~/.local`, `~/.cache`,
 *     `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.docker`,
 *     and the macOS/Windows `~/Documents` and `~/Downloads` parents
 *
 * Subdirectories of any refused path are allowed (so `~/.local/share/akm-test`
 * is fine even though `~/.local` is refused). This catches fat-finger
 * `--dir /` or `--dir ~` without preventing legitimate nested use.
 */
export function assertSafeStashDir(stashDir: string, env: NodeJS.ProcessEnv = process.env): void {
  const resolved = path.resolve(stashDir);

  // Filesystem root — POSIX and Windows drive roots.
  if (resolved === "/" || /^[A-Za-z]:[\\/]?$/.test(resolved)) {
    throw new ConfigError(
      `Refusing stashDir at filesystem root (${resolved}). Pick a subdirectory like ~/akm.`,
      "UNSAFE_STASH_DIR",
    );
  }

  // System directories — exact match only.
  const SYSTEM_ROOTS = new Set([
    "/etc",
    "/var",
    "/usr",
    "/usr/local",
    "/opt",
    "/sys",
    "/proc",
    "/boot",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
    "/dev",
    "/run",
    "/home",
    "/root",
    "/mnt",
    "/media",
    "/Library",
    "/System",
    "/Applications",
  ]);
  if (SYSTEM_ROOTS.has(resolved)) {
    throw new ConfigError(
      `Refusing stashDir at system path (${resolved}). Pick a path inside your home directory.`,
      "UNSAFE_STASH_DIR",
    );
  }

  if (resolved === "/var/tmp") {
    warnOnce(
      "stash-dir:var-tmp",
      `Stash directory is at ${resolved}, a shared scratch directory system cleanup jobs may periodically empty; using it as configured.`,
    );
  }

  // User home — exact match only. Subdirs (~/akm, ~/work/stash) are fine.
  // Check BOTH the env-controlled home and the OS-reported home, so the
  // refusal can't be bypassed by unsetting HOME, and so it still fires
  // under bun test (which isolates HOME to a tempdir while os.homedir()
  // still returns the real user's home).
  const candidateHomes = new Set<string>();
  const envHome = (env.HOME ?? env.USERPROFILE)?.trim();
  if (envHome) candidateHomes.add(path.resolve(envHome));
  try {
    const osHome = os.homedir();
    if (osHome) candidateHomes.add(path.resolve(osHome));
  } catch {
    // os.homedir() can throw on misconfigured systems; ignore.
  }

  const CREDENTIAL_USER_PARENTS = [".config", ".local", ".cache", ".ssh", ".gnupg", ".aws", ".kube", ".docker"];
  const PLAIN_USER_DATA_PARENTS = ["Documents", "Downloads", "AppData"];

  for (const home of candidateHomes) {
    if (resolved === home) {
      throw new ConfigError(
        `Refusing stashDir at your home directory (${resolved}). Pick a subdirectory like ~/akm.`,
        "UNSAFE_STASH_DIR",
      );
    }
    for (const sub of CREDENTIAL_USER_PARENTS) {
      if (resolved === path.join(home, sub)) {
        throw new ConfigError(
          `Refusing stashDir at sensitive user directory (${resolved}). Pick a subdirectory or a dedicated workspace.`,
          "UNSAFE_STASH_DIR",
        );
      }
    }
    for (const sub of PLAIN_USER_DATA_PARENTS) {
      if (resolved === path.join(home, sub)) {
        warnOnce(
          `stash-dir:plain-user-data:${sub}`,
          `Stash directory is at ${resolved}, your ${sub} folder; using it as configured, though it is usually a large, unrelated-content directory to index.`,
        );
      }
    }
  }
}
