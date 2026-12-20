// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Setup-time agent CLI detection.
 *
 * Probes every known/configured agent profile by checking `which <bin>` on
 * PATH. Detection does **not** call `<bin> --version` — that would execute the
 * binary, which is unnecessarily side-effectful for detection. The presence of
 * the binary on PATH is sufficient signal; the spawn wrapper handles failures
 * at run-time. A program's version is asked separately, by {@link probeVersion}.
 *
 * Tests inject a fake `whichFn` so detection branches can be exercised
 * without poking at the real PATH.
 */
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AkmConfig } from "../../core/config/config";
import { childProcessEnv } from "../../core/paths";
import { type AgentProfile, getBuiltinAgentProfile, listBuiltinAgentProfiles } from "./profiles";

/** Function signature for a binary lookup probe. */
export type WhichFn = (bin: string) => string | undefined;

/**
 * Default PATH lookup. Walks `process.env.PATH` and returns the first
 * existing executable file. Returns `undefined` when the bin is not on
 * PATH or the env is empty.
 *
 * `process.env.PATH` is split on the platform-correct delimiter. On Windows
 * agent CLIs install as extension-bearing shims (`claude.cmd`, `q.exe`), so
 * each PATH entry is probed for the bare name AND for `<bin><ext>` over
 * PATHEXT — an exact-match-only probe reports every agent CLI as missing
 * there, which silently hides the "installed CLI agent" option during setup.
 */
export function defaultWhich(bin: string, envSource: NodeJS.ProcessEnv = process.env): string | undefined {
  // Computed once per call — not per PATH entry — since it never varies.
  const suffixes = executableSuffixes(envSource);
  if (!bin || bin.includes("/") || bin.includes("\\")) {
    // Absolute / relative paths: caller already specified location.
    for (const suffix of suffixes) {
      const candidate = bin + suffix;
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* try the next extension */
      }
    }
    return undefined;
  }
  const pathVar = envSource.PATH ?? envSource.Path ?? envSource.path ?? "";
  if (!pathVar) return undefined;
  const sep = pathVar.includes(";") && !pathVar.includes(":") ? ";" : path.delimiter;
  for (const dir of pathVar.split(sep)) {
    if (!dir) continue;
    const base = path.join(dir, bin);
    for (const suffix of suffixes) {
      const candidate = base + suffix;
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && !isVsCodeCopilotLauncher(candidate)) return candidate;
      } catch {
        /* keep walking */
      }
    }
  }
  return undefined;
}

/**
 * VS Code's Linux package links `copilot` on PATH to its `bin/copilot-shim/copilot`, which offers to install GitHub
 * Copilot CLI when it is missing and cannot do agent work itself. Detection skips it and keeps walking PATH.
 */
function isVsCodeCopilotLauncher(file: string): boolean {
  return path.basename(path.dirname(fs.realpathSync(file))) === "copilot-shim";
}

export interface VersionProbeResult {
  version?: string;
  /** A launch failure or interruption, not merely an unsupported --version flag. */
  error?: string;
}

/** The one version probe, retaining launch failures for callers reporting readiness. */
export function probeVersion(
  bin: string,
  timeoutMs: number,
  spawn: typeof childProcess.spawnSync = childProcess.spawnSync,
): VersionProbeResult {
  const result = spawn(bin, ["--version"], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    // Passed explicitly: Bun 1.3 gives a child the process's environment as it was at startup otherwise.
    env: childProcessEnv(),
    windowsHide: true,
  });
  if (result.error) return { error: result.error.message };
  if (result.signal) return { error: `Version probe ended with ${result.signal}` };
  if (result.status === null) return { error: "Version probe did not exit" };
  if (result.status !== 0) return {};
  return { version: String(result.stdout ?? "").trim() };
}

/** Windows PATHEXT default, used when the env carries no explicit list. */
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/**
 * Executable suffixes to try for each candidate path, bare name (`""`) first
 * so POSIX resolution is byte-for-byte unchanged. Extensions are appended only
 * on win32 or when the env supplies PATHEXT (which is also the seam tests use
 * to cover Windows resolution from a POSIX runner).
 */
/**
 * Script shims that `child_process.spawn` cannot execute directly on Windows.
 *
 * Node refuses to spawn `.bat`/`.cmd` without a shell (the CVE-2024-27980
 * hardening), so a detection that returns one of these reports an agent as
 * available that dispatch then fails to launch. They stay in the candidate
 * list — a shim is better than reporting the CLI as missing — but they sort
 * last, so a real `.exe` next to `claude.cmd` wins.
 */
const NON_SPAWNABLE_SUFFIXES = new Set([".cmd", ".bat"]);

function executableSuffixes(envSource: NodeJS.ProcessEnv): string[] {
  const pathext = envSource.PATHEXT ?? envSource.Pathext ?? envSource.pathext;
  if (process.platform !== "win32" && !pathext) return [""];
  const exts = (pathext ?? DEFAULT_PATHEXT)
    .split(";")
    .map((ext) => ext.trim())
    .filter(Boolean)
    .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`));
  const directlySpawnable = exts.filter((ext) => !NON_SPAWNABLE_SUFFIXES.has(ext.toLowerCase()));
  const shims = exts.filter((ext) => NON_SPAWNABLE_SUFFIXES.has(ext.toLowerCase()));
  return ["", ...directlySpawnable, ...shims];
}

/** Result of probing one profile during setup. */
export interface AgentDetectionResult {
  /** Profile name. */
  name: string;
  /** Bin checked on PATH. */
  bin: string;
  /** Resolved path on PATH, or `undefined` when not found. */
  resolvedPath?: string;
  /** True iff the binary was found. */
  available: boolean;
}

// ── Test seam ────────────────────────────────────────────────────────────────
// Swap-and-restore override. Inert in production; only tests call the setter.
interface AgentDetectOverridesForTests {
  detectAgentCliProfiles?: typeof detectAgentCliProfiles;
}
let detectOverrides: AgentDetectOverridesForTests | undefined;

/** TEST-ONLY. Swap the detection implementations; pass undefined to restore. */
export function _setAgentDetectForTests(fakes?: AgentDetectOverridesForTests): void {
  detectOverrides = fakes;
}

/**
 * Probe every resolvable agent profile (built-ins plus user overrides)
 * for an installed CLI.
 *
 * @param agent  Optional `agent` config block. When omitted we probe the
 *               built-ins.
 * @param whichFn  Binary lookup. Tests should inject a stub.
 */
export function detectAgentCliProfiles(agent?: AkmConfig, whichFn: WhichFn = defaultWhich): AgentDetectionResult[] {
  if (detectOverrides?.detectAgentCliProfiles) return detectOverrides.detectAgentCliProfiles(agent, whichFn);
  const profilesByName = new Map(Object.values(listBuiltinAgentProfiles()).map((profile) => [profile.name, profile]));
  for (const [name, harness] of Object.entries(agent?.harnesses ?? {})) {
    const platform = harness.platform ?? name;
    const builtin = getBuiltinAgentProfile(platform);
    profilesByName.set(name, {
      name,
      platform,
      bin: harness.bin ?? builtin?.bin ?? platform,
      args: harness.args ?? builtin?.args ?? [],
      stdio: "captured",
    });
  }
  const profiles = [...profilesByName.values()];
  return profiles.map((profile) => probeProfile(profile, whichFn));
}

function probeProfile(profile: AgentProfile, whichFn: WhichFn): AgentDetectionResult {
  const resolved = whichFn(profile.bin);
  return {
    name: profile.name,
    bin: profile.bin,
    available: Boolean(resolved),
    ...(resolved ? { resolvedPath: resolved } : {}),
  };
}
