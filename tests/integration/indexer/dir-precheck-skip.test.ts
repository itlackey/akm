// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * #900: on a no-op incremental `akm index` run, a directory whose walked file
 * set (names + max mtime) hasn't changed since it was last successfully
 * drained must not be drained again — no file read, no sha256 hash, no
 * frontmatter parse, no `adapter.recognize` call. Before the pre-drain gate
 * (`getCachedUnchangedDirState`), EVERY directory was drained on every
 * incremental run regardless of whether anything changed, which is what made
 * a no-op pass over a large corpus cost tens of CPU-minutes (see the perf
 * issue this closes).
 *
 * Verified via `_setDrainObserverForTests`, a TEST-ONLY seam fired once per
 * directory that actually reaches `drainDirDocuments` — a directory the
 * pre-drain gate skips never fires it.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex } from "../../../src/indexer/indexer";
import { _setDrainObserverForTests } from "../../../src/indexer/source-scan";
import { openDatabase } from "../../../src/storage/database";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";
import { withSeam } from "../../_helpers/seams";

let storage: IsolatedAkmStorage;

/** Write one knowledge file into its OWN directory under the stash. */
function writeKnowledgeDir(dirName: string, body: string): string {
  const filePath = path.join(storage.stashDir, "knowledge", dirName, "note.md");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `---\ndescription: ${dirName}\n---\n\n# ${dirName}\n\n${body}\n`, "utf8");
  return filePath;
}

async function indexWithDrainObserver(): Promise<{
  drainedDirs: string[];
  result: Awaited<ReturnType<typeof akmIndex>>;
}> {
  const drainedDirs: string[] = [];
  const result = await withSeam(
    _setDrainObserverForTests,
    (dirPath: string) => drainedDirs.push(dirPath),
    () => akmIndex({ stashDir: storage.stashDir }),
  );
  return { drainedDirs, result };
}

/**
 * Index once, and what it took: the files of `dir` that were read, how often they were looked at, how many stored
 * documents were parsed, and how often the recorded stats of a directory were.
 */
async function indexCounting(dir: string) {
  const read = spyOn(fs, "readFileSync");
  const looks = [spyOn(fs, "statSync"), spyOn(fs, "lstatSync")];
  const parse = spyOn(JSON, "parse");
  try {
    const result = await akmIndex({ stashDir: storage.stashDir });
    const ofDir = (calls: unknown[][]) =>
      calls.map(([file]) => String(file)).filter((file) => path.dirname(file) === dir && file.endsWith(".md"));
    const parsed = parse.mock.calls.map(([text]) => String(text));
    return {
      result,
      read: [...new Set(ofDir(read.mock.calls).map((file) => path.basename(file)))].sort(),
      stats: looks.flatMap((spy) => ofDir(spy.mock.calls)).length,
      documents: parsed.filter((text) => text.includes('"filename":')).length,
      directoryStats: parsed.filter((text) => text.startsWith('{"note-')).length,
    };
  } finally {
    for (const spy of [read, ...looks, parse]) spy.mockRestore();
  }
}

function indexedRows() {
  const db = openDatabase(getDbPath(), { readonly: true });
  try {
    return db
      .prepare(
        "SELECT id, item_ref, type, bundle_id, adapter_id, file_path, content_hash, document_json FROM entries ORDER BY item_ref",
      )
      .all() as Array<{ id: number; item_ref: string }>;
  } finally {
    db.close();
  }
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  writeSandboxConfig({ semanticSearchMode: "off" });
});

afterEach(() => {
  storage.cleanup();
});

describe("#900 pre-drain freshness gate", () => {
  test("an asset removed after listing does not abort the index", async () => {
    const removed = writeKnowledgeDir("removed", "This asset will disappear.");
    writeKnowledgeDir("kept", "This asset survives.");
    await akmIndex({ stashDir: storage.stashDir });

    const result = await withSeam(
      _setDrainObserverForTests,
      (dirPath: string) => {
        if (dirPath === path.dirname(removed)) fs.unlinkSync(removed);
      },
      () => akmIndex({ stashDir: storage.stashDir, full: true }),
    );

    expect(result.totalEntries).toBe(1);
    expect((await akmIndex({ stashDir: storage.stashDir })).totalEntries).toBe(1);
  });

  test("a no-op incremental run drains no directory", async () => {
    writeKnowledgeDir("alpha", "Alpha body.");
    writeKnowledgeDir("beta", "Beta body.");
    const full = await akmIndex({ stashDir: storage.stashDir });
    expect(full.mode).toBe("full");
    expect(full.totalEntries).toBe(2);

    const { drainedDirs, result } = await indexWithDrainObserver();

    expect(result.mode).toBe("incremental");
    expect(result.totalEntries).toBe(2);
    expect(result.directoriesScanned).toBe(0);
    expect(result.directoriesSkipped).toBe(2);
    expect(drainedDirs).toEqual([]);
  });

  // The gate must not be fooled by a timestamp that ordinary tooling can
  // restore (`touch -r`, `rsync --times`, `cp -p`, archive extraction).
  test("an edit that preserves mtime still drains the directory", async () => {
    const alphaPath = writeKnowledgeDir("alpha", "Alpha body.");
    writeKnowledgeDir("beta", "Beta body.");
    // Pin an exact whole-second timestamp BEFORE the first index so restoring it
    // round-trips bit-for-bit, the way `touch -r` does. Restoring a stat'd mtime
    // instead would truncate its sub-millisecond part and change the value,
    // which a max-mtime fingerprint would notice by accident.
    const pinned = new Date("2026-03-04T05:06:07.000Z");
    fs.utimesSync(alphaPath, pinned, pinned);
    await akmIndex({ stashDir: storage.stashDir });

    fs.writeFileSync(alphaPath, "---\ndescription: alpha\n---\n\n# alpha\n\nRewritten alpha body.\n", "utf8");
    fs.utimesSync(alphaPath, pinned, pinned); // put the clock back, exactly
    expect(fs.statSync(alphaPath).mtimeMs).toBe(pinned.getTime());

    const { drainedDirs, result } = await indexWithDrainObserver();

    expect(result.mode).toBe("incremental");
    expect(drainedDirs).toHaveLength(1);
    expect(path.resolve(drainedDirs[0]!)).toBe(path.resolve(path.dirname(alphaPath)));
  });

  // A max-mtime fingerprint only ever saw the newest file, so an edit to any
  // other file that landed below that max was invisible.
  test("editing a non-newest file below the directory's max mtime still drains it", async () => {
    const olderPath = writeKnowledgeDir("gamma", "Older body.");
    const newerPath = path.join(path.dirname(olderPath), "newer.md");
    fs.writeFileSync(newerPath, "---\ndescription: newer\n---\n\n# newer\n\nNewer sibling.\n", "utf8");
    fs.utimesSync(olderPath, new Date("2020-01-01"), new Date("2020-01-01"));
    fs.utimesSync(newerPath, new Date("2026-01-01"), new Date("2026-01-01"));
    await akmIndex({ stashDir: storage.stashDir });

    fs.writeFileSync(olderPath, "---\ndescription: gamma\n---\n\n# gamma\n\nRewritten older body.\n", "utf8");
    fs.utimesSync(olderPath, new Date("2021-06-01"), new Date("2021-06-01")); // still below the max

    const { drainedDirs } = await indexWithDrainObserver();

    expect(drainedDirs.map((d) => path.resolve(d))).toContain(path.resolve(path.dirname(olderPath)));
  });

  test("modifying one file's content drains ONLY its own directory", async () => {
    const alphaPath = writeKnowledgeDir("alpha", "Alpha body.");
    writeKnowledgeDir("beta", "Beta body.");
    await akmIndex({ stashDir: storage.stashDir });

    // Bump both content and mtime so the change is unambiguous to the walk.
    fs.writeFileSync(alphaPath, "---\ndescription: alpha\n---\n\n# alpha\n\nUpdated alpha body.\n", "utf8");
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(alphaPath, future, future);

    const { drainedDirs, result } = await indexWithDrainObserver();

    expect(result.mode).toBe("incremental");
    expect(result.directoriesScanned).toBe(1);
    expect(result.directoriesSkipped).toBe(1);
    expect(drainedDirs).toHaveLength(1);
    expect(path.resolve(drainedDirs[0]!)).toBe(path.resolve(path.dirname(alphaPath)));
  });

  test("in a changed directory only the files that changed are read, and the index is that of a build from nothing", async () => {
    const dir = path.join(storage.stashDir, "knowledge");
    const write = (name: string, body: string) =>
      fs.writeFileSync(path.join(dir, name), `---\ndescription: ${name}\n---\n\n# ${name}\n\n${body}\n`, "utf8");
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 20; i++) write(`note-${i}.md`, `Body ${i}.`);
    await akmIndex({ stashDir: storage.stashDir });
    const ids = indexedRows().map(({ id, item_ref }) => [item_ref, id]);

    write("note-3.md", "An edited body.");
    write("added.md", "A new file.");
    fs.rmSync(path.join(dir, "note-5.md"));
    fs.renameSync(path.join(dir, "note-7.md"), path.join(dir, "renamed.md"));
    const { result, read } = await indexCounting(dir);
    expect(read).toEqual(["added.md", "note-3.md", "renamed.md"]);
    expect(result.directoriesScanned).toBe(1);
    expect(result.generatedMetadata).toBe(20);
    expect(result.totalEntries).toBe(20);
    // The rows of files left alone keep their ids, and with them their vectors.
    const kept = new Map(indexedRows().map(({ id, item_ref }) => [item_ref, id]));
    for (const [ref, id] of ids) {
      if (!/note-[57]$/.test(String(ref))) expect(kept.get(ref as string)).toBe(id as number);
    }

    const updated = indexedRows().map(({ id: _id, ...row }) => row);
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${getDbPath()}${suffix}`, { force: true });
    await akmIndex({ stashDir: storage.stashDir });
    expect(updated).toEqual(indexedRows().map(({ id: _id, ...row }) => row));

    // The next edit reads one file again: the state it left names every file.
    write("note-0.md", "Edited later.");
    expect((await indexCounting(dir)).read).toEqual(["note-0.md"]);
  });

  test("a package.json beside scripts is part of what each of them says: adding, editing or removing it updates them", async () => {
    const dir = path.join(storage.stashDir, "scripts", "tools");
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ["build.sh", "deploy.sh"]) fs.writeFileSync(path.join(dir, name), "#!/bin/sh\ntrue\n");
    writeKnowledgeDir("alpha", "Alpha body.");
    const manifest = path.join(dir, "package.json");
    const describe = (description: string) => fs.writeFileSync(manifest, JSON.stringify({ description }));
    const descriptions = () =>
      (indexedRows() as unknown as Array<{ type: string; document_json: string }>)
        .filter(({ type }) => type === "script")
        .map(({ document_json }) => JSON.parse(document_json).description);
    await akmIndex({ stashDir: storage.stashDir });
    const plain = descriptions();

    describe("The first words.");
    expect((await indexWithDrainObserver()).drainedDirs).toEqual([dir]);
    expect(descriptions()).toEqual(["The first words.", "The first words."]);
    describe("Other words.");
    expect((await indexWithDrainObserver()).drainedDirs).toEqual([dir]);
    expect(descriptions()).toEqual(["Other words.", "Other words."]);
    expect((await indexWithDrainObserver()).drainedDirs).toEqual([]);
    fs.rmSync(manifest);
    expect((await indexWithDrainObserver()).drainedDirs).toEqual([dir]);
    expect(descriptions()).toEqual(plain);
  });

  test("a changed directory costs one look at each file and no parse of the other documents", async () => {
    const dir = path.join(storage.stashDir, "knowledge");
    const write = (i: number, body: string) =>
      fs.writeFileSync(path.join(dir, `note-${i}.md`), `---\ndescription: Note ${i}\n---\n\n${body}\n`, "utf8");
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 40; i++) write(i, "Body.");
    await akmIndex({ stashDir: storage.stashDir });

    const idle = await indexCounting(dir);
    expect(idle).toMatchObject({ read: [], stats: 40, documents: 0, directoryStats: 1 });
    write(3, "An edited body.");
    const edited = await indexCounting(dir);
    expect(edited).toMatchObject({ read: ["note-3.md"], directoryStats: 1 });
    // The edited file is looked at again when its row is written, and its stored document is compared with the new one.
    expect(edited.stats).toBe(41);
    expect(edited.documents).toBe(1);
  });

  test("a file with no row is read again with its directory, so its warning is given again", async () => {
    const dir = path.join(storage.stashDir, "workflows");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "broken.md"), "---\ndescription: broken\n---\n\nNo steps.\n", "utf8");
    const good = path.join(dir, "good.md");
    const source = (body: string) => `---\ndescription: good\n---\n\n# Good\n\n## Step: One\n\n${body}\n`;
    fs.writeFileSync(good, source("Do it."), "utf8");
    const first = await akmIndex({ stashDir: storage.stashDir });
    fs.writeFileSync(good, source("Do it twice."), "utf8");
    const second = await akmIndex({ stashDir: storage.stashDir });
    expect(second.warnings).toEqual(first.warnings);
    expect(second.warnings?.join()).toContain("broken.md");
  });
});
