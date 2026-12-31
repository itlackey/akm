// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Integration: builds and reads a real index in isolated storage.
import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resetConfigCache } from "../../../src/core/config/config";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex } from "../../../src/indexer/indexer";
import { assets, bundles } from "../../../src/workspace";
import { bundleFileEntry, bundleFileLocation, listBundleFiles } from "../../../src/workspace/bundle-files";
import { makeConfig } from "../../_helpers/factories";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
beforeEach(() => {
  storage = withIsolatedAkmStorage();
  writeSandboxConfig({ ...makeConfig(storage.stashDir), semanticSearchMode: "off" });
  resetConfigCache();
});
afterEach(() => storage.cleanup());

test("lists real immediate entries with canonical indexed refs, never contents or fabricated refs", async () => {
  const dir = path.join(storage.stashDir, "knowledge");
  fs.writeFileSync(path.join(dir, "guide.md"), "---\ndescription: A guide\n---\n# A guide\nRead this.\n");
  await akmIndex({ stashDir: storage.stashDir, full: true });
  fs.writeFileSync(path.join(dir, "draft.txt"), "not indexed, private bytes");
  fs.mkdirSync(path.join(dir, "nested"));
  fs.writeFileSync(path.join(dir, "nested", "child.md"), "not an immediate entry");
  const before = fs.readFileSync(getDbPath());
  const result = listBundleFiles("stash", "knowledge");
  expect(result.parent).toBe("");
  expect(result.indexAvailable).toBe(true);
  expect(result.entries.map((entry) => entry.name)).toEqual(["nested", "draft.txt", "guide.md"]);
  expect(result.entries[1]?.assets).toEqual([]);
  expect(result.entries[2]?.assets).toEqual([{ ref: "stash//knowledge/guide", type: "knowledge" }]);
  expect(JSON.stringify(result)).not.toContain("private bytes");
  expect(fs.readFileSync(getDbPath())).toEqual(before);
  expect(bundleFileLocation(path.join(dir, "guide.md"))).toEqual({
    bundle: "stash",
    path: "knowledge/guide.md",
    parent: "knowledge",
  });
  const asset = (await assets.show({ ref: "stash//knowledge/guide" })) as {
    location: unknown;
  };
  expect(asset.location).toEqual(bundleFileLocation(path.join(dir, "guide.md")));
});

test("names a bundle's folder, and none for a bundle that is off or not there", () => {
  expect(bundles.folder({ bundle: "stash" })).toBe(storage.stashDir);
  expect(bundles.folder({ bundle: "elsewhere" })).toBeNull();
  const config = makeConfig(storage.stashDir);
  const off = { path: path.join(storage.stashDir, "..", "off"), enabled: false };
  fs.mkdirSync(off.path);
  writeSandboxConfig({ ...config, bundles: { ...config.bundles, off } });
  resetConfigCache();
  expect(bundles.folder({ bundle: "off" })).toBeNull();
});

test("reports a file's size and every entry's modified time", () => {
  const dir = path.join(storage.stashDir, "knowledge");
  fs.writeFileSync(path.join(dir, "sized.txt"), "12345");
  fs.mkdirSync(path.join(dir, "sub"));
  const entries = listBundleFiles("stash", "knowledge").entries;
  const file = entries.find((entry) => entry.name === "sized.txt");
  const folder = entries.find((entry) => entry.name === "sub");
  expect(file?.size).toBe(5);
  expect(file?.modified).toBe(fs.statSync(path.join(dir, "sized.txt")).mtime.toISOString());
  expect(folder?.size).toBeUndefined();
  expect(folder?.modified).toBe(fs.statSync(path.join(dir, "sub")).mtime.toISOString());
});

test("marks a file protected when akm types it env or secret, at any depth", () => {
  fs.mkdirSync(path.join(storage.stashDir, "projects", "x", "secrets"), { recursive: true });
  fs.mkdirSync(path.join(storage.stashDir, "projects", "x", "env"));
  fs.writeFileSync(path.join(storage.stashDir, "projects", "x", "secrets", "token"), "synthetic");
  fs.writeFileSync(path.join(storage.stashDir, "projects", "x", "env", "prod.env"), "A=1");
  fs.writeFileSync(path.join(storage.stashDir, "knowledge", "note.md"), "# Note\n");
  const flags = (dir: string) => listBundleFiles("stash", dir).entries.map((entry) => [entry.name, entry.protected]);
  expect(flags("projects/x/secrets")).toEqual([["token", true]]);
  expect(flags("projects/x/env")).toEqual([["prod.env", true]]);
  expect(flags("knowledge")).toEqual([["note.md", false]]);
});

test("browsing without an index remains truthful and does not create one", () => {
  fs.writeFileSync(path.join(storage.stashDir, "knowledge", "new.md"), "# New\n");
  const result = listBundleFiles("stash", "knowledge");
  expect(result.indexAvailable).toBe(false);
  expect(result.entries[0]?.assets).toEqual([]);
  expect(fs.existsSync(getDbPath())).toBe(false);
});

test("hidden entries are explicit and a large immediate folder is not silently capped", () => {
  const dir = path.join(storage.stashDir, "knowledge");
  for (let i = 0; i < 505; i++) fs.writeFileSync(path.join(dir, `file-${i}.txt`), "");
  fs.writeFileSync(path.join(dir, ".hidden"), "");
  expect(listBundleFiles("stash", "knowledge").entries).toHaveLength(505);
  expect(listBundleFiles("stash", "knowledge", true).entries).toHaveLength(506);
  expect(listBundleFiles("stash").parent).toBeNull();
});

test("rejects escaping and missing paths while showing unavailable links without following them", () => {
  fs.mkdirSync(path.join(storage.stashDir, "knowledge", "nested"));
  fs.symlinkSync(storage.dataDir, path.join(storage.stashDir, "outside"));
  fs.symlinkSync(path.join(storage.stashDir, "knowledge"), path.join(storage.stashDir, "inside"));
  fs.symlinkSync(path.join(storage.stashDir, "missing"), path.join(storage.stashDir, "broken"));
  const rows = listBundleFiles("stash").entries;
  expect(rows.find((entry) => entry.name === "outside")?.unavailable).toContain("outside");
  expect(rows.find((entry) => entry.name === "broken")?.unavailable).toContain("unavailable");
  expect(rows.find((entry) => entry.name === "inside")?.kind).toBe("directory");
  expect(listBundleFiles("stash", "inside").entries[0]?.name).toBe("nested");
  for (const relative of ["../", storage.dataDir, "outside", "outside/missing"])
    expect(() => listBundleFiles("stash", relative)).toThrow();
  expect(() => listBundleFiles("stash", "missing")).toThrow("no longer exists");
  expect(() => listBundleFiles("unknown")).toThrow("disabled or unavailable");
});

test("a disabled bundle cannot be browsed", () => {
  writeSandboxConfig({
    ...makeConfig(storage.stashDir),
    bundles: { other: { path: storage.dataDir, enabled: false } },
    defaultBundle: undefined,
    defaultWriteTarget: undefined,
  });
  resetConfigCache();
  expect(() => listBundleFiles("other")).toThrow("disabled or unavailable");
});

test("internal folder and file links retain their indexed asset identity", async () => {
  const guide = path.join(storage.stashDir, "knowledge", "guide.md");
  fs.writeFileSync(guide, "---\ndescription: A guide\n---\n# A guide\n");
  await akmIndex({ stashDir: storage.stashDir, full: true });
  fs.symlinkSync(path.dirname(guide), path.join(storage.stashDir, "shortcut"));
  fs.symlinkSync(guide, path.join(storage.stashDir, "guide-link.md"));
  expect(listBundleFiles("stash", "shortcut").entries[0]).toMatchObject({
    path: "shortcut/guide.md",
    assets: [{ ref: "stash//knowledge/guide", type: "knowledge" }],
  });
  expect(listBundleFiles("stash").entries.find((entry) => entry.name === "guide-link.md")).toMatchObject({
    path: "guide-link.md",
    symlink: true,
    assets: [{ ref: "stash//knowledge/guide", type: "knowledge" }],
  });
});

test("a symlinked bundle root keeps its configured identity when browsing internal links", async () => {
  const alias = path.join(path.dirname(storage.stashDir), "bundle-link");
  fs.symlinkSync(storage.stashDir, alias);
  process.env.AKM_BUNDLE_DIR = alias;
  writeSandboxConfig({ ...makeConfig(alias), semanticSearchMode: "off" });
  resetConfigCache();
  fs.writeFileSync(path.join(alias, "knowledge/guide.md"), "---\ndescription: A guide\n---\n# A guide\n");
  await akmIndex({ stashDir: alias, full: true });
  fs.symlinkSync(path.join(storage.stashDir, "knowledge"), path.join(alias, "shortcut"));
  expect(listBundleFiles("stash", "knowledge").entries[0]?.assets).toEqual([
    { ref: "stash//knowledge/guide", type: "knowledge" },
  ]);
  expect(listBundleFiles("stash", "shortcut").entries[0]?.assets).toEqual([
    { ref: "stash//knowledge/guide", type: "knowledge" },
  ]);
});

test("one entry is what the listing of its folder says, and only for a path the listing names", async () => {
  const dir = storage.stashDir;
  fs.writeFileSync(path.join(dir, "knowledge", "guide.md"), "---\ndescription: A guide\n---\n# A guide\n");
  await akmIndex({ stashDir: dir, full: true });
  fs.mkdirSync(path.join(dir, "secrets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "secrets", "token"), "synthetic");
  fs.writeFileSync(path.join(dir, "knowledge", ".hidden"), "");
  fs.writeFileSync(path.join(dir, "knowledge", "image.png"), Buffer.from([0, 1, 2]));
  fs.symlinkSync(path.join(dir, "knowledge"), path.join(dir, "shortcut"));
  fs.symlinkSync(path.join(dir, "secrets", "token"), path.join(dir, "knowledge", "token-link.md"));
  fs.symlinkSync(storage.dataDir, path.join(dir, "outside"));
  fs.symlinkSync(path.join(dir, "missing"), path.join(dir, "broken"));
  for (const folder of ["", "knowledge", "secrets", "shortcut"])
    for (const entry of listBundleFiles("stash", folder, true).entries)
      expect(bundleFileEntry("stash", entry.path)).toEqual(entry);
  expect(bundleFileEntry("stash", "knowledge/token-link.md").protected).toBe(true);
  expect(() => bundleFileEntry("stash", "knowledge/missing.md")).toThrow("no longer exists");
  for (const relative of ["../x", path.join(storage.dataDir, "x"), "outside/x"])
    expect(() => bundleFileEntry("stash", relative)).toThrow();
  expect(() => bundleFileEntry("unknown", "knowledge/guide.md")).toThrow("disabled or unavailable");
});
