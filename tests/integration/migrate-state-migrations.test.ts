// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm-migrate` runs every migration in one plan, in order: config.json in
 * its current shape, pending state.db migrations, then the steps over files
 * and records. These prove the two steps the CLI proper refuses to do on its
 * own -- the config rewrite (retired keys dropped), and the
 * `031-bundle-id-columns` state migration an ordinary open refuses (#895).
 *
 * Integration: seeds and opens a real state.db under an isolated data dir.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, resetConfigCache } from "../../src/core/config/config";
import { belowFloorRemedy, MIGRATION_FLOOR } from "../../src/core/migration-floor";
import { _resetWarnOnceForTests, _setWarnSinkForTests } from "../../src/core/warn";
import { runMigration } from "../../src/migrate/run";
import { openDatabase } from "../../src/storage/database";
import { runMigrations } from "../../src/storage/sqlite-migrations";
import { STATE_MIGRATIONS } from "../../src/storage/state/migrations";
import { getStateDbPath, openStateDatabase } from "../../src/storage/state-db";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";

// The ledger of an install at the migration floor: an older one is refused before any step (floor.test.ts).
const AT_FLOOR = STATE_MIGRATIONS.slice(0, MIGRATION_FLOOR.stateLedgerLength);
const PENDING = STATE_MIGRATIONS.slice(AT_FLOOR.length).map((migration) => migration.id);
// The first pending migration that drops schema: apply copies state.db before it.
const DESTRUCTIVE = "031-bundle-id-columns";

let storage: IsolatedAkmStorage;
beforeEach(() => {
  storage = withIsolatedAkmStorage();
  resetConfigCache();
});
afterEach(() => {
  resetConfigCache();
  storage.cleanup();
});

/** A state.db whose ledger is the floor's, with the `stash_dir` columns 031 renames. */
function seedAtFloor(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const seeded = openDatabase(file);
  runMigrations(seeded, AT_FLOOR);
  seeded.close();
}

function proposalColumns(file: string): string[] {
  const db = openDatabase(file, { readonly: true });
  try {
    return (db.prepare("PRAGMA table_info(proposals)").all() as { name: string }[]).map((column) => column.name);
  } finally {
    db.close();
  }
}

function ledgerLength(file: string): number {
  const db = openDatabase(file, { readonly: true });
  try {
    return (db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count;
  } finally {
    db.close();
  }
}

function stateDbOpens(file: string): boolean {
  try {
    openStateDatabase(file).close();
    return true;
  } catch {
    return false;
  }
}

/** A config on the legacy `stashDir`/`sources[]` shape, pointing `stashDir` at an existing dir. */
function writeLegacySourceShapeConfig(configDir: string, stashDir: string): string {
  const configPath = path.join(configDir, "akm", "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      configVersion: "0.9.0",
      stashDir,
      sources: [{ type: "git", url: "https://example.com/team.git", name: "team" }],
    }),
  );
  return configPath;
}

/** A config carrying a retired top-level key, a live and a retired `experimental.*` key. */
function writeRetiredConfigKeysConfig(configDir: string): string {
  const configPath = path.join(configDir, "akm", "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      configVersion: "0.9.0",
      llm: { model: "gpt-4" },
      experimental: { improveAutonomy: true, workflowEngine: true },
    }),
  );
  return configPath;
}

test("status names the pending state migrations without applying them", async () => {
  const file = getStateDbPath();
  seedAtFloor(file);

  const plan = await runMigration({ apply: false });

  expect(plan.stateMigrations).toEqual({ pending: PENDING });
  // Pending state reads as "ready" (apply would change state.db), never "blocked".
  expect(plan.status).toBe("ready");
  expect(ledgerLength(file)).toBe(AT_FLOOR.length);
});

test("apply applies the pending state migrations, with the safety copy, and the later steps then open state.db", async () => {
  const file = getStateDbPath();
  seedAtFloor(file);
  expect(PENDING).toContain(DESTRUCTIVE);

  const plan = await runMigration({ apply: true });

  const state = plan.stateMigrations as { applied: string[]; safetyCopyPath?: string };
  expect(state.applied).toEqual(PENDING);
  expect(state.safetyCopyPath).toMatch(new RegExp(`state\\.db\\.pre-${DESTRUCTIVE}\\.`));
  expect(fs.existsSync(state.safetyCopyPath as string)).toBe(true);
  expect(ledgerLength(file)).toBe(STATE_MIGRATIONS.length);
  expect(stateDbOpens(file)).toBe(true);
  expect(plan.status).toBe("current");
  // The verified safety copy is the database as it was before the destructive migration.
  expect(ledgerLength(state.safetyCopyPath as string)).toBe(AT_FLOOR.length);
  expect(proposalColumns(state.safetyCopyPath as string)).toContain("stash_dir");
  expect(proposalColumns(file)).not.toContain("stash_dir");
});

test("apply is idempotent: a second run reports nothing pending and takes no copy", async () => {
  const file = getStateDbPath();
  seedAtFloor(file);
  await runMigration({ apply: true });

  const again = await runMigration({ apply: true });

  expect(again.stateMigrations).toEqual({ applied: [] });
  expect(fs.readdirSync(path.dirname(file)).filter((name) => name.includes(".bak"))).toHaveLength(1);
});

test("dry-run reports the pending state migrations and applies nothing", async () => {
  const file = getStateDbPath();
  seedAtFloor(file);

  const plan = await runMigration({ apply: false });

  expect(plan.stateMigrations).toEqual({ pending: PENDING });
  expect(plan.status).toBe("ready");
  expect(ledgerLength(file)).toBe(AT_FLOOR.length);
});

test("dry-run reports a pending retired top-level and nested key removal, leaving the config file unchanged", async () => {
  const configPath = writeRetiredConfigKeysConfig(storage.configDir);

  const plan = await runMigration({ apply: false });

  expect(plan.configFile).toMatchObject({ changed: true, applied: false });
  expect(plan.configFile?.keys).toEqual(expect.arrayContaining(["experimental", "llm"]));
  // apply will rewrite config.json, so the preview must not claim "current".
  expect(plan.status).toBe("ready");
  const written = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    llm: unknown;
    experimental: Record<string, unknown>;
  };
  expect(written.llm).toEqual({ model: "gpt-4" });
  expect(written.experimental).toEqual({ improveAutonomy: true, workflowEngine: true });
});

test("apply removes the retired top-level and nested keys, keeps the live one, and the next loadConfig warns nothing about it", async () => {
  const configPath = writeRetiredConfigKeysConfig(storage.configDir);

  const plan = await runMigration({ apply: true });

  expect(plan.configFile?.applied).toBe(true);
  expect(plan.configFile?.keys).toEqual(expect.arrayContaining(["experimental", "llm"]));
  const written = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    llm?: unknown;
    experimental: Record<string, unknown>;
  };
  expect(written.llm).toBeUndefined();
  expect(written.experimental).toEqual({ improveAutonomy: true });

  resetConfigCache();
  _resetWarnOnceForTests();
  const warnings: string[] = [];
  _setWarnSinkForTests((level, args) => {
    if (level === "warn") warnings.push(args.map(String).join(" "));
  });
  try {
    loadConfig();
  } finally {
    _setWarnSinkForTests(undefined);
  }
  expect(warnings.some((w) => w.includes("workflowEngine"))).toBe(false);
  expect(warnings.some((w) => w.includes("retired config key"))).toBe(false);
});

test("experimental.web survives `akm migrate apply`, run twice", async () => {
  const configPath = path.join(storage.configDir, "akm", "config.json");
  const web = {
    host: "0.0.0.0",
    port: 4096,
    origin: "https://akm.example.com",
    secret: "${AKM_WEB_TEST_SECRET}",
    allowedHosts: ["akm.internal"],
    frameParents: ["https://app.example.com"],
  };
  fs.writeFileSync(
    configPath,
    JSON.stringify({ configVersion: "0.9.0", llm: { model: "gpt-4" }, experimental: { web, workflowEngine: true } }),
  );

  await runMigration({ apply: true });
  await runMigration({ apply: true });

  const written = JSON.parse(fs.readFileSync(configPath, "utf8")) as { experimental: Record<string, unknown> };
  expect(written.experimental).toEqual({ web });
});

test("a stashDir/sources config, older than the floor, is not converted: apply blocks on it, naming the bridge release, and leaves the file unchanged", async () => {
  const configPath = writeLegacySourceShapeConfig(storage.configDir, storage.stashDir);
  const before = fs.readFileSync(configPath, "utf8");

  const plan = await runMigration({ apply: true });

  expect(plan.configFile).toBeUndefined();
  expect(plan.status).toBe("blocked");
  expect(plan.blockers).toEqual([belowFloorRemedy(`The config ${configPath}`)]);
  expect(fs.readFileSync(configPath, "utf8")).toBe(before);
});
