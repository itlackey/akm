// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * An install below the migration floor is blocked before any step: `akm migrate status` and `apply` exit 1 with the one
 * remedy as the only blocker, and no file in the home changes. An install at the floor is migrated as usual.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { belowFloorRemedy, MIGRATION_FLOOR } from "../../../src/core/migration-floor";
import { openDatabase } from "../../../src/storage/database";
import { runMigrations } from "../../../src/storage/sqlite-migrations";
import { STATE_MIGRATIONS } from "../../../src/storage/state/migrations";
import { getStateDbPath } from "../../../src/storage/state-db";
import { runCliCapture } from "../../_helpers/cli";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
beforeEach(() => {
  storage = withIsolatedAkmStorage();
});
afterEach(() => {
  storage.cleanup();
});

/** Every file under the home, by path, with its content hash. */
function hashHome(): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const name of fs.readdirSync(storage.root, { recursive: true, encoding: "utf8" })) {
    const file = path.join(storage.root, name);
    if (fs.statSync(file).isFile()) hashes[name] = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  }
  return hashes;
}

function seedStateLedger(length: number): string {
  const file = getStateDbPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDatabase(file);
  try {
    runMigrations(db, STATE_MIGRATIONS.slice(0, length));
  } finally {
    db.close();
  }
  return file;
}

function configPath(): string {
  return path.join(storage.configDir, "akm", "config.json");
}

async function expectBlockedWithNoChange(remedy: string): Promise<void> {
  const before = hashHome();
  for (const command of ["status", "apply"]) {
    const result = await runCliCapture(["migrate", command, "--format", "json"]);
    expect(result.code, result.stderr).toBe(1);
    // The plan holds nothing but the refusal: no step ran. `ok` is the output pipeline's, on any exit 1.
    expect(JSON.parse(result.stdout)).toEqual({ ok: false, schemaVersion: 1, status: "blocked", blockers: [remedy] });
    expect(hashHome()).toEqual(before);
  }
}

describe("below the migration floor", () => {
  test("a state.db with one migration fewer than the floor's ledger is blocked and changes no file", async () => {
    const file = seedStateLedger(MIGRATION_FLOOR.stateLedgerLength - 1);

    await expectBlockedWithNoChange(belowFloorRemedy(`The state database ${file}`));
  });

  test("a config with stashDir is blocked and changes no file", async () => {
    fs.writeFileSync(configPath(), JSON.stringify({ configVersion: "0.9.0", stashDir: storage.stashDir }));

    await expectBlockedWithNoChange(belowFloorRemedy(`The config ${configPath()}`));
  });

  test("the remedy names the bridge release", () => {
    expect(belowFloorRemedy("This config")).toBe(
      `This config was written by an akm older than ${MIGRATION_FLOOR.version}, which this akm does not migrate. ` +
        `Install akm ${MIGRATION_FLOOR.bridge} (npm i -g akm-cli@${MIGRATION_FLOOR.bridge}), run \`akm migrate apply\`, then upgrade again.`,
    );
  });
});

describe("at the migration floor", () => {
  test("a state.db with the floor's ledger is not blocked, and apply brings it current", async () => {
    seedStateLedger(MIGRATION_FLOOR.stateLedgerLength);
    const pending = STATE_MIGRATIONS.slice(MIGRATION_FLOOR.stateLedgerLength).map((migration) => migration.id);

    const status = await runCliCapture(["migrate", "status", "--format", "json"]);
    expect(status.code, status.stderr).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({
      status: "ready",
      blockers: [],
      stateMigrations: { pending },
    });

    const applied = await runCliCapture(["migrate", "apply", "--format", "json"]);
    expect(applied.code, applied.stderr).toBe(0);
    expect(JSON.parse(applied.stdout)).toMatchObject({ status: "current", stateMigrations: { applied: pending } });
  });
});
