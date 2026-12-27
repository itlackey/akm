// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { assetMap, fit } from "../src/lib/asset-map-model.ts";

/** One kind of link as `assets.links` returns it. */
const group = (direction, kind, refs, total = refs.length) => ({
  direction,
  kind,
  total,
  assets: refs.map((ref) => ({ ref, type: ref.includes("memories/") ? "memory" : "knowledge" })),
});

test("the link map puts what links here on the left and what this links to on the right", () => {
  const map = assetMap(
    [
      group("outgoing", "xref", ["shared//knowledge/a", "personal//knowledge/b"], 14),
      group("incoming", "superseded_by", ["personal//memories/old"]),
      group("unresolved", "xref", ["personal//knowledge/not-written"]),
    ],
    [],
  );
  assert.deepEqual(
    map.left.map((group) => [group.title, group.links.map((link) => link.ref)]),
    [["Superseded by", ["personal//memories/old"]]],
  );
  assert.deepEqual(
    map.right.map((group) => [group.title, group.missing, group.more]),
    [
      ["Cross-reference", false, 12],
      ["Cross-reference (missing)", true, 0],
    ],
  );
  // A link is named as in the list of links, and says what it is and where.
  assert.deepEqual(
    map.right[0].links.map((link) => [link.label, link.note]),
    [
      ["A", "Knowledge in shared"],
      ["B", "Knowledge in personal"],
    ],
  );
  // Every row has its own place, the count of links not returned has one too, and the middle sits halfway down.
  const rows = map.right.flatMap((group) => [group.y, ...group.links.map((link) => link.y), group.more && group.moreY]);
  assert.deepEqual(
    rows.filter(Boolean),
    [...rows.filter(Boolean)].sort((a, b) => a - b),
  );
  assert.equal(new Set(rows.filter(Boolean)).size, rows.filter(Boolean).length);
  assert.equal(map.centre, map.height / 2);
});

test("similar content is marked as inferred and goes under the shorter column", () => {
  const similar = [{ ref: "shared//knowledge/a", title: "Shared A", type: "knowledge", cosine: 0.99412 }];
  const map = assetMap([group("outgoing", "xref", ["personal//knowledge/b"])], similar);
  assert.deepEqual(
    map.left.map((group) => [group.title, group.inferred, group.links[0].label, group.links[0].note]),
    [["Similar content", true, "Shared A", "99% similar, Knowledge in shared"]],
  );
  assert.equal(map.right[0].inferred, false);
  // Nothing recorded and nothing similar is an empty map, not a crash.
  assert.deepEqual(assetMap([], []), {
    height: 96,
    centre: 48,
    left: [],
    right: [],
    leftHeading: null,
    rightHeading: null,
    similarLeftOut: 0,
  });
});

test("a long path keeps its end, which names the asset, and a long title its start", () => {
  assert.equal(fit("knowledge/a", 20), "knowledge/a");
  assert.equal(fit("knowledge/disk-imaging/resume-a-restore", 16), "…esume-a-restore");
  assert.equal(fit("Resume a restore of the laptop", 16), "Resume a restor…");
});

test("a column holding only similar content is not headed as links", () => {
  const similar = [{ ref: "shared//knowledge/a", title: "Shared A", type: "knowledge", cosine: 0.9 }];
  const only = assetMap([group("outgoing", "xref", ["personal//knowledge/b"])], similar);
  assert.deepEqual([only.leftHeading, only.rightHeading], ["Similar, not linked", "Links to"]);
  // With recorded links in the same column, the heading stays.
  const mixed = assetMap(
    [
      group("incoming", "xref", ["personal//knowledge/c"]),
      group("outgoing", "xref", ["personal//knowledge/b", "personal//knowledge/d", "personal//knowledge/e"]),
    ],
    similar,
  );
  assert.deepEqual([mixed.leftHeading, mixed.rightHeading], ["Linked from", "Links to"]);
  assert.deepEqual(assetMap([], similar).leftHeading, "Similar, not linked");
});

test("similar content leaves out assets already shown as links, matched by ref", () => {
  const similar = [
    { ref: "shared//knowledge/a", title: "A friendly title", type: "knowledge", cosine: 0.99 },
    { ref: "personal//knowledge/b", title: "knowledge/b", type: "knowledge", cosine: 0.98 },
    { ref: "personal//knowledge/new", title: "New", type: "knowledge", cosine: 0.9 },
  ];
  const map = assetMap(
    [group("outgoing", "xref", ["shared//knowledge/a"]), group("incoming", "xref", ["personal//knowledge/b"])],
    similar,
  );
  const inferred = [...map.left, ...map.right].find((group) => group.inferred);
  assert.deepEqual(
    inferred.links.map((link) => link.ref),
    ["personal//knowledge/new"],
  );
  assert.equal(map.similarLeftOut, 2);
  // All similar assets already linked: no similar group at all, and the count says why.
  const none = assetMap([group("outgoing", "xref", ["personal//knowledge/b"])], [similar[1]]);
  assert.equal(
    [...none.left, ...none.right].some((group) => group.inferred),
    false,
  );
  assert.equal(none.similarLeftOut, 1);
  // A recorded link that names no bundle is in this asset's bundle: the same asset, under another name.
  const bare = assetMap(
    [group("outgoing", "xref", ["personal//knowledge/a"])],
    [
      { ref: "personal//knowledge/a", title: "A", type: "knowledge", cosine: 0.9 },
      { ref: "other//knowledge/a", title: "Elsewhere", type: "knowledge", cosine: 0.8 },
    ],
  );
  assert.deepEqual(
    bare.left.flatMap((group) => group.links.map((link) => link.ref)),
    ["other//knowledge/a"],
  );
});

test("kind labels come from the one table", () => {
  const map = assetMap([group("unresolved", "belief_peer", ["x"])], []);
  assert.equal(map.right[0].title, "Related belief (missing)");
});
