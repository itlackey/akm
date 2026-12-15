// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Integration: real Git checkouts in the host's managed directory.
import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resetConfigCache } from "../../../src/core/config/config";
import { bundleCheckoutDir, getBundlesDir } from "../../../src/core/paths";
import { bundles } from "../../../src/workspace";
import { git, makeGitRepo } from "../../_helpers/git";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let repo: string;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  makeGitRepo({ dir: storage.stashDir });
  repo = bundleCheckoutDir("kept");
  fs.mkdirSync(getBundlesDir(), { recursive: true });
  git(storage.root, ["clone", "-q", storage.stashDir, repo]);
});
afterEach(() => {
  resetConfigCache();
  storage.cleanup();
});

const remove = () => bundles.removeCheckout({ bundle: "kept", confirm: true });

test("only a confirmed, unregistered managed checkout can be removed", async () => {
  fs.symlinkSync(storage.stashDir, bundleCheckoutDir("link"), "junction");
  expect(await bundles.checkouts()).toMatchObject([
    { name: "kept", path: repo, registered: false, blocker: null, git: { ahead: 0, uncommitted: 0 } },
  ]);
  await expect(bundles.removeCheckout({ bundle: "link", confirm: true })).rejects.toThrow();
  await expect(bundles.removeCheckout({ bundle: "../kept", confirm: true })).rejects.toThrow();
  await expect(bundles.removeCheckout({ bundle: "kept", confirm: false })).rejects.toThrow(/confirm/i);
  expect(await remove()).toEqual({ removed: repo });
  expect(fs.existsSync(repo)).toBe(false);
  expect(fs.existsSync(storage.stashDir)).toBe(true);
});

test("a path bundle using a checkout under a different name also protects it", async () => {
  writeSandboxConfig({ bundles: { other: { path: repo } } });
  resetConfigCache();
  expect(await bundles.checkouts()).toMatchObject([{ name: "kept", registered: true }]);
  await expect(remove()).rejects.toThrow(/registered/);
});

test("untracked files, ignored files and unpublished side branches block deletion", async () => {
  const draft = path.join(repo, "draft");
  fs.writeFileSync(draft, "work");
  await expect(remove()).rejects.toThrow(/draft/);
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "draft\n");
  await expect(remove()).rejects.toThrow(/draft/);
  const branch = git(repo, ["branch", "--show-current"]).trim();
  git(repo, ["checkout", "-b", "side"]);
  git(repo, ["add", "-f", "draft"]);
  git(repo, ["-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-m", "draft"]);
  git(repo, ["checkout", branch]);
  await expect(remove()).rejects.toThrow(/origin/);
  expect(git(repo, ["show", "side:draft"])).toBe("work");
});

test("edits hidden from status by assume-unchanged cannot be deleted", async () => {
  git(repo, ["update-index", "--assume-unchanged", "README.md"]);
  fs.writeFileSync(path.join(repo, "README.md"), "hidden draft");
  await expect(remove()).rejects.toThrow(/hidden/);
  expect(fs.readFileSync(path.join(repo, "README.md"), "utf8")).toBe("hidden draft");
});

test("a redirected core.worktree cannot hide drafts in the selected checkout", async () => {
  const other = path.join(storage.root, "other");
  fs.mkdirSync(other);
  fs.copyFileSync(path.join(repo, "README.md"), path.join(other, "README.md"));
  fs.writeFileSync(path.join(repo, "draft"), "local draft");
  git(repo, ["config", "core.worktree", other]);
  expect(git(repo, ["status", "--porcelain"])).toBe("");
  await expect(remove()).rejects.toThrow(/checkout root/);
  expect(fs.readFileSync(path.join(repo, "draft"), "utf8")).toBe("local draft");
});

test("a detached draft reachable only via the reflog blocks deletion", async () => {
  const branch = git(repo, ["branch", "--show-current"]).trim();
  git(repo, ["checkout", "--detach"]);
  fs.writeFileSync(path.join(repo, "README.md"), "detached draft");
  git(repo, ["-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-am", "draft"]);
  git(repo, ["checkout", branch]);
  await expect(remove()).rejects.toThrow(/origin/);
  expect(git(repo, ["show", "HEAD@{1}:README.md"])).toBe("detached draft");
});

test("an embedded submodule with no .git/modules directory blocks deletion", async () => {
  const nested = path.join(repo, "nested");
  makeGitRepo({ dir: nested });
  git(repo, ["add", "nested"]);
  git(repo, ["-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-m", "gitlink"]);
  git(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  await expect(remove()).rejects.toThrow(/submodule/);
  expect(fs.existsSync(path.join(nested, ".git"))).toBe(true);
});
