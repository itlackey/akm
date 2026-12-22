// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The migration floor: the oldest release whose install `akm migrate apply` converts. An install below it is refused
 * before any step runs, so it is never half-migrated. Raising it: docs/maintainers/release-checklist.md.
 */

export const MIGRATION_FLOOR = {
  version: "0.9.32",
  /** The last release that migrates an older install up to the floor. */
  bridge: "0.9.32",
  /** How many state.db migrations an install at the floor has applied: 29 from 0.9.17 on, 27 in 0.9.15 and 0.9.16. */
  stateLedgerLength: 29,
} as const;

/** The config keys of the source layout akm wrote before the floor. */
export const PRE_FLOOR_CONFIG_KEYS = ["stashDir", "sources", "installed"] as const;

/** The one remedy text. Every refusal of data older than the floor uses it. */
export function belowFloorRemedy(what: string): string {
  const { version, bridge } = MIGRATION_FLOOR;
  return (
    `${what} was written by an akm older than ${version}, which this akm does not migrate. ` +
    `Install akm ${bridge} (npm i -g akm-cli@${bridge}), run \`akm migrate apply\`, then upgrade again.`
  );
}
