// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Secret indexer-leakage safety — the critical security test.
 *
 * A secret is discoverable by NAME, but the file's bytes (the value) must never
 * reach the FTS index, the embedding input, document_json, or `akm show` output.
 * Mirrors tests/vault.test.ts "vault indexer safety".
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex } from "../../../src/indexer/indexer";
import { buildSearchText } from "../../../src/indexer/search/search-fields";
import { clearEmbeddingCache, resetLocalEmbedder } from "../../../src/llm/embedder";
import { closeDatabase, openIndexDatabase } from "../../../src/storage/repositories/index-connection";
import { getAllEntries } from "../../../src/storage/repositories/index-entries-repository";
import { runCliCapture } from "../../_helpers/cli";
import {
  type Cleanup,
  sandboxStashDir,
  sandboxXdgCacheHome,
  sandboxXdgConfigHome,
  withEnv,
  writeSandboxConfig,
} from "../../_helpers/sandbox";
import { writeSecretFile } from "../../_helpers/secret-file";

const SECRET_VALUE = "correct-horse-battery-staple-secret-do-not-leak";

let currentStashDir = "";
let envCleanup: Cleanup = () => {};

beforeEach(() => {
  clearEmbeddingCache();
  resetLocalEmbedder();

  const cacheResult = sandboxXdgCacheHome();
  const cfgResult = sandboxXdgConfigHome(cacheResult.cleanup);
  const stashResult = sandboxStashDir(cfgResult.cleanup);
  currentStashDir = stashResult.dir;
  envCleanup = stashResult.cleanup;
  writeSandboxConfig({ semanticSearchMode: "off" });

  const dbPath = getDbPath();
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      fs.unlinkSync(f);
    } catch {
      /* ignore */
    }
  }
});

afterEach(() => {
  envCleanup();
  envCleanup = () => {};
  currentStashDir = "";
  clearEmbeddingCache();
  resetLocalEmbedder();
});

describe("secret indexer safety", () => {
  test("secret values never appear in the FTS index, the embedding input, or document_json", async () => {
    const stashDir = currentStashDir;
    writeSecretFile(path.join(stashDir, "secrets", "deploy-key"), Buffer.from(`${SECRET_VALUE}\nmultiline\n`));

    const result = await akmIndex({ stashDir, full: true });
    expect(result.totalEntries).toBe(1);

    const db = openIndexDatabase();
    try {
      const entries = getAllEntries(db);
      expect(entries.length).toBe(1);
      const secretEntry = entries[0];

      // 1. Classified as a secret, discoverable by name.
      expect(secretEntry!.entry.type).toBe("secret");
      expect(secretEntry!.entry.name).toBe("deploy-key");
      expect(secretEntry!.entry.tags ?? []).toContain("secret");

      // 2. CRITICAL: the value is nowhere in the persisted record.
      expect(JSON.stringify(secretEntry)).not.toContain(SECRET_VALUE);

      // 3. CRITICAL: the value is not in document_json or the text its vector is embedded from.
      type Row = { document_json: string };
      const rows = db.prepare("SELECT document_json FROM entries WHERE type = ?").all("secret") as Row[];
      expect(rows.length).toBe(1);
      expect(buildSearchText(JSON.parse(rows[0]!.document_json))).not.toContain(SECRET_VALUE);
      expect(rows[0]!.document_json).not.toContain(SECRET_VALUE);

      // 4. CRITICAL: the value cannot be retrieved via FTS5 search.
      type FtsRow = { c: number };
      const ftsHit = db
        .prepare("SELECT count(*) AS c FROM entries_fts WHERE entries_fts MATCH ?")
        .get("correct") as FtsRow;
      expect(ftsHit.c).toBe(0);
    } finally {
      closeDatabase(db);
    }
  });

  test("a package.json under secrets/ is a secret itself and describes none", async () => {
    for (const [name, text] of [
      ["package.json", `{"description":"${SECRET_VALUE}","keywords":["${SECRET_VALUE}"]}`],
      ["token", "t"],
    ] as const)
      writeSecretFile(path.join(currentStashDir, "secrets", "vendor", name), Buffer.from(text));
    // A note beside a secret package.json: `knowledge/` holds this `secrets` folder, so the note is a note.
    const notes = path.join(currentStashDir, "knowledge", "secrets", "a");
    writeSecretFile(path.join(notes, "package.json"), Buffer.from(`{"description":"${SECRET_VALUE}"}`));
    fs.writeFileSync(path.join(notes, "rotation.md"), "# Rotation\n");
    await akmIndex({ stashDir: currentStashDir, full: true });

    const db = openIndexDatabase();
    try {
      const secrets = getAllEntries(db, "secret");
      expect(secrets.map(({ filePath }) => path.relative(currentStashDir, filePath)).sort()).toEqual([
        "knowledge/secrets/a/package.json",
        "secrets/vendor/package.json",
        "secrets/vendor/token",
      ]);
      expect(getAllEntries(db, "knowledge")).toHaveLength(1);
      expect(JSON.stringify(getAllEntries(db)).toLowerCase()).not.toContain(SECRET_VALUE.toLowerCase());
    } finally {
      closeDatabase(db);
    }
  });

  test("secrets are searchable by name", async () => {
    const stashDir = currentStashDir;
    writeSecretFile(path.join(stashDir, "secrets", "stripe-api-key"), Buffer.from("sk_live_should_not_be_indexed"));
    await akmIndex({ stashDir, full: true });

    const db = openIndexDatabase();
    try {
      type FtsRow = { c: number };
      const byName = db
        .prepare("SELECT count(*) AS c FROM entries_fts WHERE entries_fts MATCH ?")
        .get("stripe") as FtsRow;
      expect(byName.c).toBe(1);
    } finally {
      closeDatabase(db);
    }
  });

  test("a leftover .sensitive marker is ignored: the secret is indexed, the marker is not", async () => {
    const stashDir = currentStashDir;
    const fp = path.join(stashDir, "secrets", "kept");
    writeSecretFile(fp, Buffer.from("v"));
    fs.writeFileSync(`${fp}.sensitive`, "");

    const result = await akmIndex({ stashDir, full: true });
    expect(result.totalEntries).toBe(1);
  });

  test("`akm show` never emits the secret value", async () => {
    const stashDir = currentStashDir;
    writeSecretFile(path.join(stashDir, "secrets", "demo"), Buffer.from(SECRET_VALUE));

    const { stdout, code } = await withEnv({ AKM_BUNDLE_DIR: stashDir }, () =>
      runCliCapture(["show", "secrets/demo", "--format", "json"]),
    );
    expect(code).toBe(0);
    expect(stdout).not.toContain(SECRET_VALUE);
    const parsed = JSON.parse(stdout.trim());
    expect(parsed.type).toBe("secret");
    expect(parsed.content).toBeUndefined();
  });
});
