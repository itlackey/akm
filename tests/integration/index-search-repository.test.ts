// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deriveEntryProvenance } from "../../src/indexer/installations";
import type { Database } from "../../src/storage/database";
import { closeDatabase, openIndexDatabase } from "../../src/storage/repositories/index-connection";
import { upsertEntry } from "../../src/storage/repositories/index-entries-repository";
import { rebuildFts } from "../../src/storage/repositories/index-fts-repository";
import { searchCandidates } from "../../src/storage/repositories/index-search-repository";
import { upsertEmbedding } from "../../src/storage/repositories/index-vec-repository";

let dir: string;
let db: Database;
let ids: { near: number; far: number; session: number };
const everything = (candidates: readonly number[]) => new Set(candidates);

function add(name: string, type: string, vector: number[]): number {
  const id = upsertEntry(
    db,
    path.join("/stash", `${name}.md`),
    { name, type, description: `about ${name} zeppelin` },
    deriveEntryProvenance({ bundleId: "stash", adapterId: "akm" }, type, name),
  );
  upsertEmbedding(db, id, vector);
  return id;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "akm-search-repo-"));
  db = openIndexDatabase(path.join(dir, "index.db"));
  ids = {
    near: add("near", "knowledge", [1, 0, 0, 0]),
    far: add("far", "knowledge", [0, 1, 0, 0]),
    session: add("log", "session", [1, 0.1, 0, 0]),
  };
  rebuildFts(db);
});

afterEach(() => {
  closeDatabase(db);
  fs.rmSync(dir, { recursive: true, force: true });
});

const base = { query: "zeppelin", depth: 10, excludeTypes: [] as string[], eligible: everything };

describe("searchCandidates", () => {
  test("without a query vector it returns keyword candidates only", async () => {
    const result = await searchCandidates(db, base);
    expect(result.lexical.map((c) => c.id).sort()).toEqual(Object.values(ids).sort());
    expect(result.vector).toBeNull();
    expect(result.vectorError).toBeUndefined();
  });

  test("it returns vector candidates nearest first, with refs", async () => {
    const result = await searchCandidates(db, { ...base, queryVector: Promise.resolve([1, 0, 0, 0]) });
    expect(result.vector?.map((c) => c.id)).toEqual([ids.near, ids.session, ids.far]);
    expect(result.vector?.[0]?.itemRef).toBe("stash//knowledge/near");
  });

  test("the type filter narrows the keyword list, and the eligibility filter applies to both before the depth", async () => {
    const typed = await searchCandidates(db, { ...base, typeFilter: "session" });
    expect(typed.lexical.map((c) => c.id)).toEqual([ids.session]);
    const excluded = await searchCandidates(db, { ...base, excludeTypes: ["session"] });
    expect(excluded.lexical.map((c) => c.id)).not.toContain(ids.session);

    const limited = await searchCandidates(db, {
      ...base,
      depth: 1,
      eligible: (candidates) => new Set(candidates.filter((id) => id === ids.far)),
      queryVector: Promise.resolve([1, 0, 0, 0]),
    });
    expect(limited.lexical.map((c) => c.id)).toEqual([ids.far]);
    expect(limited.vector?.map((c) => c.id)).toEqual([ids.far]);
  });

  test("a failed query vector costs only the vector list", async () => {
    const failure = new Error("embedder down");
    const result = await searchCandidates(db, { ...base, queryVector: Promise.reject(failure) });
    expect(result.lexical).toHaveLength(3);
    expect(result.vector).toBeNull();
    expect(result.vectorError).toBe(failure);
  });

  test("a keyword failure reaches the caller and a later embedder rejection is not unhandled", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const keywordFailure = new Error("fts failed");
      const queryVector = new Promise<number[]>((_, reject) => setTimeout(() => reject(new Error("late")), 20));
      await expect(
        searchCandidates(db, {
          ...base,
          eligible: () => {
            throw keywordFailure;
          },
          queryVector,
        }),
      ).rejects.toBe(keywordFailure);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
