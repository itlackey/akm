// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmSearch } from "../../src/commands/read/search";
import { assembleAsset } from "../../src/core/asset/asset-serialize";
import { parseFrontmatter } from "../../src/core/asset/frontmatter";
// Integration: opens a real index database (akmIndex + filtered akmSearch) to
// prove a synced child's scope reaches scoped retrieval.
import { slugForPath } from "../../src/core/bundle-id";
import { localDateStamp } from "../../src/core/common";
import { saveConfig } from "../../src/core/config/config";
import { _setWarnSinkForTests } from "../../src/core/warn";
import { akmIndex } from "../../src/indexer/indexer";
import { runMemoryInferencePass } from "../../src/indexer/passes/memory-inference";
import { scopeFromFrontmatter } from "../../src/indexer/passes/metadata";
import type { SearchSource } from "../../src/indexer/search/search-source";
import { _setChatCompletionForTests } from "../../src/llm/client";
import { testLlmRunner } from "../_helpers/llm-runner";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";
import { overrideSeam, withSeam } from "../_helpers/seams";
import { expectSameExceptUpdated } from "../_helpers/updated-today";

let storage: IsolatedAkmStorage;
let requests: number;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  requests = 0;
  fs.mkdirSync(path.join(storage.stashDir, "memories"), { recursive: true });
  overrideSeam(_setChatCompletionForTests, async () => {
    requests += 1;
    return JSON.stringify({ noChange: true });
  });
});
afterEach(() => storage.cleanup());

const MEMORY_ENDPOINT = "http://127.0.0.1:1/v1/chat/completions";

function config(writable?: boolean) {
  return {
    semanticSearchMode: "off" as const,
    bundles: { stash: { path: storage.stashDir, ...(writable === undefined ? {} : { writable }) } },
    defaultBundle: "stash",
    connections: { memory: { endpoint: MEMORY_ENDPOINT, models: { fast: "scripted" } } },
  };
}
function run(
  sources: SearchSource[] = [
    { bundleId: slugForPath(storage.stashDir), path: storage.stashDir, isDefault: true, writable: true },
  ],
  cfg = config(),
) {
  return runMemoryInferencePass({
    config: cfg,
    llmRunner: testLlmRunner({ endpoint: MEMORY_ENDPOINT, model: "scripted", request: {} }, "memory"),
    sources,
  });
}
function memoryFile(name: string, root = storage.stashDir): string {
  return path.join(root, "memories", `${name}.md`);
}
function writeParent(fm: Record<string, unknown>, root = storage.stashDir): string {
  const file = memoryFile("tunnel", root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    assembleAsset({ inferenceProcessed: true, ...fm }, "The operator requested a tunnel restart."),
  );
  return file;
}
function writeChild(fm: Record<string, unknown>, root = storage.stashDir): string {
  const file = memoryFile("tunnel.derived", root);
  fs.writeFileSync(
    file,
    assembleAsset(
      {
        inferred: true,
        captureMode: "background",
        source: "memories/tunnel",
        description: "Tunnel restart was requested; completion unknown.",
        tags: ["tunnel", "restart"],
        derivedFrom: "tunnel",
        ...fm,
      },
      "# Tunnel restart request\n\nA restart was requested.\n",
    ),
  );
  return file;
}
function childScope(file: string) {
  return scopeFromFrontmatter(parseFrontmatter(fs.readFileSync(file, "utf8")).data);
}
/** Pin mtime in the past so an unwanted rewrite is visible even within one clock tick. */
function pinMtime(file: string): number {
  const past = new Date("2026-01-01T00:00:00Z");
  fs.utimesSync(file, past, past);
  return fs.statSync(file).mtimeMs;
}
async function searchUser(user: string) {
  return (await akmSearch({ query: "tunnel", filters: { user }, skipLogging: true })).hits.filter(
    (hit): hit is typeof hit & { ref: string; expandTo?: string } => "ref" in hit,
  );
}
async function reindex() {
  saveConfig(config());
  await akmIndex({ stashDir: storage.stashDir, full: true });
}

test("an existing unscoped child of a scoped parent gets the parent's scope and becomes reachable under the filter", async () => {
  writeParent({ scope_user: "alice" });
  const child = writeChild({});
  await reindex();
  const before = await searchUser("alice");
  expect(before.some((hit) => hit.ref === "memories/tunnel.derived")).toBe(false);
  expect(before.find((hit) => hit.ref === "memories/tunnel")?.expandTo).toBeUndefined();

  const result = await run();
  expect(result).toMatchObject({ considered: 0, scopeSynced: 1, writtenFacts: 0 });
  expect(result.writtenPaths).toEqual([child]);
  expect(requests).toBe(0);
  expect(childScope(child)).toEqual({ user: "alice" });

  await reindex();
  const after = await searchUser("alice");
  // Once both are reachable they are one result (the parent), which points at the child with expandTo.
  expect(after.some((hit) => hit.ref === "memories/tunnel.derived")).toBe(false);
  expect(after.find((hit) => hit.ref === "memories/tunnel")?.expandTo).toBe("memories/tunnel.derived");
  expect(await searchUser("bob")).toHaveLength(0);
  expect((await run()).scopeSynced).toBe(0);
});

test("syncing the scope of a child with generation provenance keeps its generated and observed, and stamps updated", async () => {
  writeParent({ scope_user: "alice" });
  const provenance = {
    generated: { by: "akm/0.10.0", at: "2026-10-21T09:30:00.000Z" },
    observed: "2026-06-14",
    updated: "2026-10-21",
    evidence: "No completion event.",
    evidenceSources: ["sessions/claude/lab"],
  };
  const child = writeChild(provenance);
  expect((await run()).scopeSynced).toBe(1);
  const data = parseFrontmatter(fs.readFileSync(child, "utf8")).data;
  const { updated: _written, ...kept } = provenance;
  expect(data).toMatchObject(kept);
  expect(data.updated).toBe(localDateStamp(new Date()));
  expect(childScope(child)).toEqual({ user: "alice" });
});

test("a later parent scope edit propagates to the child, including removal", async () => {
  const parent = writeParent({ scope_user: "alice" });
  const child = writeChild({ scope_user: "alice" });
  expect((await run()).scopeSynced).toBe(0);

  writeParent({ scope_user: "bob", scope_agent: "helper", scope_run: 42 });
  expect((await run()).scopeSynced).toBe(1);
  expect(childScope(child)).toEqual({ user: "bob", agent: "helper", run: "42" });
  expect(parseFrontmatter(fs.readFileSync(child, "utf8")).data.scope_run).toBe("42");

  writeParent({});
  expect((await run()).scopeSynced).toBe(1);
  expect(childScope(child)).toEqual({});
  expect(Object.keys(parseFrontmatter(fs.readFileSync(child, "utf8")).data).some((k) => k.startsWith("scope"))).toBe(
    false,
  );
  expect(fs.existsSync(parent)).toBe(true);
});

test("a child whose scope already matches is not rewritten (bytes and mtime)", async () => {
  writeParent({ scope_user: " alice ", scope_run: 7 });
  const child = writeChild({ scope_user: "alice", scope_run: "7" });
  const bytes = fs.readFileSync(child, "utf8");
  const mtime = pinMtime(child);
  const result = await run();
  expect(result.scopeSynced).toBe(0);
  expect(result.writtenPaths).toEqual([]);
  expect(fs.readFileSync(child, "utf8")).toBe(bytes);
  expect(fs.statSync(child).mtimeMs).toBe(mtime);
});

test("only the scope lines change: body and other frontmatter are preserved byte for byte", async () => {
  writeParent({ scope_user: "bob", scope_channel: "lab" });
  const child = memoryFile("tunnel.derived");
  const head = [
    "---",
    "# authored comment",
    "inferred: true",
    "title: 'Quoted: title'",
    "tags: [tunnel, restart]",
    "derivedFrom: tunnel",
    "source: memories/tunnel",
  ];
  const body = '\n\nBody line one\n  indented "quoted" line\n---\nnot frontmatter';
  fs.writeFileSync(child, [...head, "scope_user: alice", "scope_agent: stale", "---", body].join("\n"));
  expect((await run()).scopeSynced).toBe(1);
  expectSameExceptUpdated(
    fs.readFileSync(child, "utf8"),
    [...head, "scope_user: bob", "scope_channel: lab", "---", body].join("\n"),
  );
});

test("files that are not this parent's inferred child are never touched", async () => {
  writeParent({ scope_user: "alice" });
  const child = writeChild({ inferred: false });
  const notInferred = fs.readFileSync(child, "utf8");
  expect((await run()).scopeSynced).toBe(0);
  expect(fs.readFileSync(child, "utf8")).toBe(notInferred);

  writeChild({ derivedFrom: "other" });
  const otherParent = fs.readFileSync(child, "utf8");
  expect((await run()).scopeSynced).toBe(0);
  expect(fs.readFileSync(child, "utf8")).toBe(otherParent);

  // No parent file at all: an orphaned child keeps its scope.
  fs.rmSync(memoryFile("tunnel"));
  writeChild({ scope_user: "bob" });
  const orphan = fs.readFileSync(child, "utf8");
  expect((await run()).scopeSynced).toBe(0);
  expect(fs.readFileSync(child, "utf8")).toBe(orphan);
});

test("a read-only bundle is skipped without error", async () => {
  writeParent({ scope_user: "alice" });
  const child = writeChild({});
  const bytes = fs.readFileSync(child, "utf8");
  const readOnly = await run(
    [{ bundleId: slugForPath(storage.stashDir), path: storage.stashDir, isDefault: true, writable: false }],
    config(false),
  );
  expect(readOnly).toMatchObject({ scopeSynced: 0, writtenPaths: [] });
  expect(fs.readFileSync(child, "utf8")).toBe(bytes);

  // A non-default bundle is never a write target, writable or not.
  const other = path.join(storage.stashDir, "..", "other-bundle");
  writeParent({ scope_user: "alice" }, other);
  const otherChild = writeChild({}, other);
  const otherBytes = fs.readFileSync(otherChild, "utf8");
  const result = await run([
    { bundleId: slugForPath(storage.stashDir), path: storage.stashDir, isDefault: true, writable: true },
    { bundleId: slugForPath(other), path: other, writable: false },
  ]);
  expect(result.scopeSynced).toBe(1);
  expect(fs.readFileSync(otherChild, "utf8")).toBe(otherBytes);
});

test("legacy nested scope on the parent or child normalizes to the flat keys", async () => {
  writeParent({ scope: { user: " alice ", run: 3 } });
  const child = writeChild({ scope: { user: "old", agent: "stale" } });
  expect((await run()).scopeSynced).toBe(1);
  const data = parseFrontmatter(fs.readFileSync(child, "utf8")).data;
  expect(data.scope).toBeUndefined();
  expect(data).toMatchObject({ scope_user: "alice", scope_run: "3" });
  expect(data.scope_agent).toBeUndefined();

  // Legacy nested on the child that already normalizes to the parent's tuple: no write.
  writeChild({ scope: { user: "alice", run: "3" } });
  const bytes = fs.readFileSync(child, "utf8");
  const mtime = pinMtime(child);
  expect((await run()).scopeSynced).toBe(0);
  expect(fs.readFileSync(child, "utf8")).toBe(bytes);
  expect(fs.statSync(child).mtimeMs).toBe(mtime);
});

test("the scope sync writes what it wrote before: only the scope lines change, a home path stays, the mode is kept (P17)", async () => {
  writeParent({ scope_user: "alice" });
  const child = memoryFile("tunnel.derived");
  const head = [
    "---",
    "inferred: true",
    "derivedFrom: tunnel",
    "source: memories/tunnel",
    "description: Tunnel restart",
  ];
  const body = "\nRestarted from /home/alice/vpn/restart.sh.\n";
  fs.writeFileSync(child, [...head, "---", body].join("\n"));
  fs.chmodSync(child, 0o640);
  const warnings: string[] = [];
  const result = await withSeam(
    _setWarnSinkForTests,
    (_level, args) => warnings.push(args.join(" ")),
    () => run(),
  );
  expect(result.scopeSynced).toBe(1);
  expectSameExceptUpdated(fs.readFileSync(child, "utf8"), [...head, "scope_user: alice", "---", body].join("\n"));
  expect(fs.statSync(child).mode & 0o777).toBe(0o640);
  expect(warnings).toEqual([]);
});
