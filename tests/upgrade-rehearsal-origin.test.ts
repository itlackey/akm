// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `upgradeOrigins`/`resolveUpgradeOriginVersion` with an
 * injected `CommandRunner` — no real `npm`/network, unlike the gated
 * `AKM_UPGRADE_REHEARSAL=1` suite these feed.
 */

import { describe, expect, test } from "bun:test";
import type { CommandRunner } from "../scripts/package-install";
import { MIGRATION_FLOOR } from "../src/core/migration-floor";
import { resolveUpgradeOriginVersion, upgradeOrigins } from "./integration/upgrade-rehearsal/previous-release";

describe("upgradeOrigins / resolveUpgradeOriginVersion", () => {
  test("the migration floor, the milestones above it, then the previous release", () => {
    expect(MIGRATION_FLOOR.version).toBe("0.9.32");
    expect(upgradeOrigins()).toEqual(["0.9.32", "0.10.261134", "previous"]);
  });

  test("raising the floor drops the origins below it", () => {
    expect(upgradeOrigins("0.10.261134")).toEqual(["0.10.261134", "previous"]);
    expect(upgradeOrigins("0.11.0")).toEqual(["0.11.0", "previous"]);
  });

  test.each(upgradeOrigins().filter((origin) => origin !== "previous"))(
    'the "%s" origin is fixed and never calls the runner',
    async (origin) => {
      const runner: CommandRunner = () => {
        throw new Error("should not be called for a fixed origin");
      };
      expect(await resolveUpgradeOriginVersion(origin, "0.10.261020", runner)).toBe(origin);
    },
  );

  test('the "previous" origin resolves dynamically, delegating to resolvePreviousReleaseVersion', async () => {
    const runner: CommandRunner = async (args) => {
      expect(args).toEqual(["npm", "view", "akm-cli", "versions", "--json"]);
      return { stdout: JSON.stringify(["0.9.14", "0.9.15", "0.9.16", "0.9.17"]), stderr: "" };
    };
    expect(await resolveUpgradeOriginVersion("previous", "0.9.17", runner)).toBe("0.9.16");
  });
});
