// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Integration: real git repositories in isolated storage.
/**
 * A bundle commit: `bundles.list` reports how many files `akm sync` would commit, `bundles.status` also lists them, and
 * `bundles.commit` runs `akm sync` for one bundle and says what it did (the commit, pushed or not, or why nothing was committed).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resetConfigCache } from "../../../src/core/config/config";
import { readEvents } from "../../../src/storage/events";
import { bundles } from "../../../src/workspace";
import { makeConfig } from "../../_helpers/factories";
import { git, makeGitRepo } from "../../_helpers/git";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let plain: string;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  makeGitRepo({ dir: storage.stashDir });
  plain = path.join(storage.root, "plain");
  fs.mkdirSync(path.join(plain, "knowledge"), { recursive: true });
  writeSandboxConfig({
    ...makeConfig(storage.stashDir),
    semanticSearchMode: "off",
    bundles: {
      stash: { path: storage.stashDir, writable: true, adapter: "akm" },
      plain: { path: plain, writable: true, adapter: "akm" },
    },
  });
  resetConfigCache();
});
afterEach(() => {
  resetConfigCache();
  storage.cleanup();
});

const put = (rel: string, content = "text\n") => {
  const file = path.join(storage.stashDir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const card = async (name: string) =>
  (
    (await bundles.list()) as { bundles: Array<{ name: string; git: { uncommitted: number | null } | null }> }
  ).bundles.find((entry) => entry.name === name);

describe("the uncommitted count", () => {
  test("is the number of files a sync would commit, not the lines of git status", async () => {
    expect((await card("stash"))?.git?.uncommitted).toBe(0);
    put("knowledge/a.md");
    put("knowledge/b.md");
    put("notes/deep/c.md");
    fs.writeFileSync(path.join(storage.stashDir, "README.md"), "# changed\n");
    put("ignored.log");
    fs.writeFileSync(path.join(storage.stashDir, ".gitignore"), "*.log\n");

    // `git status --porcelain` shows `notes/` as one line; a sync commits its file. Ignored files are left out.
    expect((await card("stash"))?.git?.uncommitted).toBe(5);
  });

  test("a bundle that is not a git repository has no count", async () => {
    expect((await card("plain"))?.git).toBeNull();
  });
});

describe("the list of uncommitted files", () => {
  test("names every file a commit would record, and what it would record", async () => {
    put("knowledge/changed.md");
    put("knowledge/gone.md");
    put("knowledge/old-name.md");
    await bundles.commit({ bundle: "stash", message: "Start" });
    put("knowledge/changed.md", "other text\n");
    fs.rmSync(path.join(storage.stashDir, "knowledge/gone.md"));
    git(storage.stashDir, ["mv", "knowledge/old-name.md", "knowledge/new-name.md"]);
    put("notes/deep/new.md");
    put("ignored.log");
    fs.writeFileSync(path.join(storage.stashDir, ".gitignore"), "*.log\n");

    const status = await bundles.status({ bundle: "stash" });

    expect(status.uncommitted).toBe(6);
    expect(status.uncommittedFiles).toEqual([
      { path: ".gitignore", change: "added" },
      { path: "knowledge/changed.md", change: "modified" },
      { path: "knowledge/gone.md", change: "deleted" },
      // A moved file is the removal of one name and a new file under the other, however it was moved.
      { path: "knowledge/new-name.md", change: "added" },
      { path: "knowledge/old-name.md", change: "deleted" },
      { path: "notes/deep/new.md", change: "added" },
    ]);

    await bundles.commit({ bundle: "stash" });
    expect(await bundles.status({ bundle: "stash" })).toMatchObject({ uncommitted: 0, uncommittedFiles: [] });
  });

  test("puts env and secret files first, and marks them", async () => {
    put("knowledge/a.md");
    put("secrets/token", "synthetic\n");
    put("env/production.env", "A=1\n");

    expect((await bundles.status({ bundle: "stash" })).uncommittedFiles).toEqual([
      { path: "env/production.env", change: "added", protected: true },
      { path: "secrets/token", change: "added", protected: true },
      { path: "knowledge/a.md", change: "added" },
    ]);
  });

  test("stops at 500 files and still counts them all", async () => {
    for (let index = 0; index < 501; index++) put(`knowledge/${String(index).padStart(3, "0")}.md`);

    const status = await bundles.status({ bundle: "stash" });

    expect(status.uncommitted).toBe(501);
    expect(status.uncommittedFiles).toHaveLength(500);
    expect(status.uncommittedFiles.at(-1)?.path).toBe("knowledge/499.md");
  });

  test("says whether a commit is also pushed: only a writable bundle with an origin", async () => {
    expect((await bundles.status({ bundle: "stash" })).publishes).toBe(false);
    git(storage.stashDir, ["remote", "add", "origin", path.join(storage.root, "origin.git")]);
    expect((await bundles.status({ bundle: "stash" })).publishes).toBe(true);
    writeSandboxConfig({
      ...makeConfig(storage.stashDir),
      bundles: { stash: { path: storage.stashDir, writable: false, adapter: "akm" } },
    });
    resetConfigCache();
    expect((await bundles.status({ bundle: "stash" })).publishes).toBe(false);
  });
});

describe("committing a bundle", () => {
  test("commits what the count said and reports the commit", async () => {
    put("knowledge/a.md");
    put("notes/deep/c.md");

    const result = await bundles.commit({ bundle: "stash", message: "Add notes" });

    expect(result).toMatchObject({ bundle: "stash", committed: true, pushed: false, skipped: false });
    expect(result.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(git(storage.stashDir, ["log", "-1", "--format=%s"]).trim()).toBe("Add notes");
    expect(git(storage.stashDir, ["status", "--porcelain"])).toBe("");
    expect((await card("stash"))?.git?.uncommitted).toBe(0);
    expect(readEvents({ type: "sync" }).events.map((event) => event.metadata?.name)).toContain("stash");
  });

  test("with nothing to commit it says why, and creates no commit", async () => {
    const head = git(storage.stashDir, ["rev-parse", "HEAD"]);

    const result = await bundles.commit({ bundle: "stash" });

    expect(result).toMatchObject({ bundle: "stash", committed: false, pushed: false, skipped: false });
    expect(result.output).toContain("nothing to commit");
    expect(git(storage.stashDir, ["rev-parse", "HEAD"])).toBe(head);
  });

  test("a bundle that is not a git repository is refused with the reason", async () => {
    await expect(bundles.commit({ bundle: "plain" })).rejects.toThrow(`Bundle "plain" is not a checkout at ${plain}`);
  });

  test("a bundle that is not configured is refused", async () => {
    await expect(bundles.commit({ bundle: "missing" })).rejects.toThrow('No configured bundle named "missing"');
  });
});
