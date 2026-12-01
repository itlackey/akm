// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The migration floor: the oldest release whose install `akm migrate apply` converts. An install below it is refused
 * before any step runs, so it is never half-migrated. Raising it: docs/maintainers/release-checklist.md.
 */

import fs from "node:fs";
import { parseConfigText, readConfigText } from "../core/config/config-io";
import { rethrowIfTestIsolationError } from "../core/errors";
import { getConfigPath, getStateDbPathInDataDir } from "../core/paths";
import { openDatabase } from "../storage/database";
import { migrationLedgerExists } from "../storage/sqlite-migrations";
import { applyReadonlyPragmas } from "../storage/sqlite-pragmas";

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

function stateLedgerLength(dbPath: string): number {
  if (!fs.existsSync(dbPath)) return 0;
  const db = openDatabase(dbPath, { readonly: true, create: false });
  try {
    applyReadonlyPragmas(db);
    if (!migrationLedgerExists(db)) return 0;
    return (db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count;
  } finally {
    db.close();
  }
}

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
