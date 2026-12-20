// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The migration floor: the oldest release whose install `akm migrate apply` converts. An install below it is refused
 * before any step runs, so it is never half-migrated. Raising it: docs/maintainers/release-checklist.md.
 */

import { parseConfigText, readConfigText } from "../core/config/config-io";
import { rethrowIfTestIsolationError } from "../core/errors";
import { belowFloorRemedy, MIGRATION_FLOOR, PRE_FLOOR_CONFIG_KEYS } from "../core/migration-floor";
import { getConfigPath, getStateDbPathInDataDir } from "../core/paths";
import { stateLedgerLength } from "../storage/state-db";

function hasPreFloorConfigKey(configPath: string): boolean {
  const text = readConfigText(configPath);
  if (text === undefined) return false;
  const raw = parseConfigText(text, configPath);
  return PRE_FLOOR_CONFIG_KEYS.some((key) => raw[key] !== undefined);
}

/** A file that cannot be read is not judged here: its own step reads it and reports why. */
function readable<T>(read: () => T, unreadable: T): T {
  try {
    return read();
  } catch (error) {
    rethrowIfTestIsolationError(error);
    return unreadable;
  }
}

/**
 * Read-only. The refusal for an install below the floor, or undefined. 0.9.17 to 0.9.31 write the same state.db ledger
 * and the same config shapes as 0.9.32, so an install that last ran one of them is not told apart from one at the floor.
 */
export function belowFloor(): string | undefined {
  const dbPath = getStateDbPathInDataDir();
  const ledger = readable(() => stateLedgerLength(dbPath), 0);
  if (ledger > 0 && ledger < MIGRATION_FLOOR.stateLedgerLength) {
    return belowFloorRemedy(`The state database ${dbPath}`);
  }
  const configPath = getConfigPath();
  if (readable(() => hasPreFloorConfigKey(configPath), false)) return belowFloorRemedy(`The config ${configPath}`);
  return undefined;
}
