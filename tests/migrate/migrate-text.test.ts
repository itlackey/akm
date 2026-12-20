// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import { formatMigratePlain } from "../../src/output/text/migrate";

test("the plain plan names the keys filed in credentials.json, the config notes and the assets' engine keys", () => {
  const text = formatMigratePlain({
    status: "ready",
    configFile: {
      credentials: ["default", "embedding"],
      notes: ['engines.lab.apiKeyFile: its key moves to credentials.json as "default".'],
    },
    assetEngineKeys: { changed: 3, skipped: 1 },
  });

  expect(text).toContain("credentials.json: 2 key(s) (default, embedding)");
  expect(text).toContain("asset engine keys: 3 change, 1 skipped");
  expect(text).toContain("config notes:");
  expect(text).toContain('engines.lab.apiKeyFile: its key moves to credentials.json as "default".');
});

test("the plain plan lists the notes of the run that forgot the old engine names", () => {
  const text = formatMigratePlain({
    status: "current",
    assetEngineKeys: { changed: 0, skipped: 0, notes: ["--engine lab is now --connection default"] },
  });

  expect(text).toContain("engine name notes:");
  expect(text).toContain("  - --engine lab is now --connection default");
});

test("the plain plan counts the content refs and lists the shadowed ones", () => {
  const text = formatMigratePlain({
    status: "ready",
    assetContentRefs: {
      changed: 2,
      skipped: 0,
      refs: 5,
      shadowed: [{ bundleId: "primary", from: "knowledge/wikis/b", to: "wikis/b" }],
    },
  });

  expect(text).toContain("asset content refs: 5 in 2 file(s) change, 0 skipped, 1 shadowed");
  expect(text).toContain("  - primary: knowledge/wikis/b (now wikis/b)");
});

test("the plain plan says how many proposal records a run rewrites, and nothing when there are none", () => {
  const some = formatMigratePlain({
    status: "ready",
    proposalRecords: { changed: 3, message: "proposal records: 3 to rewrite" },
  });
  expect(some).toContain("    proposal records: 3 to rewrite");
  expect(
    formatMigratePlain({
      status: "current",
      proposalRecords: { changed: 0, message: "proposal records: 0 to rewrite" },
    }),
  ).not.toContain("proposal records");
});

test("the plain plan says how many scheduler rows move to the dispatch row, with the sync's notes", () => {
  const text = formatMigratePlain({
    status: "ready",
    scheduler: {
      rows: ["a", "b"],
      enabled: ["stash//tasks/a"],
      message: "scheduler: 2 per-task row(s) to move to the `akm task dispatch` row",
      warnings: ['Row "x" runs team//tasks/x from /other and was left.'],
    },
  });
  expect(text).toContain("    scheduler: 2 per-task row(s) to move to the `akm task dispatch` row");
  expect(text).toContain('scheduler notes:\n  - Row "x" runs team//tasks/x from /other and was left.');
});

test("the plain plan lists a moved playbook's paths and its backup directory", () => {
  const text = formatMigratePlain({
    status: "current",
    taskFilesV5: [{ filePath: "workflows/deploy.md", status: "converted", commandFile: "commands/deploy.md" }],
    taskFilesV5BackupPath: "/data/backups/tasks/1",
  });
  expect(text).toContain("workflows/deploy.md → commands/deploy.md");
  expect(text).toContain("originals backed up in /data/backups/tasks/1");
});
