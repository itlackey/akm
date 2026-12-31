// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Integration: reads a real index and the files of a bundle in isolated storage.
import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resetConfigCache, saveConfig } from "../../../src/core/config/config";
import { akmIndex } from "../../../src/indexer/indexer";
import { assets } from "../../../src/workspace";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
const write = (file: string, text: string) => {
  const target = path.join(storage.stashDir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
};
const index = () => akmIndex({ stashDir: storage.stashDir, full: true });
/** Every link as "direction kind title-or-ref". */
const lines = async (ref: string) =>
  (await assets.links({ ref })).links.flatMap((group) =>
    group.assets.map((asset) => `${group.direction} ${group.kind} ${asset.title ?? asset.ref}`),
  );

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  saveConfig({
    semanticSearchMode: "off",
    bundles: { stash: { path: storage.stashDir, writable: true } },
    defaultBundle: "stash",
    registries: [],
  });
  resetConfigCache();
});
afterEach(() => storage.cleanup());

test("links in the text count, both ways, with the asset's title", async () => {
  write(
    "knowledge/db/runbook.md",
    [
      "---\ntitle: Database runbook\n---\n# Runbook\n",
      "Read the [handover](handover%20notes.md#who), [again](./handover%20notes.md), the [skill](../../skills/check/SKILL.md),",
      "[this page](runbook.md), [the web](https://example.com/x.md), [nothing](gone.md), [outside](../../../out.md) and `[code](../other.md)`.",
    ].join("\n"),
  );
  write("knowledge/db/handover notes.md", "# Handover\n\nSee the [runbook](runbook.md).\n");
  write("knowledge/other.md", "The [runbook](db/runbook.md), with no heading.\n");
  write("skills/check/SKILL.md", "---\nname: check\ndescription: Checks\n---\n# Check\n\nText.\n");
  await index();

  expect(await lines("knowledge/db/runbook")).toEqual([
    "incoming links_to Handover",
    "incoming links_to stash//knowledge/other",
    "outgoing links_to Handover",
    "outgoing links_to Check",
    "unresolved links_to knowledge/db/gone",
  ]);
  const { links } = await assets.links({ ref: "skills/check" });
  expect(links).toEqual([
    {
      direction: "incoming",
      kind: "links_to",
      total: 1,
      assets: [{ ref: "stash//knowledge/db/runbook", type: "knowledge", title: "Database runbook" }],
    },
  ]);
  // A reader is told of the link whose file is gone, and not of a path outside the bundle.
  expect((await assets.show({ ref: "knowledge/db/runbook" })).brokenLinks).toEqual(["gone.md"]);
});

test("a wikilink counts too, from another bundle as well", async () => {
  const other = path.join(storage.root, "other");
  fs.mkdirSync(path.join(other, "knowledge"), { recursive: true });
  saveConfig({
    semanticSearchMode: "off",
    bundles: { stash: { path: storage.stashDir, writable: true }, other: { path: other, writable: true } },
    defaultBundle: "stash",
    registries: [],
  });
  resetConfigCache();
  write(
    "knowledge/a.md",
    "# A\n\n[[knowledge/b|the other]], [[knowledge/b#top]], `[[knowledge/c]]` and [[knowledge/gone]].\n",
  );
  write("knowledge/b.md", "# B\n");
  write("knowledge/c.md", "# C\n");
  // The same file name in another bundle is another asset: only the ref that names this bundle links here.
  fs.writeFileSync(path.join(other, "knowledge", "x.md"), "# X\n\n[[stash//knowledge/b]]\n");
  fs.writeFileSync(path.join(other, "knowledge", "y.md"), "# Y\n\n[[knowledge/b]] and [b](b.md)\n");
  await index();
  expect(await lines("knowledge/a")).toEqual(["outgoing links_to B", "unresolved links_to knowledge/gone"]);
  expect(await lines("stash//knowledge/b")).toEqual(["incoming links_to X", "incoming links_to A"]);
});

test("a declared link keeps its kind, is not repeated for a link in the text, and may name nothing", async () => {
  write("knowledge/a.md", "---\nxrefs: [knowledge/b, knowledge/gone]\n---\n# A\n\nSee [B](b.md) and [C](c.md).\n");
  write("knowledge/b.md", "# B\n");
  write("knowledge/c.md", "# C\n");
  await index();
  expect(await lines("knowledge/a")).toEqual([
    "outgoing xref B",
    "unresolved xref knowledge/gone",
    "outgoing links_to C",
  ]);
  expect(await lines("knowledge/b")).toEqual(["incoming xref A"]);
});

test("the links are the index's: a file changed since shows the links it had until the next index", async () => {
  write("knowledge/a.md", "# A\n\n[B](b.md)\n");
  write("knowledge/b.md", "# B\n");
  await index();
  write("knowledge/a.md", "# A\n\nNo link.\n");
  expect(await lines("knowledge/b")).toEqual(["incoming links_to A"]);
  await akmIndex({ stashDir: storage.stashDir });
  expect(await lines("knowledge/b")).toEqual([]);
});

test("a protected file is not read for links, and an asset new since the index is indexed when it is asked for", async () => {
  write("knowledge/a.md", "# A\n");
  write("secrets/note.md", "[A](../knowledge/a.md)\n");
  await index();
  expect(await assets.links({ ref: "knowledge/a" })).toEqual({ available: true, links: [] });
  expect(await assets.links({ ref: "secrets/note.md" })).toEqual({ available: false, links: [] });
  // The answer does not depend on whether the asset was opened first.
  write("knowledge/new.md", "# New\n\n[A](a.md)\n");
  expect(await lines("knowledge/new")).toEqual(["outgoing links_to A"]);
});

test("with no index there are no links to show", async () => {
  write("knowledge/a.md", "# A\n");
  expect(await assets.links({ ref: "knowledge/a" })).toEqual({ available: false, links: [] });
});

test("a kind with many links lists the first 100 and counts them all", async () => {
  write("knowledge/hub.md", "# Hub\n");
  for (let i = 0; i < 120; i++) write(`knowledge/n${i}.md`, "[Hub](hub.md)\n");
  await index();
  const [group] = (await assets.links({ ref: "knowledge/hub" })).links;
  expect([group?.total, group?.assets.length]).toEqual([120, 100]);
});
