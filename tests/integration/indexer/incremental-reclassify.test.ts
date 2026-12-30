// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * #1063 follow-up: a classifier fix must reach files that did not change.
 *
 * An incremental index skips a directory whose files and adapter variant are
 * unchanged, so a row written by an older matcher kept its old type and ref
 * until `akm index --full`. The adapter version is folded into that variant, so
 * an index stamped by an older version is re-drained and its rows re-filed
 * through the same diff-persist path as `--full`. The version stays as published
 * while an older akm may share the index: both would re-drain every directory
 * the other stamped, in turn.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmAdapter } from "../../../src/core/adapter/adapters/akm-adapter";
import { CONTENT_PROJECTION_VERSION } from "../../../src/core/asset/markdown-projection";
import { saveConfig } from "../../../src/core/config/config";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex, lookupBundleRef } from "../../../src/indexer/indexer";
import { computeDirFingerprint } from "../../../src/indexer/passes/dir-staleness";
import { openIndexDatabase } from "../../../src/storage/repositories/index-connection";
import { bundleVariantKey, getMeta } from "../../../src/storage/repositories/index-meta-repository";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  saveConfig({
    semanticSearchMode: "off",
    bundles: {
      primary: {
        path: storage.stashDir,
        adapter: "akm",
        writable: true,
      },
    },
    defaultBundle: "primary",
  });
});

afterEach(() => storage.cleanup());

/** The variant the build before the fix stamped on every directory it indexed. */
const PREVIOUS_VARIANT = "akm@0.9.0";
// A ref is the file's path, so re-typing the file leaves its ref where it was.
const REF = "primary//skills/demo/references/setup";

test("an incremental index re-files an unchanged file the older matcher typed as a command", async () => {
  const refs = path.join(storage.stashDir, "skills", "demo", "references");
  fs.mkdirSync(refs, { recursive: true });
  fs.writeFileSync(path.join(storage.stashDir, "skills", "demo", "SKILL.md"), "---\nname: demo\n---\n# Demo\n");
  fs.writeFileSync(
    path.join(refs, "setup.md"),
    '---\ndescription: Setup.\n---\n# Setup\n\n```bash\nrequire_var() {\n  local var="$1"\n}\n```\n',
  );
  fs.writeFileSync(path.join(refs, "plain.md"), "---\ndescription: Plain.\n---\n# Plain\n");

  await akmIndex({ stashDir: storage.stashDir, full: true });

  // Leave the index as the build before the fix did: the row filed as a command,
  // with history hanging off it, in a directory stamped by the previous adapter version.
  const db = openIndexDatabase(getDbPath());
  let oldId: number;
  try {
    const row = db.prepare("SELECT id FROM entries WHERE item_ref = ?").get(REF) as { id: number };
    oldId = row.id;
    db.prepare(
      "UPDATE entries SET type = ?, document_json = json_set(document_json, '$.type', 'command') WHERE id = ?",
    ).run("command", oldId);
    db.prepare("INSERT INTO embeddings (id, embedding, model) VALUES (?, ?, ?)").run(oldId, new Uint8Array(4), "m");
    db.prepare("INSERT INTO utility_scores (entry_id, utility) VALUES (?, 1)").run(oldId);
    // The directory fingerprint folds the variant in: stamp each directory as the old build did.
    const stamp = db.prepare("UPDATE index_dir_state SET index_variant = ?, file_set_hash = ? WHERE dir_path = ?");
    for (const { dir_path } of db.prepare("SELECT dir_path FROM index_dir_state").all() as { dir_path: string }[]) {
      const files = fs
        .readdirSync(dir_path, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.join(dir_path, e.name));
      stamp.run(PREVIOUS_VARIANT, computeDirFingerprint(dir_path, files, PREVIOUS_VARIANT).fileSetHash, dir_path);
    }
  } finally {
    db.close();
  }
  expect((await lookupBundleRef({ bundle: "primary", conceptId: "skills/demo/references/setup" }))?.type).toBe(
    "command",
  );

  // Nothing on disk changes.
  await akmIndex({ stashDir: storage.stashDir });

  const filed = await lookupBundleRef({ bundle: "primary", conceptId: "skills/demo/references/setup" });
  expect(filed?.type).toBe("knowledge");

  const check = openIndexDatabase(getDbPath());
  try {
    const refsNow = (
      check.prepare("SELECT item_ref FROM entries ORDER BY item_ref").all() as { item_ref: string }[]
    ).map((r) => r.item_ref);
    expect(refsNow).toContain(REF);
    expect(refsNow.filter((r) => r.includes("references/setup"))).toHaveLength(1);
    // Nothing keyed by the old row survives it.
    for (const table of ["embeddings", "utility_scores", "asset_links"]) {
      const col = table === "embeddings" ? "id" : "entry_id";
      const orphans = check
        .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${col} NOT IN (SELECT id FROM entries)`)
        .get() as { n: number };
      expect(orphans.n).toBe(0);
    }
    // The file keeps its row: only its type changed.
    expect(check.prepare("SELECT id FROM entries WHERE item_ref = ?").get(REF) as { id: number }).toEqual({
      id: oldId,
    });
    const variants = check.prepare("SELECT DISTINCT index_variant AS v FROM index_dir_state").all() as { v: string }[];
    expect(variants.map((v) => v.v)).toEqual([`akm@${akmAdapter.version}+content${CONTENT_PROJECTION_VERSION}`]);
  } finally {
    check.close();
  }
});

test("an index leaves alone what a published akm indexed, also beside a package.json", async () => {
  for (const dir of ["skills/demo", "knowledge", "scripts/tools"])
    fs.mkdirSync(path.join(storage.stashDir, dir), { recursive: true });
  fs.writeFileSync(path.join(storage.stashDir, "skills", "demo", "SKILL.md"), "---\nname: demo\n---\n# Demo\n");
  fs.writeFileSync(path.join(storage.stashDir, "knowledge", "note.md"), "---\ndescription: Note.\n---\n# Note\n");
  fs.writeFileSync(path.join(storage.stashDir, "scripts", "tools", "build.sh"), "#!/bin/sh\ntrue\n");
  fs.writeFileSync(path.join(storage.stashDir, "scripts", "tools", "package.json"), '{"description":"Tools."}');
  await akmIndex({ stashDir: storage.stashDir, full: true });

  // The literal is what akm 0.10.261205 to 0.10.261213 stamp, and it must not be built from akmAdapter.version or
  // CONTENT_PROJECTION_VERSION. A harness plugin's bundled akm is such a version and shares the index: when this
  // build stamps anything else, that akm re-drains every directory, and this one does after it, at every index.
  const SHIPPED_VARIANT = "akm@0.10.1+content3";
  const db = openIndexDatabase(getDbPath());
  try {
    const rows = db.prepare("SELECT dir_path, index_variant, file_set_hash FROM index_dir_state").all() as {
      dir_path: string;
      index_variant: string;
      file_set_hash: string;
    }[];
    expect(rows.length).toBeGreaterThanOrEqual(3);
    // What a published akm would find: its own stamp, and the fingerprint it computes for the same files.
    expect([...new Set(rows.map((row) => row.index_variant))]).toEqual([SHIPPED_VARIANT]);
    const scripts = rows.find((row) => row.dir_path.endsWith(path.join("scripts", "tools")));
    expect(scripts?.file_set_hash).toBe(
      computeDirFingerprint(scripts?.dir_path ?? "", [path.join(scripts?.dir_path ?? "", "build.sh")], SHIPPED_VARIANT)
        .fileSetHash,
    );
    expect(getMeta(db, bundleVariantKey("primary"))).toBe(SHIPPED_VARIANT);
  } finally {
    db.close();
  }

  expect((await akmIndex({ stashDir: storage.stashDir })).directoriesScanned).toBe(0);

  // A row the published akm wrote records no file stats. Only the directory with a package.json is read again, once.
  const older = openIndexDatabase(getDbPath());
  older.prepare("UPDATE index_dir_state SET file_stats = NULL").run();
  older.close();
  expect((await akmIndex({ stashDir: storage.stashDir })).directoriesScanned).toBe(1);
  expect((await akmIndex({ stashDir: storage.stashDir })).directoriesScanned).toBe(0);
});
