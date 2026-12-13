// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A bundle's own folder is not one of its type folders. A git bundle's checkout is named after the bundle
 * (`<data dir>/bundles/<name>`), so a bundle called `skills` or `agents` sits in a folder of that name, and the Markdown
 * at its root is knowledge like the root Markdown of any other bundle.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { saveConfig } from "../../../src/core/config/config";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex } from "../../../src/indexer/indexer";
import { closeDatabase, openExistingDatabase } from "../../../src/storage/repositories/index-connection";
import { getAllEntries } from "../../../src/storage/repositories/index-entries-repository";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => storage.cleanup());

/** Writes `files` into a bundle whose folder is `<root>/bundles/<id>`, indexes, and returns its rows' types by concept id. */
async function indexBundleInFolderNamed(id: string, files: Record<string, string>): Promise<Record<string, string>> {
  const root = path.join(storage.root, "bundles", id);
  for (const [relPath, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, relPath)), { recursive: true });
    fs.writeFileSync(path.join(root, relPath), body);
  }
  saveConfig({
    semanticSearchMode: "off",
    bundles: { primary: { path: storage.stashDir, writable: true }, [id]: { path: root, adapter: "akm" } },
    defaultBundle: "primary",
  });

  await akmIndex({ stashDir: storage.stashDir, full: true });

  const db = openExistingDatabase(getDbPath());
  try {
    return Object.fromEntries(
      getAllEntries(db)
        .filter((row) => row.bundleId === id)
        .map((row) => [row.conceptId, row.type]),
    );
  } finally {
    closeDatabase(db);
  }
}

const AGENTS_MD = "# Agents\n\nHow to work in this repository.\n";

test("a bundle in a folder named skills indexes its root Markdown as knowledge", async () => {
  const types = await indexBundleInFolderNamed("skills", {
    "AGENTS.md": AGENTS_MD,
    "skills/demo/SKILL.md": "---\nname: demo\ndescription: A demo skill.\n---\n# Demo\n",
  });

  expect(types).toEqual({ AGENTS: "knowledge", "skills/demo": "skill" });
});

for (const folder of [
  "agents",
  "commands",
  "workflows",
  "memories",
  "lessons",
  "instructions",
  "sessions",
  "facts",
  "secrets",
]) {
  test(`a bundle in a folder named ${folder} indexes its root Markdown as knowledge`, async () => {
    expect(await indexBundleInFolderNamed(folder, { "AGENTS.md": AGENTS_MD })).toEqual({ AGENTS: "knowledge" });
  });
}
