// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * #1063 follow-up: a classifier fix must reach files that did not change.
 *
 * An incremental index skips a directory whose files and adapter variant are
 * unchanged, so a row written by an older matcher kept its old type and ref
 * until `akm index --full`. The directory's row names what filed it
 * (`index_variant`), and a directory another variant filed is re-drained and its
 * rows re-filed through the same diff-persist path as `--full`. The hash every
 * akm skips a directory on stays what published akms compute.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmAdapter } from "../../../src/core/adapter/adapters/akm-adapter";
import { INDEX_CONTENT_VERSION } from "../../../src/core/asset/index-variant";
import { CONTENT_PROJECTION_VERSION } from "../../../src/core/asset/markdown-projection";
import type { Asset } from "../../../src/core/assets/asset";
import { assetType } from "../../../src/core/assets/type";
import { resetConfigCache, saveConfig } from "../../../src/core/config/config";
import { resolveRefOwner } from "../../../src/core/env-secret-ref";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex, lookupBundleRef } from "../../../src/indexer/indexer";
import { computeDirFingerprint } from "../../../src/indexer/passes/dir-staleness";
import { openIndexDatabase } from "../../../src/storage/repositories/index-connection";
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
    expect(variants.map((v) => v.v)).toEqual([
      `akm@${akmAdapter.version}+content${CONTENT_PROJECTION_VERSION}+index${INDEX_CONTENT_VERSION}`,
    ]);
  } finally {
    check.close();
  }
});

// What akm 0.10.261134 to 0.10.261213 hash a directory with and record as having filed it. Literals: they must not be
// built from akmAdapter.version or CONTENT_PROJECTION_VERSION. A harness plugin's bundled akm is such a version and
// shares the index.
const PUBLISHED_VARIANT = "akm@0.10.1+content3";

function dirStates(): { dir_path: string; file_set_hash: string; index_variant: string }[] {
  const db = openIndexDatabase(getDbPath());
  try {
    return db.prepare("SELECT dir_path, file_set_hash, index_variant FROM index_dir_state ORDER BY dir_path").all() as {
      dir_path: string;
      file_set_hash: string;
      index_variant: string;
    }[];
  } finally {
    db.close();
  }
}

function writeLibrary(): void {
  for (const dir of ["skills/demo", "knowledge", "scripts/tool"]) {
    fs.mkdirSync(path.join(storage.stashDir, dir), { recursive: true });
  }
  fs.writeFileSync(path.join(storage.stashDir, "skills", "demo", "SKILL.md"), "---\nname: demo\n---\n# Demo\n");
  fs.writeFileSync(path.join(storage.stashDir, "knowledge", "note.md"), "---\ndescription: Note.\n---\n# Note\n");
  fs.writeFileSync(path.join(storage.stashDir, "scripts", "tool", "run.sh"), "#!/bin/sh\necho run\n");
  fs.writeFileSync(path.join(storage.stashDir, "scripts", "tool", "package.json"), '{"description":"Runs it."}\n');
}

test("a published akm that shares the index skips every directory this akm indexed", async () => {
  writeLibrary();
  await akmIndex({ stashDir: storage.stashDir });

  // A published akm skips a directory whose `file_set_hash` is the one it computes, and looks at nothing else.
  const states = dirStates();
  expect(states.length).toBeGreaterThanOrEqual(3);
  for (const { dir_path, file_set_hash, index_variant } of states) {
    const assets = fs.readdirSync(dir_path).filter((name) => name !== "package.json");
    const published = computeDirFingerprint(
      dir_path,
      assets.map((name) => path.join(dir_path, name)),
      PUBLISHED_VARIANT,
    );
    expect(file_set_hash).toBe(published.fileSetHash);
    expect(index_variant).not.toBe(PUBLISHED_VARIANT);
  }
});

test("this akm reads once a directory a published akm filed, and leaves its hash as it is", async () => {
  writeLibrary();
  await akmIndex({ stashDir: storage.stashDir });
  const mine = dirStates();
  expect((await akmIndex({ stashDir: storage.stashDir })).directoriesScanned).toBe(0);

  // A published akm that scans a directory files its rows by its own rules and records itself.
  const db = openIndexDatabase(getDbPath());
  db.prepare("UPDATE index_dir_state SET index_variant = ?").run(PUBLISHED_VARIANT);
  db.close();

  const first = await akmIndex({ stashDir: storage.stashDir });
  expect(first.mode).toBe("incremental");
  expect(first.directoriesScanned).toBe(mine.length);
  expect(dirStates()).toEqual(mine);
  expect((await akmIndex({ stashDir: storage.stashDir })).directoriesScanned).toBe(0);
});

test("a read does not take the type a published akm gave a file under secrets/", async () => {
  const dir = path.join(storage.stashDir, "secrets", "scripts");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "run.sh"), "token=zebra-value\n");
  await akmIndex({ stashDir: storage.stashDir });
  resetConfigCache();
  const ref = "primary//secrets/scripts/run.sh";
  expect(assetType(resolveRefOwner(ref) as Asset)).toBe("secret");

  // A published akm scans the folder after an edit: it files the file as a script and records itself. Until this akm's
  // next index the row is that akm's.
  const db = openIndexDatabase(getDbPath());
  db.prepare(
    "UPDATE entries SET type = 'script', document_json = json_set(document_json, '$.type', 'script') WHERE item_ref = ?",
  ).run(ref);
  db.prepare("UPDATE index_dir_state SET index_variant = ? WHERE dir_path = ?").run(PUBLISHED_VARIANT, dir);
  db.close();

  expect(assetType(resolveRefOwner(ref) as Asset)).toBe("secret");
});
