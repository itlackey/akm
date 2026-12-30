// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A command that looks at every asset of a git bundle asks git which files a walk reaches once for all of them, not
 * once per asset, and one that changes a single asset looks it up once, not at every step. One `git check-ignore` per
 * file made commands on a bundle of a few thousand files take from many seconds to minutes. What is counted is the
 * processes started, never the time taken. One walk of the bundle is three `git ls-files`, and lint's checks walk once
 * more than its listing does, so the bounds also say how often a command may walk it.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { saveConfig } from "../../src/core/config/config";
import { git, makeGitRepo } from "../_helpers/git";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";

let storage: IsolatedAkmStorage;

const repoRoot = path.resolve(import.meta.dir, "..", "..");
const cli = path.join(repoRoot, "src", "cli.ts");
const workspace = path.join(repoRoot, "src", "workspace.ts");
const PROGRAMS = ["git", "cp"];

const ASSETS = 40;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  saveConfig({
    configVersion: "0.9.0",
    semanticSearchMode: "off",
    bundles: { stash: { path: storage.stashDir, writable: true } },
    defaultBundle: "stash",
    connections: { test: { endpoint: "https://example.test/v1/chat/completions", models: { fast: "test" } } },
  });
  for (let i = 0; i < ASSETS; i++) {
    write(`knowledge/doc-${i}.md`, `---\ndescription: doc ${i}\n---\n# Doc ${i}\n\nSee stash//memories/note-${i}.\n`);
    write(`memories/note-${i}.md`, `---\ndescription: note ${i}\n---\nThe note says ${i}.\n`);
  }
  makeGitRepo({ dir: storage.stashDir });
  git(storage.stashDir, ["add", "-A"]);
  git(storage.stashDir, ["commit", "-qm", "assets"]);
});
afterEach(() => storage?.cleanup());

function write(relative: string, content: string): void {
  const file = path.join(storage.stashDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

/**
 * Run `bun <args>` with a `git` and a `cp` first on its PATH that log their arguments and run the real one. It is its own
 * process because a PATH set during a run does not reach every spawn in it (Bun 1.3's do not see it at all).
 */
function run(...args: string[]): { stdout: string; calls: string[] } {
  const shimDir = fs.mkdtempSync(path.join(storage.root, "shim-"));
  const log = path.join(shimDir, "calls.log");
  fs.writeFileSync(log, "");
  for (const program of PROGRAMS) {
    fs.writeFileSync(
      path.join(shimDir, program),
      `#!/bin/sh\necho "${program} $*" >> "${log}"\nexec "${Bun.which(program)}" "$@"\n`,
      { mode: 0o755 },
    );
  }
  const child = spawnSync(process.execPath, args, {
    cwd: storage.root,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH}` },
  });
  if (child.error) throw child.error;
  const calls = fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
  return { stdout: child.stdout || child.stderr, calls };
}

/** The git processes that say which files a walk or a lookup reaches: a listing starts some, and so does each lookup outside one. */
const reachChecks = (calls: string[]): number =>
  calls.filter((call) => call.split(" ").some((arg) => arg === "check-ignore" || arg === "ls-files")).length;

/** The calls of `body`, a script given the workspace as `akm`, without those of the `prepare` it runs first. */
function runWorkspace(prepare: string, body: string): { stdout: string; calls: string[] } {
  const script = `
    const akm = await import(${JSON.stringify(workspace)});
    const { createProposal } = await import(${JSON.stringify(path.join(repoRoot, "src/commands/proposal/repository.ts"))});
    const mark = () => Bun.spawnSync(["git", "--version"]);
    ${prepare}
    mark();
    const result = await (async () => { ${body} })();
    console.log(JSON.stringify(result));
  `;
  const { stdout, calls } = run("-e", script);
  return { stdout, calls: calls.slice(calls.lastIndexOf("git --version") + 1) };
}

describe.skipIf(process.platform === "win32")("the processes a command starts on a git bundle", () => {
  test("akm lint checks every asset without a git check-ignore per asset", () => {
    const { stdout, calls } = run(cli, "lint", "--dir", storage.stashDir);
    const result = JSON.parse(stdout) as { flagged: Array<{ issue: string }> };
    expect(result.flagged.filter((issue) => issue.issue === "missing-updated")).toHaveLength(2 * ASSETS);
    expect(reachChecks(calls)).toBeLessThanOrEqual(7);
  });

  test("akm improve --dry-run plans every asset with neither a check-ignore per asset nor a copy of a database", () => {
    run(cli, "index");
    const { stdout, calls } = run(cli, "improve", "--dry-run");
    const plan = (JSON.parse(stdout) as { plan: { snapshot: { status: string }; consolidation: unknown } }).plan;
    expect(plan.snapshot.status).toBe("ready");
    expect(JSON.stringify(plan.consolidation)).toContain(String(ASSETS));
    expect(reachChecks(calls)).toBeLessThanOrEqual(9);
    expect(calls.filter((call) => call.startsWith("cp "))).toEqual([]);
  });

  test("akm improve --dry-run of one ref lists the bundle once", () => {
    run(cli, "index");
    const { stdout, calls } = run(cli, "improve", "knowledge/doc-7", "--dry-run");
    const plan = (JSON.parse(stdout) as { plan: { effectiveRefs: Array<{ ref: string }> } }).plan;
    expect(plan.effectiveRefs.map(({ ref }) => ref)).toEqual(["knowledge/doc-7"]);
    expect(reachChecks(calls)).toBeLessThanOrEqual(8);
  });

  test("akm bundle rename --dry-run reports the assets that name the bundle without a check-ignore per asset", () => {
    run(cli, "index");
    const { stdout, calls } = run(cli, "bundle", "rename", "stash", "renamed", "--dry-run");
    expect(stdout).toContain("doc-7");
    expect(reachChecks(calls)).toBeLessThanOrEqual(3);
  });

  test("a filter by ref over stored proposals asks git about the one ref asked for", () => {
    const { stdout, calls } = runWorkspace(
      `for (let i = 0; i < ${ASSETS}; i++) createProposal(${JSON.stringify(storage.stashDir)}, { ref: "stash//memories/note-" + i, source: "propose", force: true, payload: { content: "---\\ndescription: rewritten " + i + "\\n---\\nThe note now says something else, " + i + ".\\n" } });`,
      `const { listProposals } = await import(${JSON.stringify(path.join(repoRoot, "src/commands/proposal/repository.ts"))});
       return Array.from({ length: 10 }, (_, i) => listProposals(${JSON.stringify(storage.stashDir)}, { ref: "memories/note-" + i }).map((proposal) => proposal.ref)).flat();`,
    );
    expect(JSON.parse(stdout)).toEqual(Array.from({ length: 10 }, (_, i) => `stash//memories/note-${i}`));
    expect(reachChecks(calls)).toBeLessThanOrEqual(10);
  });

  test("saving a document looks it up once before and once after the write", () => {
    run(cli, "index");
    const { stdout, calls } = runWorkspace(
      'const source = await akm.documents.readSource({ ref: "stash//knowledge/doc-7" });',
      'return akm.documents.save({ ref: source.ref, revision: source.revision, content: source.content + "\\nMore.\\n" });',
    );
    expect(JSON.parse(stdout)).toMatchObject({ ref: "knowledge/doc-7" });
    expect(fs.readFileSync(path.join(storage.stashDir, "knowledge/doc-7.md"), "utf8")).toContain("More.");
    expect(reachChecks(calls)).toBeLessThanOrEqual(2);
  });

  test("accepting a proposal looks its asset up a few times, not at every step", () => {
    run(cli, "index");
    const { stdout, calls } = runWorkspace(
      `const minted = createProposal(${JSON.stringify(storage.stashDir)}, { ref: "stash//memories/note-7", source: "propose", force: true, payload: { content: "---\\ndescription: rewritten\\n---\\nThe note now says something else.\\n" } });`,
      "return akm.proposals.accept({ id: minted.id });",
    );
    expect(stdout).toContain("memories/note-7");
    expect(fs.readFileSync(path.join(storage.stashDir, "memories/note-7.md"), "utf8")).toContain("something else");
    expect(reachChecks(calls)).toBeLessThanOrEqual(8);
  });
});
