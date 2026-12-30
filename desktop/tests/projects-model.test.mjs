// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import {
  assetCounts,
  draftChanges,
  draftErrors,
  moveRule,
  projectAssetsHref,
  projectChange,
  projectDraft,
  projectEntry,
  projectReads,
  projectRows,
  scopeLines,
} from "../src/lib/projects-model.ts";

const acme = {
  paths: ["~/clients/acme", "/work/acme"],
  from: ["acme-team", "personal"],
  filters: { channel: ["acme", ""], team: "platform" },
  prefer: { team: "platform" },
  write: { bundle: "acme-team", channel: "acme", metadata: { team: "platform", year: 2026, draft: true } },
};

test("an entry round-trips through its draft unchanged, empty filter values and metadata types included", () => {
  const draft = projectDraft("acme", acme);
  assert.deepEqual(draft.filters, [
    { key: "channel", values: "acme", absent: true },
    { key: "team", values: "platform", absent: false },
  ]);
  assert.equal(draft.paths, "~/clients/acme\n/work/acme");
  assert.deepEqual(projectEntry(draft, acme), acme);
});

test("a draft becomes a minimal entry: blanks are left out, one value stays a string, absence is an empty value", () => {
  const draft = projectDraft("bare");
  assert.deepEqual(projectEntry(draft), {});
  draft.paths = " /work/a \n\n/work/b ";
  draft.from = ["one"];
  draft.filters = [
    { key: " channel ", values: " acme \n\n a,b ", absent: true },
    { key: "team", values: "", absent: false },
    { key: "", values: "x", absent: false },
    { key: "only-absent", values: "", absent: true },
  ];
  draft.channel = " acme ";
  draft.metadata = [
    { key: "team", value: "platform" },
    { key: " ", value: "dropped" },
  ];
  assert.deepEqual(projectEntry(draft), {
    paths: ["/work/a", "/work/b"],
    from: "one",
    filters: { channel: ["acme", "a,b", ""], "only-absent": "" },
    write: { channel: "acme", metadata: { team: "platform" } },
  });
});

test("editing keeps the fields Desktop has no control for, and a metadata value that was edited becomes text", () => {
  const original = { ...acme, extra: { keep: 1 }, write: { ...acme.write, other: "kept" } };
  const draft = projectDraft("acme", original);
  draft.metadata[1].value = "2027";
  const entry = projectEntry(draft, original);
  assert.deepEqual(entry.extra, { keep: 1 });
  assert.equal(entry.write.other, "kept");
  assert.equal(entry.write.metadata.year, "2027");
  assert.equal(entry.write.metadata.draft, true);
});

test("a rename sets the new name and unsets the old one; an unchanged name unsets nothing", () => {
  const draft = projectDraft("acme", acme);
  assert.deepEqual(projectChange(draft, { name: "acme", entry: acme }), { set: { acme } });
  draft.name = " acme.corp ";
  assert.deepEqual(projectChange(draft, { name: "acme", entry: acme }), {
    set: { "acme.corp": acme },
    unset: ["acme"],
  });
  assert.deepEqual(projectChange(projectDraft("new"), null), { set: { new: {} } });
});

test("saving an unchanged draft gives the entry back exactly, whatever its shape", () => {
  const entries = [
    { paths: ["/a"], from: ["one"], filters: { channel: ["", "acme"], team: ["x"], list: "a,b" }, prefer: {} },
    { paths: [], write: {}, filters: {} },
    { from: "one", write: { metadata: { n: 1 } }, extra: 1 },
    {},
  ];
  for (const entry of entries) {
    const entryOut = projectEntry(projectDraft("p", entry), entry);
    assert.equal(JSON.stringify(entryOut), JSON.stringify(entry));
  }
  // Changing one row leaves the others as they were.
  const entry = entries[0];
  const draft = projectDraft("p", entry);
  draft.filters[1].values = "y";
  assert.deepEqual(projectEntry(draft, entry).filters, { channel: ["", "acme"], team: "y", list: "a,b" });
});

test("a key named twice in one list is a form error, not a silent overwrite", () => {
  const draft = projectDraft("p");
  draft.filters = [
    { key: "team", values: "a", absent: false },
    { key: " team", values: "b", absent: false },
  ];
  draft.metadata = [
    { key: "k", value: "1" },
    { key: "k", value: "2" },
  ];
  assert.deepEqual(draftErrors(draft), [
    "“team” is listed twice under Filters.",
    "“k” is listed twice under Extra fields.",
  ]);
  assert.deepEqual(draftErrors(projectDraft("p", acme)), []);
});

test("rows are inherited unless the config file holds them", () => {
  const rows = projectRows({ acme: {}, "acme.corp": {}, base: {} }, ["acme"]);
  assert.deepEqual(
    rows.map((row) => [row.name, row.inherited]),
    [
      ["acme", false],
      ["acme.corp", true],
      ["base", true],
    ],
  );
  assert.deepEqual(projectRows(undefined, []), []);
});

test("a project name is checked for the reserved words and for duplicates, and may keep its own", async () => {
  const { nameError, draftChanges, projectDraft } = await import("../src/lib/projects-model.ts");
  assert.equal(nameError("  ", []), "Enter a name.");
  assert.match(nameError("none", []), /reserved/);
  assert.match(nameError("constructor", []), /reserved/);
  assert.match(nameError("akm", ["akm", "docs"]), /already exists/);
  assert.equal(nameError("akm", ["akm", "docs"], "akm"), "");
  assert.equal(nameError("fresh", ["akm"]), "");
  const entry = {
    paths: ["/a"],
    from: ["x"],
    filters: { channel: ["w", ""] },
    write: { bundle: "x", metadata: { t: "1" } },
  };
  const base = projectDraft("p", entry);
  assert.equal(draftChanges(structuredClone(base), base), 0);
  const draft = structuredClone(base);
  draft.name = "q";
  draft.from.push("y");
  draft.filters[0].values = "z";
  draft.metadata.push({ key: "k", value: "v" });
  assert.equal(draftChanges(draft, base), 4);
});

test("a project's asset counts are akm's; a bundle akm gave no count for makes them unknown, never zero", () => {
  const counted = (total, eligible) => ({
    total: { count: total, byType: {} },
    eligible: { count: eligible, byType: {} },
  });
  assert.deepEqual(assetCounts([counted(10, 4), counted(5, 0)]), { total: 15, eligible: 4 });
  // akm reports null counts when a bundle cannot be read or nothing is indexed in it.
  assert.equal(assetCounts([counted(10, 4), { total: null, eligible: null }]), null);
  assert.equal(assetCounts([{ total: null, eligible: null }]), null);
  assert.equal(assetCounts([{ total: { count: 3, byType: {} }, eligible: null }]), null);
});

test("a project's rules round-trip as listed, in order, and clearing them removes the key", () => {
  const original = { paths: ["/a"], rules: ["rules/shared", "team//rules/review"], write: { channel: "x" } };
  const draft = projectDraft("p", original);
  assert.deepEqual(draft.rules, ["rules/shared", "team//rules/review"]);
  assert.equal(JSON.stringify(projectEntry(draft, original)), JSON.stringify(original));
  assert.equal(draftChanges(draft, projectDraft("p", original)), 0);

  draft.rules = moveRule(draft.rules, 1, -1);
  assert.deepEqual(projectEntry(draft, original).rules, ["team//rules/review", "rules/shared"]);
  assert.equal(draftChanges(draft, projectDraft("p", original)), 1);

  // An empty list is invalid in akm, so none selected writes no key; a new project starts without one.
  draft.rules = [];
  assert.deepEqual(projectEntry(draft, original), { paths: ["/a"], write: { channel: "x" } });
  assert.deepEqual(projectEntry(projectDraft("new")), {});
  const added = projectDraft("new");
  added.rules = ["rules/shared"];
  assert.deepEqual(projectEntry(added), { rules: ["rules/shared"] });
});

test("moving a rule swaps it with its neighbour and stops at the ends", () => {
  const list = ["a", "b", "c"];
  assert.deepEqual(moveRule(list, 2, -1), ["a", "c", "b"]);
  assert.deepEqual(moveRule(list, 0, 1), ["b", "a", "c"]);
  assert.equal(moveRule(list, 0, -1), list);
  assert.equal(moveRule(list, 2, 1), list);
  assert.deepEqual(list, ["a", "b", "c"]);
});

test("a project's row says what akm reads for it, and all bundles where it chooses none", () => {
  assert.equal(projectReads({}), "All bundles");
  assert.equal(projectReads({ paths: ["/a"], from: [], filters: {}, write: { channel: "x" } }), "All bundles");
  assert.equal(projectReads({ filters: { a: "1" } }), "All bundles, 1 filter");
  assert.equal(
    projectReads({
      from: "docs",
      filters: { a: "1", b: "2" },
      prefer: { channel: ["w", "x"] },
      rules: ["rules/a"],
      write: { bundle: "personal" },
    }),
    "docs, 2 filters, 1 preference, 1 rule",
  );
  assert.equal(projectReads({ from: ["docs", "shared"] }), "docs, shared");
});

test("filters read as sentences, and a missing label is not set", () => {
  assert.deepEqual(scopeLines({ type: ["skill", "agent"], project: "acme", channel: "", user: ["sam", ""] }), [
    "type is skill or agent",
    "project is acme",
    "channel is not set",
    "user is sam, or not set",
  ]);
  assert.deepEqual(scopeLines(undefined), []);
});

test("a project's assets are a Library search, with the names encoded", () => {
  assert.equal(projectAssetsHref("notes"), "/library/search?project=notes");
  assert.equal(projectAssetsHref("a&b", "team one"), "/library/search?project=a%26b&bundle=team+one");
});
