// INTEGRATION TEST — real git repositories and a local bare origin, driven through the real commands.
//
// What a person sees from `akm sync`, `akm bundle push`, `akm bundle update` and the write boundary for each kind of bundle:
// commits made, remote heads, refusals and exit codes. These pin the decisions (writable, branch, publish) that
// the bundle's kind and config make, whichever code makes them.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { akmImprove } from "../../../src/commands/improve/improve";
import { akmUpdate } from "../../../src/commands/sources/installed-stashes";
import { type AkmConfig, saveConfig } from "../../../src/core/config/config";
import { bundleCheckoutDir } from "../../../src/core/paths";
import { commitWriteTargetBoundary, writeTargetAt } from "../../../src/core/write-source";
import { push } from "../../../src/workspace/bundle-git";
import { runCliCapture } from "../../_helpers/cli";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage, withTTY } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let bare: string;

function git(args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=AKM Test", "-c", "user.email=akm@example.test", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

function write(dir: string, file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}

/** A clone of the bare origin, with its seed commit pushed. */
function clone(name: string): string {
  const dir = path.join(storage.root, name);
  git(["clone", "-q", bare, dir]);
  git(["-C", dir, "config", "commit.gpgsign", "false"]);
  return dir;
}

const remoteHead = () => git(["--git-dir", bare, "rev-parse", "main"]);
const head = (dir: string) => git(["-C", dir, "rev-parse", "HEAD"]);
const headFiles = (dir: string) =>
  git(["-C", dir, "show", "--name-only", "--format=", "HEAD"]).split("\n").filter(Boolean).sort();

async function akm(...args: string[]) {
  return withTTY(false, () => runCliCapture([...args, "--format=json"]));
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  bare = path.join(storage.root, "remote.git");
  git(["init", "-q", "--bare", "--initial-branch=main", bare]);
  const seed = path.join(storage.root, "seed");
  git(["init", "-q", "--initial-branch=main", seed]);
  git(["-C", seed, "remote", "add", "origin", bare]);
  write(seed, "knowledge/seed.md", "seed\n");
  git(["-C", seed, "add", "-A"]);
  git(["-C", seed, "commit", "-q", "-m", "seed"]);
  git(["-C", seed, "push", "-q", "origin", "HEAD:main"]);
});

afterEach(() => storage.cleanup());

describe("akm sync: who may push", () => {
  test("the primary path bundle is writable by default, so an unnamed sync pushes it", async () => {
    // An unnamed sync works on the working directory, `AKM_BUNDLE_DIR`.
    const dir = storage.stashDir;
    git(["init", "-q", "--initial-branch=main", dir]);
    git(["-C", dir, "remote", "add", "origin", bare]);
    git(["-C", dir, "pull", "-q", "origin", "main"]);
    git(["-C", dir, "branch", "--set-upstream-to=origin/main", "main"]);
    saveConfig({ semanticSearchMode: "off", bundles: { main: { path: dir } }, defaultBundle: "main" });
    write(dir, "knowledge/new.md", "new\n");

    const result = await akm("sync");

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ committed: true, pushed: true });
    expect(remoteHead()).toBe(head(dir));
  });

  test("a path bundle marked writable:false is committed by a named sync and never pushed", async () => {
    const dir = clone("mine");
    saveConfig({
      semanticSearchMode: "off",
      bundles: { main: { path: path.join(storage.root, "primary") }, mine: { path: dir, writable: false } },
      defaultBundle: "main",
    });
    fs.mkdirSync(path.join(storage.root, "primary"), { recursive: true });
    const before = remoteHead();
    write(dir, "knowledge/new.md", "new\n");

    const result = await akm("sync", "mine");

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ committed: true, pushed: false });
    expect(headFiles(dir)).toEqual(["knowledge/new.md"]);
    expect(remoteHead()).toBe(before);
  });

  describe("a git bundle as the default", () => {
    function managedPrimary(): string {
      const dir = bundleCheckoutDir("team");
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      git(["clone", "-q", bare, dir]);
      saveConfig({
        semanticSearchMode: "off",
        bundles: { team: { git: "https://example.invalid/acme/team.git", writable: true } },
        defaultBundle: "team",
      });
      write(dir, "knowledge/new.md", "new\n");
      return dir;
    }

    test("with no AKM_BUNDLE_DIR, an unnamed sync commits and pushes its checkout", async () => {
      const dir = managedPrimary();
      const result = await withEnv({ AKM_BUNDLE_DIR: undefined }, () => akm("sync"));
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ committed: true, pushed: true });
      expect(remoteHead()).toBe(head(dir));
    });

    test("with AKM_BUNDLE_DIR set, an unnamed sync works on that directory instead, and leaves the checkout alone", async () => {
      const dir = managedPrimary();
      const before = remoteHead();
      const result = await akm("sync");
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ committed: false, skipped: true });
      expect(git(["-C", dir, "status", "--porcelain"])).toBe("?? knowledge/new.md");
      expect(remoteHead()).toBe(before);
    });
  });

  test.each([
    ["npm", { npm: "@acme/pack" }],
    ["website", { website: { url: "https://docs.example.test" } }],
  ])("a named sync of a %s bundle is not found, exit 1", async (_kind, entry) => {
    saveConfig({ semanticSearchMode: "off", bundles: { other: entry as never } });
    const result = await akm("sync", "other");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).error).toBe('No git-backed bundle found with name "other"');
  });

  test("--no-push commits and exits 0 even when the credential cannot be resolved, and never fetches", async () => {
    const dir = bundleCheckoutDir("team");
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git(["clone", "-q", bare, dir]);
    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        team: {
          git: "https://example.invalid/acme/team.git",
          writable: true,
          credential: ["$", "{team//secrets/missing}"].join(""),
        },
      },
      defaultBundle: "team",
    });
    const before = remoteHead();
    write(dir, "knowledge/new.md", "new\n");

    const result = await akm("sync", "team", "--no-push");

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ committed: true, pushed: false });
    expect(JSON.parse(result.stdout).reason).toBeUndefined();
    expect(remoteHead()).toBe(before);
  });
});

describe("a path bundle below the top of a repository", () => {
  /** `outer` is the repository; the bundle is `outer/sub/notes`, with an unrelated dirty file above it. */
  function nested() {
    const outer = clone("outer");
    const notes = path.join(outer, "sub", "notes");
    write(notes, "knowledge/a.md", "a\n");
    write(outer, "unrelated.md", "not the bundle's\n");
    saveConfig({
      semanticSearchMode: "off",
      bundles: { main: { path: path.join(storage.root, "primary") }, notes: { path: notes, writable: true } },
      defaultBundle: "main",
    });
    fs.mkdirSync(path.join(storage.root, "primary"), { recursive: true });
    return { outer, notes };
  }

  test("a named sync commits only the bundle's subtree and leaves the file above it dirty", async () => {
    const { outer } = nested();
    const result = await akm("sync", "notes");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ committed: true });
    expect(headFiles(outer)).toEqual(["sub/notes/knowledge/a.md"]);
    expect(git(["-C", outer, "status", "--porcelain"])).toBe("?? unrelated.md");
  });

  test("bundle push has no checkout to push: the repository's top is not the bundle's directory", async () => {
    const { notes } = nested();
    await expect(push({ bundle: "notes" })).rejects.toThrow('Bundle "notes" has no Git checkout.');
    expect(notes).toContain("sub/notes");
  });

  test("bundle update --pull is refused: it needs the bundle's directory to be the repository", async () => {
    nested();
    await expect(akmUpdate({ target: "notes", pull: "ff-only" })).rejects.toThrow("Pull requires a git-backed bundle.");
  });
});

describe("bundle push", () => {
  test("a read-only path bundle that is a repository is refused before any network use", async () => {
    const dir = clone("ro");
    saveConfig({ semanticSearchMode: "off", bundles: { ro: { path: dir, writable: false } }, defaultBundle: "ro" });
    write(dir, "knowledge/new.md", "new\n");
    git(["-C", dir, "add", "-A"]);
    git(["-C", dir, "commit", "-q", "-m", "local"]);
    const before = remoteHead();

    await expect(push({ bundle: "ro" })).rejects.toThrow('Bundle "ro" is read-only.');
    expect(remoteHead()).toBe(before);
  });
});

describe("the write boundary commit", () => {
  test("is local: it commits the named paths with the given body lines, one commit, and never pushes", () => {
    const dir = clone("primary");
    saveConfig({ semanticSearchMode: "off", bundles: { main: { path: dir } }, defaultBundle: "main" });
    write(dir, "knowledge/a.md", "a\n");
    write(dir, "knowledge/b.md", "b\n");
    const before = remoteHead();

    const outcome = commitWriteTargetBoundary(writeTargetAt(dir), "Accept a", {
      paths: ["knowledge/a.md"],
      filesystem: true,
      body: ["Proposal: p1", "By: me"],
    });

    expect(outcome).toMatchObject({ committed: true });
    expect(git(["-C", dir, "log", "-1", "--format=%B"])).toBe("Accept a\n\nProposal: p1\nBy: me");
    expect(headFiles(dir)).toEqual(["knowledge/a.md"]);
    expect(git(["-C", dir, "status", "--porcelain"])).toBe("?? knowledge/b.md");
    expect(remoteHead()).toBe(before);
  });
});

describe("akm improve: the end-of-run sync", () => {
  const improveConfig = (writableBundle?: boolean): AkmConfig =>
    ({
      semanticSearchMode: "off",
      ...(writableBundle === undefined
        ? {}
        : {
            bundles: { main: { path: storage.stashDir, writable: writableBundle } },
            defaultBundle: "main",
          }),
      improve: {
        strategy: "s",
        strategies: {
          s: {
            processes: Object.fromEntries(
              [
                "reflect",
                "distill",
                "consolidate",
                "memoryInference",
                "extract",
                "validation",
                "triage",
                "proactiveMaintenance",
                "recombine",
                "procedural",
              ].map((name) => [name, { enabled: false }]),
            ),
          },
        },
      },
    }) as unknown as AkmConfig;

  function stashWithOrigin(): void {
    const dir = storage.stashDir;
    git(["init", "-q", "--initial-branch=main", dir]);
    git(["-C", dir, "remote", "add", "origin", bare]);
    git(["-C", dir, "pull", "-q", "origin", "main"]);
    git(["-C", dir, "branch", "--set-upstream-to=origin/main", "main"]);
    write(dir, "memories/m.md", "---\ndescription: m\n---\n\nbody\n");
  }

  // Improve writes where `--target` names, else into the stash directory it was given, as a writable directory. A
  // read-only target is refused before the run, so a run that syncs always has a writable one.
  test.each([
    ["the stash directory it was given", undefined, undefined],
    ["the writable bundle --target names", true, "main"],
  ])("syncs %s: commits, pushes, and the remote has the commit", async (_name, writable, target) => {
    stashWithOrigin();
    saveConfig(improveConfig(writable));

    const result = await akmImprove({
      scope: "memory",
      stashDir: storage.stashDir,
      config: improveConfig(writable),
      ...(target ? { target } : {}),
    });

    expect(result.preRunSync).toMatchObject({ committed: true, pushed: true });
    expect(remoteHead()).toBe(head(storage.stashDir));
  });

  test("--no-push commits and leaves the remote alone", async () => {
    stashWithOrigin();
    saveConfig(improveConfig());
    const before = remoteHead();

    const result = await akmImprove({
      scope: "memory",
      stashDir: storage.stashDir,
      config: improveConfig(),
      sync: { push: false },
    });

    expect(result.preRunSync).toMatchObject({ committed: true, pushed: false });
    expect(remoteHead()).toBe(before);
  });
});
