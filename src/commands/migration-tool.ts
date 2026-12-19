// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { spawnSync } from "node:child_process";
import type { UpgradeResponse } from "../sources/types";
import { resolveAkmInvocation } from "../tasks/resolve-akm-bin";

/** The installed akm's exit status and captured output. */
export interface InstalledAkmResult {
  status: number;
  stdout: string;
  stderr: string;
}

/**
 * Run the akm at this akm's own location with `args` and capture its output: after `akm upgrade`'s install step, that
 * is the new akm, while this process is still the old one, so its `akm migrate apply` is the migrator the new akm
 * needs. The location is the one the scheduler registers (`resolveAkmInvocation`): the standalone binary, the package
 * launcher, or the checkout entry.
 */
export async function runInstalledAkm(args: readonly string[]): Promise<InstalledAkmResult> {
  const [command, ...prefix] = resolveAkmInvocation().argv;
  if (!command) throw new Error("Cannot resolve the installed akm.");
  const result = spawnSync(command, [...prefix, ...args], {
    encoding: "utf8",
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw new Error(`Cannot start the installed akm (${command}): ${result.error.message}`);
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * `akm migrate apply`, spawned so it is whichever akm is on disk NOW: after a
 * successful install, the new one. Its JSON plan becomes the response's
 * `migration`. A migrator that could not run or print a plan reports `failed`
 * with its error text instead of throwing, so the install outcome the caller
 * is about to report is never lost behind it.
 */
export async function runMigrationStep(
  runTool: typeof runInstalledAkm,
): Promise<NonNullable<UpgradeResponse["migration"]>> {
  let result: Awaited<ReturnType<typeof runInstalledAkm>>;
  try {
    result = await runTool(["migrate", "apply", "--format", "json"]);
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
  const line = result.stdout.trim();
  try {
    // The output pipeline adds `ok` to the plan; the migration is the plan alone.
    const { ok: _ok, ...plan } = JSON.parse(line) as { status?: unknown } & Record<string, unknown>;
    if (plan.status === "current" || plan.status === "ready" || plan.status === "blocked") {
      return plan as NonNullable<UpgradeResponse["migration"]>;
    }
  } catch {
    // Not a plan; reported below with whatever the migrator did say.
  }
  return { status: "failed", error: result.stderr.trim() || line || `akm migrate apply exited ${result.status}` };
}
