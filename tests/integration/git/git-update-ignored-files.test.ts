// INTEGRATION TEST — real git, a bare repository served by a real git daemon, and the real CLI.
//
// `akm bundle update` of a writable git bundle whose upstream starts tracking a path the checkout holds as an ignored
// local file: the file is moved to `$GIT_DIR/akm/displaced/<path>.<UTC time>` (never beside itself, where it would no
// longer be ignored), the update goes on, and the move is named in a warning and in the JSON. A move that fails
// refuses the update and leaves the file and the checkout as they were.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readLockfile } from "../../../src/integrations/lockfile";
import { runCliCapture } from "../../_helpers/cli";
import { type GitDaemon, startGitDaemon } from "../../_helpers/git-daemon";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, withTTY } from "../../_helpers/sandbox";

const BUNDLE = "gb";
const LOCAL = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a]);

let storage: IsolatedAkmStorage;
let daemon: GitDaemon;
let gitUrl = "";
let author = "";

function git(args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

function configure(dir: string): void {
  git(["-C", dir, "config", "user.name", "AKM Test"]);
  git(["-C", dir, "config", "user.email", "akm@example.test"]);
  git(["-C", dir, "config", "commit.gpgsign", "false"]);
}

async function bundleCli(...args: string[]) {
  return withTTY(false, () => runCliCapture(["bundle", ...args, "--format=json"]));
}

/** A writable checkout holding `media/r.png` as an ignored local file, and an upstream that now commits that path. */
async function checkoutWithIgnoredFileUpstreamTracks(): Promise<string> {
  expect((await bundleCli("add", `git+${gitUrl}`, "--name", BUNDLE, "--writable")).code).toBe(0);
  const root = readLockfile().find((entry) => entry.id === BUNDLE)?.localRoot ?? "";
  fs.appendFileSync(path.join(root, ".git", "info", "exclude"), "media/\n");
  fs.mkdirSync(path.join(root, "media"));
  fs.writeFileSync(path.join(root, "media", "r.png"), LOCAL);
  fs.mkdirSync(path.join(author, "media"));
  fs.writeFileSync(path.join(author, "media", "r.png"), "from upstream\n");
  git(["-C", author, "add", "media/r.png"]);
  git(["-C", author, "commit", "-m", "upstream adds media/r.png"]);
  git(["-C", author, "push", "origin", "main"]);
  return root;
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  const bare = path.join(storage.root, "remote.git");
  author = path.join(storage.root, "author");
  git(["init", "--bare", "--initial-branch=main", bare]);
  git(["init", "--initial-branch=main", author]);
  configure(author);
  fs.mkdirSync(path.join(author, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(author, "knowledge", "hello.md"), "---\ndescription: hello\n---\n\n# Hello\n");
  git(["-C", author, "add", "-A"]);
  git(["-C", author, "commit", "-m", "seed"]);
  git(["-C", author, "remote", "add", "origin", bare]);
  git(["-C", author, "push", "-u", "origin", "main"]);
  daemon = startGitDaemon(storage.root, "remote.git");
  gitUrl = `${daemon.baseUrl}/remote.git`;
});

afterEach(() => {
  daemon.stop();
  storage.cleanup();
});

describe("bundle update with an ignored local file in the way", () => {
  test("the file is moved under $GIT_DIR/akm/displaced byte for byte, and the update fast-forwards", async () => {
    const root = await checkoutWithIgnoredFileUpstreamTracks();

    const result = await bundleCli("update", BUNDLE);

    expect(result.code, result.stderr).toBe(0);
    const [displaced] = JSON.parse(result.stdout).processed[0].displaced;
    expect(displaced.path).toBe("media/r.png");
    expect(path.relative(path.join(root, ".git", "akm", "displaced"), displaced.movedTo)).toMatch(
      /^media\/r\.png\.\d{8}T\d{6}\.\d{3}Z$/,
    );
    expect(fs.readFileSync(displaced.movedTo).equals(LOCAL)).toBe(true);
    expect(result.stderr).toContain(
      `${root}: ignored local files were in the way: moved media/r.png to ${displaced.movedTo}`,
    );
    expect(result.stderr).not.toContain(".akm-update-stage-");
    expect(fs.readFileSync(path.join(root, "media", "r.png"), "utf8")).toBe("from upstream\n");
    expect(git(["-C", root, "rev-parse", "HEAD"])).toBe(git(["-C", author, "rev-parse", "HEAD"]));
    expect(git(["-C", root, "status", "--porcelain", "--untracked-files=all"])).toBe("");
  }, 90_000);

  test("a move that fails refuses the update with its reason and leaves the file and the checkout as they were", async () => {
    const root = await checkoutWithIgnoredFileUpstreamTracks();
    const before = git(["-C", root, "rev-parse", "HEAD"]);
    const displacedDir = path.join(root, ".git", "akm", "displaced");
    fs.mkdirSync(displacedDir, { recursive: true });
    fs.chmodSync(displacedDir, 0o500);

    try {
      const result = await bundleCli("update", BUNDLE);

      const text = `${result.stdout}${result.stderr}`;
      expect(result.code, text).toBe(78);
      expect(text).toContain("SOURCE_HAS_LOCAL_WORK");
      expect(text).toContain("could not move the ignored local file media/r.png out of the way");
      expect(text).toContain("(EACCES)");
      expect(text).not.toContain(".akm-update-stage-");
      expect(fs.readFileSync(path.join(root, "media", "r.png")).equals(LOCAL)).toBe(true);
      expect(git(["-C", root, "rev-parse", "HEAD"])).toBe(before);
    } finally {
      fs.chmodSync(displacedDir, 0o700);
    }
  }, 90_000);
});
