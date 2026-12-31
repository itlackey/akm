// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The BM25 totals of `entries_fts` (its row count, and the token counts the average document length comes from) are
 * those of the entries it holds, so an index that was updated scores like a fresh index of the same files (#1048).
 *
 * FTS5 before SQLite 3.54.0 leaves a deleted row in the totals of a contentless table, so there akm writes the
 * content-bearing layout, whose totals every SQLite keeps. An edit then writes the row of its own file with each of them.
 * akms with different SQLites share one index: neither rebuilds the other's table, and one that spoils its totals says so.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getDbPath } from "../../../src/core/paths";
import { akmIndex } from "../../../src/indexer/indexer";
import { type Database, openDatabase } from "../../../src/storage/database";
import { isContentlessFtsDdl, readTableSql } from "../../../src/storage/repositories/index-entry-schema";
import {
  rebuildFts,
  rebuildFtsIfTotalsStale,
  replaceFtsEntry,
} from "../../../src/storage/repositories/index-fts-repository";
import { ensureSchema } from "../../../src/storage/repositories/index-schema";
import { recordSql } from "../../_helpers/db-reads";
import { indexWrittenAssets } from "../../_helpers/index-written-files";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";

const QUERIES = ["topic3", "widget7", "note", "words", "twice"];
let storage: IsolatedAkmStorage;

function notePath(i: number): string {
  return path.join(storage.stashDir, "knowledge", `note-${i}.md`);
}

function writeNote(i: number, extra = ""): void {
  fs.mkdirSync(path.dirname(notePath(i)), { recursive: true });
  fs.writeFileSync(
    notePath(i),
    `---\ndescription: Note ${i} about topic${i % 7} and widget${i}.\n---\n# Note ${i}\n\nIt mentions topic${i % 7} twice: topic${i % 7}. ${extra}\n`,
    "utf8",
  );
}

async function index(options: { full?: boolean } = {}): Promise<void> {
  await akmIndex({ stashDir: storage.stashDir, ...options });
}

/** Index, and how many rows of the search table that wrote. */
async function rowsWritten(options: { full?: boolean } = {}): Promise<number> {
  const { calls } = await recordSql(() => index(options));
  return calls.filter(({ sql }) => sql.startsWith("INSERT INTO entries_fts (rowid")).length;
}

/** The handle as a SQLite of `version` answers: it says which it is, and works as the linked one. */
function linkedTo(version: string, db: Database): Database {
  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => target.prepare(sql.replace("sqlite_version()", `'${version}'`));
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Open the index for writing as akm does with a SQLite of `version`, and `run` what it does there. */
function openWith(version: string, run: (db: Database) => void = () => {}): void {
  const real = openDatabase(getDbPath());
  try {
    const db = linkedTo(version, real);
    ensureSchema(db);
    run(db);
  } finally {
    real.close();
  }
}

/** The content-bearing table an older SQLite writes. */
const writeAnew = (): void => openWith("3.51.0", rebuildFts);

/** Writes the row of one entry again, as a save of its file does. */
function saveAgain(db: Database): void {
  const { id, document_json } = db
    .prepare<{ id: number; document_json: string }>("SELECT id, document_json FROM entries LIMIT 1")
    .get() as { id: number; document_json: string };
  replaceFtsEntry(db, id, JSON.parse(document_json));
}

function marked(): boolean {
  const db = openDatabase(getDbPath(), { readonly: true });
  try {
    return db.prepare("SELECT 1 FROM index_meta WHERE key = 'ftsTotalsStale'").get() != null;
  } finally {
    db.close();
  }
}

function contentless(): boolean {
  const db = openDatabase(getDbPath(), { readonly: true });
  try {
    return isContentlessFtsDdl(readTableSql(db, "entries_fts"));
  } finally {
    db.close();
  }
}

/** FTS5's own row total for a table: the first varint of its averages record. */
function rowTotal(db: Database, table: string): number {
  const row = db.prepare(`SELECT block FROM ${table}_data WHERE id = 1`).get() as { block: Uint8Array } | null;
  let total = 0;
  let shift = 0;
  for (const byte of row ? new Uint8Array(row.block) : []) {
    total += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if (!(byte & 0x80)) break;
  }
  return total;
}

function ftsRowTotal(): number {
  const db = openDatabase(getDbPath(), { readonly: true });
  try {
    return rowTotal(db, "entries_fts");
  } finally {
    db.close();
  }
}

function entryCount(): number {
  const db = openDatabase(getDbPath(), { readonly: true });
  try {
    return (db.prepare("SELECT COUNT(*) AS n FROM entries").get() as { n: number }).n;
  } finally {
    db.close();
  }
}

/** BM25 score of every entry each query matches, by `item_ref`. */
function scores(): Record<string, Record<string, number>> {
  const db = openDatabase(getDbPath(), { readonly: true });
  try {
    const out: Record<string, Record<string, number>> = {};
    for (const query of QUERIES) {
      const rows = db
        .prepare(
          `SELECT e.item_ref AS ref, bm25(entries_fts, 0, 1, 1, 1, 1, 1) AS score
             FROM entries_fts JOIN entries e ON e.id = entries_fts.rowid
            WHERE entries_fts MATCH ? ORDER BY e.item_ref`,
        )
        .all(query) as Array<{ ref: string; score: number }>;
      out[query] = Object.fromEntries(rows.map((row) => [row.ref, row.score]));
    }
    return out;
  } finally {
    db.close();
  }
}

/** Index the same files into a brand-new index.db and score them. */
async function freshScores(): Promise<Record<string, Record<string, number>>> {
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${getDbPath()}${suffix}`, { force: true });
  await index();
  return scores();
}

function expectSameScores(
  actual: Record<string, Record<string, number>>,
  expected: Record<string, Record<string, number>>,
) {
  expect(Object.keys(actual)).toEqual(Object.keys(expected));
  for (const query of Object.keys(expected)) {
    expect(Object.keys(actual[query] ?? {})).toEqual(Object.keys(expected[query] ?? {}));
    for (const [ref, score] of Object.entries(expected[query] ?? {})) {
      expect(actual[query]?.[ref]).toBeCloseTo(score, 10);
    }
  }
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  writeSandboxConfig({ semanticSearchMode: "off" });
  for (let i = 1; i <= 30; i++) writeNote(i);
});

afterEach(() => storage.cleanup());

/** Edits, removes and adds a note, which keeps the number of them. */
function change(): void {
  writeNote(3, "Words added to one note.");
  fs.rmSync(notePath(5));
  writeNote(31, "A note added later, with words.");
}

describe("the BM25 totals of entries_fts", () => {
  test("an index updated in place scores like a fresh index of the same files", async () => {
    await index();
    expect(ftsRowTotal()).toBe(30);
    change();
    await index();
    expect(entryCount()).toBe(30);
    expect(ftsRowTotal()).toBe(30);
    expectSameScores(scores(), await freshScores());
  });

  test("opening the index leaves either layout, whichever SQLite opens it", async () => {
    await index();
    const layout = contentless();
    for (const version of ["3.51.0", "3.54.1"]) openWith(version);
    expect(contentless()).toBe(layout);
    writeAnew();
    for (const version of ["3.51.0", "3.54.1"]) openWith(version);
    expect(contentless()).toBe(false);
  });

  test("a row an older SQLite takes out of a contentless table is put right by the next `akm index`, once", async () => {
    await index();
    // This run's SQLite may be an older one, whose table is not contentless.
    openWith("3.54.1", rebuildFts);
    openWith("3.54.1", saveAgain);
    expect(marked()).toBe(false);
    openWith("3.51.0", saveAgain);
    expect(marked()).toBe(true);

    openWith("3.51.0", (db) => expect(rebuildFtsIfTotalsStale(db)).toBe(true));
    expect(contentless()).toBe(false);
    openWith("3.51.0", saveAgain);
    expect(marked()).toBe(false);
    openWith("3.51.0", (db) => expect(rebuildFtsIfTotalsStale(db)).toBe(false));

    // 0.10.261213 sets the mark on this layout as well, whose totals are right.
    openWith("3.51.0", (db) => {
      db.exec("INSERT INTO index_meta (key, value) VALUES ('ftsTotalsStale', '1')");
      expect(rebuildFtsIfTotalsStale(db)).toBe(false);
    });
    expect(marked()).toBe(false);
  });

  test("an edit writes one row in the layout of an older SQLite too, and scores like a fresh index", async () => {
    await index();
    const fresh = scores();
    writeAnew();
    expectSameScores(scores(), fresh);
    writeNote(7, "Words added to one note.");
    expect(await rowsWritten()).toBe(1);
    change();
    await index();
    expect(contentless()).toBe(false);
    expect(ftsRowTotal()).toBe(30);
    expectSameScores(scores(), await freshScores());
  });

  test("`akm index --full` writes the rows once, in the layout that suits the SQLite it runs on", async () => {
    expect(await rowsWritten()).toBe(30);
    const layout = contentless();
    writeAnew();
    writeNote(3, "Words added to one note.");
    expect(await rowsWritten({ full: true })).toBe(30);
    expect(contentless()).toBe(layout);
    expect(ftsRowTotal()).toBe(30);
    expectSameScores(scores(), await freshScores());
  });

  test("a full build that cannot scan a source keeps that source's rows searchable", async () => {
    const team = path.join(storage.root, "team");
    fs.mkdirSync(path.join(team, "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(team, "knowledge", "kept.md"), "---\ndescription: Kept widget7.\n---\n# Kept\n");
    writeSandboxConfig({ semanticSearchMode: "off", bundles: { team: { path: team } } });
    await index();
    const before = scores();
    expect(before.widget7?.["team//knowledge/kept"]).toBeDefined();

    fs.rmSync(team, { recursive: true });
    await index({ full: true });
    expect(entryCount()).toBe(31);
    expect(ftsRowTotal()).toBe(31);
    expectSameScores(scores(), before);
  });

  test("a row replaced by the write-path index is out of the totals", async () => {
    await index();
    // `akm remember`, `akm proposal accept` and the like index the file they wrote in a process of their own.
    writeNote(7, "Words added to one note.");
    expect(await indexWrittenAssets(storage.stashDir, [notePath(7)])).toBe(true);
    expect(ftsRowTotal()).toBe(30);
    expect(await rowsWritten()).toBe(0);
    expectSameScores(scores(), await freshScores());
  });

  test("totals an older SQLite left too high are put right by the next `akm index`", async () => {
    await index();
    const before = scores();
    // The totals count a row that is no longer there, and akm set this mark when it was taken out.
    const db = openDatabase(getDbPath());
    db.exec("INSERT INTO entries_fts (rowid, content) VALUES (1000, 'a replaced row of six words')");
    db.exec("INSERT INTO index_meta (key, value) VALUES ('ftsTotalsStale', '1')");
    db.close();
    expect(ftsRowTotal()).toBe(31);
    expect(scores()).not.toEqual(before);

    expect(await rowsWritten()).toBe(30);
    expect(ftsRowTotal()).toBe(30);
    expectSameScores(scores(), before);
    expect(await rowsWritten()).toBe(0);
  });
});
