// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Resolves and fetches the previously published `akm-cli` release used as
 * the upgrade rehearsal's starting point.
 */

import fs from "node:fs";
import path from "node:path";
import { parse as parseSemver, gt as semverGt } from "semver";
import { type CommandRunner, parsePackedTarball, runCommand } from "../../../scripts/package-install";
import { MIGRATION_FLOOR } from "../../../src/migrate/floor";
import { withNpmNetworkRetry } from "../../_helpers/npm-network-retry";

const PACKAGE_NAME = "akm-cli";

/**
 * Releases kept as origins while the migration floor is below them, each for an on-disk shape no later origin writes.
 * Scheduler rows by release: 0.9.15 and older name a `--scheduler-context` descriptor; 0.9.17-alpha.7 to 0.10.261130
 * run `task run <id> --bundle <bundle> --scheduled`; 0.10.261131 to 0.10.261134 run `task run <ref> --scheduled`;
 * 0.10.261135 on run `run <ref> --scheduled`. Per-task rows stay the default through 0.10.
 */
const MILESTONES = [
  {
    version: "0.9.32",
    why: "the last 0.9: the full engines form, and rows that run `task run <id> --bundle <bundle>`",
  },
  {
    version: "0.10.261134",
    why: "the last release whose per-task rows run `task run <ref> --scheduled`, the argv 0.11 removes",
  },
] as const;

/**
 * Every upgrade origin the rehearsal drives against the candidate: the migration floor (`src/migrate/floor.ts`), the
 * milestones above it, then `"previous"`, the highest stable release below the candidate. Raising the floor drops the
 * origins below it; the Release workflow's matrix and the required checks (`scripts/github-settings.ts`) follow.
 */
export function upgradeOrigins(floor: string = MIGRATION_FLOOR.version): string[] {
  return [floor, ...MILESTONES.map((milestone) => milestone.version).filter((v) => semverGt(v, floor)), "previous"];
}

/** `AKM_UPGRADE_FROM` overrides ONLY the `"previous"` origin; the numbered origins are fixed. */
export async function resolveUpgradeOriginVersion(
  origin: string,
  candidateVersion: string,
  runner: CommandRunner = runCommand,
): Promise<string> {
  if (origin !== "previous") return origin;
  return resolvePreviousReleaseVersion(candidateVersion, runner);
}

/**
 * Resolve the previous release version: `AKM_UPGRADE_FROM` overrides;
 * otherwise the highest STABLE (no prerelease suffix) version below the
 * candidate's own `package.json` version, read from the real registry.
 */
export async function resolvePreviousReleaseVersion(
  candidateVersion: string,
  runner: CommandRunner = runCommand,
): Promise<string> {
  const override = process.env.AKM_UPGRADE_FROM?.trim();
  if (override) {
    if (!parseSemver(override)) throw new Error(`AKM_UPGRADE_FROM is not a valid version: ${override}`);
    return override;
  }

  let stdout: string;
  try {
    const result = await withNpmNetworkRetry(runner)(["npm", "view", PACKAGE_NAME, "versions", "--json"], {
      cwd: process.cwd(),
    });
    stdout = result.stdout;
  } catch (error) {
    throw new Error(
      `AKM_UPGRADE_REHEARSAL=1 could not resolve the previous release: \`npm view ${PACKAGE_NAME} versions\` failed ` +
        `(check network connectivity to the npm registry, or set AKM_UPGRADE_FROM=<version> to skip resolution). ` +
        `Underlying error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let versions: unknown;
  try {
    versions = JSON.parse(stdout);
  } catch {
    throw new Error(`\`npm view ${PACKAGE_NAME} versions --json\` did not return valid JSON: ${stdout.slice(0, 200)}`);
  }
  if (!Array.isArray(versions)) {
    throw new Error(`\`npm view ${PACKAGE_NAME} versions --json\` returned a single version, expected an array`);
  }

  const candidate = parseSemver(candidateVersion);
  if (!candidate) throw new Error(`Candidate package.json version is not valid semver: ${candidateVersion}`);

  let best: { raw: string; major: number; minor: number; patch: number } | undefined;
  for (const raw of versions) {
    if (typeof raw !== "string") continue;
    const parsed = parseSemver(raw);
    if (!parsed || parsed.prerelease.length > 0) continue; // stable only
    if (parsed.compare(candidate) >= 0) continue; // strictly below the candidate
    if (!best || parsed.compare(parseSemver(best.raw) ?? parsed) > 0) {
      best = { raw, major: parsed.major, minor: parsed.minor, patch: parsed.patch };
    }
  }
  if (!best) {
    throw new Error(
      `AKM_UPGRADE_REHEARSAL=1 found no published stable ${PACKAGE_NAME} version below ${candidateVersion} on the ` +
        "registry. Set AKM_UPGRADE_FROM=<version> to pin one explicitly.",
    );
  }
  return best.raw;
}

/**
 * Fetch (and cache) the previous release's npm tarball. Cached under
 * `<cacheRoot>/previous-release/<version>/` so repeat runs do not hit the
 * network.
 */
export async function fetchPreviousReleaseTarball(
  version: string,
  cacheRoot: string,
  runner: CommandRunner = runCommand,
): Promise<string> {
  const cacheDir = path.join(cacheRoot, "previous-release", version);
  fs.mkdirSync(cacheDir, { recursive: true });

  const existing = fs.readdirSync(cacheDir).filter((name) => name.endsWith(".tgz"));
  if (existing.length === 1) return path.join(cacheDir, existing[0] as string);
  if (existing.length > 1) {
    throw new Error(`Multiple cached tarballs for ${PACKAGE_NAME}@${version} in ${cacheDir}; clear it and retry.`);
  }

  let stdout: string;
  try {
    const result = await withNpmNetworkRetry(runner)(
      ["npm", "pack", "--ignore-scripts", "--json", "--pack-destination", cacheDir, `${PACKAGE_NAME}@${version}`],
      { cwd: cacheDir },
    );
    stdout = result.stdout;
  } catch (error) {
    throw new Error(
      `AKM_UPGRADE_REHEARSAL=1 could not fetch ${PACKAGE_NAME}@${version} (check network connectivity to the npm ` +
        `registry). Underlying error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parsePackedTarball(stdout, cacheDir);
}
