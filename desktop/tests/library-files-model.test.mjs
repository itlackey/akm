// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import {
  ancestorPaths,
  commitMessage,
  directoryKey,
  filesHref,
  followMove,
  keepEnding,
  nameProblem,
  parentPath,
  parseFilesHref,
  treeNodes,
} from "../src/lib/library-files-model.ts";

test("file navigation round trips actual paths and canonical refs without deriving one from the other", () => {
  const ref = "team//concepts/recovery:step-two";
  const href = filesHref(
    { bundle: "team", path: "notes/Backups & recovery", file: "notes/Backups & recovery/guide #2.md", ref, open: true },
    "/library/search?q=backup&bundle=team",
  );
  const query = parseFilesHref(href);
  assert.equal(query.get("ref"), ref);
  assert.equal(query.get("file"), "notes/Backups & recovery/guide #2.md");
  assert.equal(query.get("readingFrom"), "/library/search?q=backup&bundle=team");
  assert.equal(query.get("open"), "1");
  const folder = parseFilesHref(filesHref({ bundle: "team", path: "notes", file: "notes/guide.md" }));
  assert.equal(folder.has("ref"), false);
  assert.equal(folder.has("open"), false);
  assert.equal(parseFilesHref("/library/search?bundle=team"), null);
});

test("a new name keeps the old ending unless it has its own, and what a name cannot be is said", () => {
  for (const [given, old, name] of [
    ["notes", "old.md", "notes.md"],
    ["notes.txt", "old.md", "notes.txt"],
    ["Plan v2.0", "old.md", "Plan v2.0.md"],
    ["LICENSE", "README", "LICENSE"],
    ["ignore", ".gitignore", "ignore"],
  ])
    assert.equal(keepEnding(given, old), name);
  assert.equal(nameProblem("Backup policy"), "");
  assert.equal(nameProblem("  "), "Enter a name.");
  assert.equal(nameProblem("a/b"), "A name cannot contain “/”.");
});

test("physical breadcrumbs use directory segments, not concept categories", () => {
  assert.deepEqual(ancestorPaths("references/operations/backups"), [
    "",
    "references",
    "references/operations",
    "references/operations/backups",
  ]);
  assert.equal(parentPath("references/operations/guide.md"), "references/operations");
  assert.equal(parentPath("README.md"), "");
});

test("tree only presents expanded immediate directory responses and keeps bundle identity distinct", () => {
  const root = directoryKey("team", ""),
    folder = directoryKey("team", "knowledge");
  const listings = new Map([
    [
      root,
      {
        bundle: "team",
        path: "",
        entries: [{ name: "knowledge", path: "knowledge", kind: "directory", assets: [] }],
        indexAvailable: true,
      },
    ],
    [
      folder,
      {
        bundle: "team",
        path: "knowledge",
        entries: [
          { name: "notes.txt", path: "knowledge/notes.txt", kind: "file", assets: [] },
          {
            name: "source.md",
            path: "knowledge/source.md",
            kind: "file",
            assets: [
              { ref: "team//a", type: "knowledge" },
              { ref: "team//b", type: "knowledge" },
            ],
          },
        ],
        indexAvailable: true,
      },
    ],
  ]);
  assert.deepEqual(
    treeNodes(["team", "other"], listings, new Set()).map((node) => node.name),
    ["team", "other"],
  );
  assert.deepEqual(
    treeNodes(["team", "other"], listings, new Set([root])).map((node) => node.name),
    ["team", "knowledge", "other"],
  );
  const visible = treeNodes(["team", "other"], listings, new Set([root, folder]));
  assert.deepEqual(
    visible.map((node) => node.level),
    [1, 2, 3, 3, 1],
  );
  assert.deepEqual(
    visible[3].assets.map((asset) => asset.ref),
    ["team//a", "team//b"],
  );
  assert.equal(visible[2].assets.length, 0, "unindexed text remains visible without an invented identity");
  assert.notEqual(directoryKey("team", "knowledge"), directoryKey("other", "knowledge"));
  assert.equal(visible[3].position, 2);
  assert.equal(visible[3].setSize, 2);
  assert.equal(visible[3].parentKey, folder);
});

test("a moved path is followed inside the moved folder and nowhere else", () => {
  assert.equal(followMove("skills/a", "skills/a", "archive/a"), "archive/a");
  assert.equal(followMove("skills/a/SKILL.md", "skills/a", "archive/a"), "archive/a/SKILL.md");
  assert.equal(followMove("skills/ab/SKILL.md", "skills/a", "archive/a"), null);
  assert.equal(followMove("notes/x.md", "skills/a", "archive/a"), null);
});

test("a commit starts with a message that says what it records", () => {
  const message = (...files) =>
    commitMessage({ uncommitted: files.length, uncommittedFiles: files.map(([path, change]) => ({ path, change })) });
  assert.equal(message(["knowledge/note.md", "added"]), "Add knowledge/note.md");
  assert.equal(message(["knowledge/note.md", "modified"]), "Update knowledge/note.md");
  assert.equal(message(["a.md", "deleted"], ["b.md", "deleted"]), "Delete 2 files");
  assert.equal(message(["a.md", "added"], ["b.md", "deleted"]), "Update 2 files");
  // akm lists the first 500 and counts them all.
  assert.equal(
    commitMessage({ uncommitted: 501, uncommittedFiles: [{ path: "a.md", change: "added" }] }),
    "Add 501 files",
  );
});
