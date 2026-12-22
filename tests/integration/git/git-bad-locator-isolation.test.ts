// INTEGRATION TEST — real git repositories, driven through the real commands.
//
// A bundle whose git locator cannot be read (`owner/repo`, an `ftp://` URL) belongs to no repository, and an
// operation on a different bundle never reads it. Also: a checkout on the wrong branch is refused before its
// credential is read.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { saveConfig } from "../../../src/core/config/config";
import { bundleCheckoutDir } from "../../../src/core/paths";
import { runCliCapture } from "../../_helpers/cli";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, withTTY } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

function git(args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=AKM Test", "-c", "user.email=akm@example.test", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

async function akm(...args: string[]) {
  return withTTY(false, () => runCliCapture([...args, "--format=json"]));
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => storage.cleanup());

describe.each([["owner/repo"], ["ftp://example.invalid/acme/repo.git"]])("a bundle with the locator %s", (locator) => {
  function configure(): void {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { main: { path: storage.stashDir }, broken: { git: locator } as never },
      defaultBundle: "main",
    });
  }

  test("akm sync --no-push of a directory that is not a repository is skipped, exit 0", async () => {
    configure();
    const result = await akm("sync", "--no-push");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ skipped: true, reason: "not a git repository" });
  });

  test("akm sync --no-push of a repository commits it", async () => {
    git(["init", "-q", "--initial-branch=main", storage.stashDir]);
    configure();
    fs.mkdirSync(path.join(storage.stashDir, "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(storage.stashDir, "knowledge", "new.md"), "new\n");
    const result = await akm("sync", "--no-push");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ committed: true, pushed: false });
  });

  test("akm remember and akm index work", async () => {
    configure();
    const remembered = await akm("remember", "a thought");
    expect(remembered.code, remembered.stderr).toBe(0);
    const indexed = await akm("index");
    expect(indexed.code, indexed.stderr).toBe(0);
  });
});

describe("a checkout on the wrong branch with a credential that cannot be read", () => {
  test("the refusal is the only complaint", async () => {
    const bare = path.join(storage.root, "remote.git");
    git(["init", "-q", "--bare", "--initial-branch=main", bare]);
    const seed = path.join(storage.root, "seed");
    git(["init", "-q", "--initial-branch=main", seed]);
    git(["-C", seed, "remote", "add", "origin", bare]);
    fs.writeFileSync(path.join(seed, "seed.md"), "seed\n");
    git(["-C", seed, "add", "-A"]);
    git(["-C", seed, "commit", "-q", "-m", "seed"]);
    git(["-C", seed, "push", "-q", "origin", "HEAD:main"]);
    const dir = bundleCheckoutDir("team");
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git(["clone", "-q", bare, dir]);
    git(["-C", dir, "checkout", "-q", "-b", "feature"]);
    fs.writeFileSync(path.join(dir, "draft.md"), "draft\n");
    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        team: {
          git: "https://example.invalid/acme/team.git#main",
          writable: true,
          credential: "$AKM_TEST_UNSET_TOKEN_1951",
        },
      },
      defaultBundle: "team",
    });
    delete process.env.AKM_TEST_UNSET_TOKEN_1951;

    const result = await akm("sync", "team");

    expect(result.code).toBe(78);
    expect(result.stderr).toContain("is on branch feature; the bundle follows main");
    expect(result.stderr).not.toContain("unset");
  });
});
