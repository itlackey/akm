// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `indexRootTypes` step: an akm before 0.10.261206 typed the files at the root of a bundle by the name of the
 * bundle's own folder, and the index keeps those rows because the files did not change.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { saveConfig } from "../../../src/core/config/config";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex } from "../../../src/indexer/indexer";
import {
  applyIndexRootTypes,
  inspectIndexRootTypes,
} from "../../../src/migrate/steps/index-root-types/index-root-types-migrate";
import { closeDatabase, openExistingDatabase } from "../../../src/storage/repositories/index-connection";
import { getAllEntries } from "../../../src/storage/repositories/index-entries-repository";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => storage.cleanup());

function rootTypes(): Record<string, string> {
  const db = openExistingDatabase(getDbPath());
  try {
    return Object.fromEntries(
      getAllEntries(db)
        .filter((row) => row.conceptId === "AGENTS")
        .map((row) => [row.bundleId, row.type]),
    );
  } finally {
    closeDatabase(db);
  }
}

test("indexRootTypes re-files root files an older akm typed by the bundle's folder name", async () => {
  const bundles: Record<string, { path: string; adapter: string }> = {};
  for (const id of ["agents", "workflows"]) {
    const root = path.join(storage.root, "bundles", id);
    fs.mkdirSync(path.join(root, "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(root, "AGENTS.md"), "# Agents\n\nHow to work in this repository.\n");
    fs.writeFileSync(path.join(root, "knowledge", "note.md"), "---\ndescription: Note.\n---\n# Note\n");
    bundles[id] = { path: root, adapter: "akm" };
  }
  // A root file and a skill folder spell one concept: the skill wins, and the file never gets a row.
  const agents = path.join(storage.root, "bundles", "agents");
  fs.mkdirSync(path.join(agents, "deploy"), { recursive: true });
  fs.writeFileSync(path.join(agents, "deploy.md"), "# Deploy\n\nHow to deploy.\n");
  fs.writeFileSync(
    path.join(agents, "deploy", "SKILL.md"),
    "---\nname: deploy\ndescription: Deploys.\n---\n# Deploy\n",
  );
  saveConfig({
    semanticSearchMode: "off",
    bundles: { primary: { path: storage.stashDir, writable: true }, ...bundles },
    defaultBundle: "primary",
  });
  await akmIndex({ stashDir: storage.stashDir, full: true });
  expect(rootTypes()).toEqual({ agents: "knowledge", workflows: "knowledge" });
  expect(inspectIndexRootTypes().status).toBe("current");

  // The index as the older akm left it; the directory state stays as written.
  const db = openExistingDatabase(getDbPath());
  try {
    db.prepare(
      "UPDATE entries SET type = 'agent', document_json = json_set(document_json, '$.type', 'agent') WHERE bundle_id = 'agents' AND concept_id = 'AGENTS'",
    ).run();
    db.prepare("DELETE FROM entries WHERE bundle_id = 'workflows' AND concept_id = 'AGENTS'").run();
  } finally {
    closeDatabase(db);
  }
  expect(rootTypes()).toEqual({ agents: "agent" });

  await akmIndex({ stashDir: storage.stashDir });
  expect(rootTypes()).toEqual({ agents: "agent" });

  const before = inspectIndexRootTypes();
  expect(before.status).toBe("ready");
  expect(before.indexRootTypes.changed).toBe(2);

  expect((await applyIndexRootTypes()).status).toBe("current");
  expect(rootTypes()).toEqual({ agents: "knowledge", workflows: "knowledge" });
  expect(inspectIndexRootTypes().status).toBe("current");
});

test("indexRootTypes leaves a bundle nested inside another bundle's root alone", async () => {
  const outer = path.join(storage.root, "outer");
  const inner = path.join(outer, "agents");
  fs.mkdirSync(path.join(outer, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(outer, "knowledge", "m.md"), "---\ndescription: Note.\n---\n# Note\n");
  fs.mkdirSync(inner, { recursive: true });
  fs.writeFileSync(path.join(inner, "AGENTS.md"), "# Agents\n\nHow to work in this repository.\n");
  fs.writeFileSync(path.join(inner, "reviewer.md"), "---\ndescription: Reviews.\nmodel: x\n---\n# Reviewer\n");
  saveConfig({
    semanticSearchMode: "off",
    bundles: { main: { path: outer, adapter: "akm", writable: true }, inner: { path: inner, adapter: "akm" } },
    defaultBundle: "main",
  });
  await akmIndex({ stashDir: outer, full: true });

  expect(inspectIndexRootTypes().status).toBe("current");
});
