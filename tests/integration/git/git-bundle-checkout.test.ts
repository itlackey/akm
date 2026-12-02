/**
 * Where akm finds a bundle's checkout, for every layout a bundle can have on disk: read (the index walk), write (the
 * write target) and `akm sync <name>` (which repository a commit lands in, and which of its paths) must agree, and a
 * stored git value means the same repository however it is spelled.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { akmRemove } from "../../../src/commands/sources/installed-stashes";
import { akmSync } from "../../../src/commands/sources/sync";
import {
  type AkmConfig,
  type BundleConfigEntry,
  bundleEntryToSourceEntry,
  installedSourceDescriptor,
  loadConfig,
  saveConfig,
} from "../../../src/core/config/config";
import { getCacheDir, getDataDir, getRegistryCacheDir } from "../../../src/core/paths";
import { resolveWriteTarget } from "../../../src/core/write-source";
import { resolveSourceEntries } from "../../../src/indexer/search/search-source";
import type { LockfileEntry } from "../../../src/integrations/lockfile";
import { getCachePaths } from "../../../src/sources/providers/git-provider";
import { seedLockEntries } from "../../_helpers/lockfile";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => {
  storage.cleanup();
});

function git(dir: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

function write(file: string, content = "x\n"): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** A committed repository at `dir` holding `files`. */
function repo(dir: string, files: string[]): string {
  for (const file of files) write(path.join(dir, file));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "seed");
  return dir;
}

function lock(id: string, localRoot: string): LockfileEntry {
  return { id, source: "git", ref: `git+https://example.test/${id}.git`, localRoot };
}

interface Layout {
  name: string;
  bundle: BundleConfigEntry;
  /** Directory the index walks. */
  read: string;
  /** The write target's content root and repository path. */
  write: { path: string; repoPath?: string };
}

/** Every layout a bundle has today, on disk, with its config and lock rows. */
function layouts(): { layouts: Layout[]; locks: LockfileEntry[] } {
  const registry = getRegistryCacheDir();
  const pathBundle = path.join(storage.root, "path-bundle");
  write(path.join(pathBundle, "knowledge", "a.md"));
  const pathNested = path.join(storage.root, "path-nested");
  write(path.join(pathNested, "inner", "knowledge", "a.md"));

  // A registry writable install whose lock root is the content/ directory below the clone.
  const a1 = repo(path.join(registry, "git-a1", "writable", "extracted"), ["content/knowledge/a.md", "README.md"]);
  // A registry writable install whose lock root is the clone, read through a nested `root`.
  const a1Nested = repo(path.join(registry, "git-a1n", "writable", "extracted"), ["sub/knowledge/a.md", "README.md"]);
  // A read-only registry snapshot: no .git.
  const a2 = path.join(registry, "github-o-a2", "abc123", "extracted");
  write(path.join(a2, "knowledge", "a.md"));
  // Lockless mirrors: one writable with a content/ directory, one read-only (no .git) without.
  const mirror = repo(getCachePaths("https://example.test/mirror.git").repoDir, [
    "content/knowledge/a.md",
    "README.md",
  ]);
  const flat = getCachePaths("https://example.test/flat.git").repoDir;
  write(path.join(flat, "knowledge", "a.md"));
  // A checkout at $DATA/bundles/<name> that the lock row names (akm-shared's layout).
  const shared = repo(path.join(getDataDir(), "bundles", "shared"), ["knowledge/a.md", "content/knowledge/b.md"]);

  return {
    locks: [lock("a1", path.join(a1, "content")), lock("a1-nested", a1Nested), lock("a2", a2), lock("shared", shared)],
    layouts: [
      {
        name: "path",
        bundle: { path: pathBundle },
        read: pathBundle,
        write: { path: pathBundle },
      },
      {
        name: "path-nested",
        bundle: { path: pathNested, root: "inner" },
        read: path.join(pathNested, "inner"),
        write: { path: path.join(pathNested, "inner") },
      },
      {
        name: "a1",
        bundle: { git: "https://example.test/a1.git", writable: true },
        read: path.join(a1, "content"),
        write: { path: path.join(a1, "content"), repoPath: path.join(a1, "content") },
      },
      {
        name: "a1-nested",
        bundle: { git: "https://example.test/a1n.git", writable: true, root: "sub" },
        read: path.join(a1Nested, "sub"),
        write: { path: path.join(a1Nested, "sub"), repoPath: a1Nested },
      },
      {
        name: "a2",
        bundle: { git: "https://github.com/o/a2" },
        read: a2,
        write: { path: a2, repoPath: a2 },
      },
      {
        name: "mirror",
        bundle: { git: "https://example.test/mirror.git", writable: true },
        read: path.join(mirror, "content"),
        write: { path: path.join(mirror, "content"), repoPath: mirror },
      },
      {
        name: "flat",
        bundle: { git: "https://example.test/flat.git" },
        read: flat,
        write: { path: flat, repoPath: flat },
      },
      {
        name: "shared",
        bundle: { git: "https://example.test/shared.git", writable: true },
        read: shared,
        write: { path: shared, repoPath: shared },
      },
    ],
  };
}

function configure(all: Layout[], locks: LockfileEntry[]): AkmConfig {
  const config: AkmConfig = {
    semanticSearchMode: "off",
    bundles: Object.fromEntries(all.map((layout) => [layout.name, layout.bundle])),
  };
  saveConfig(config);
  seedLockEntries(locks);
  return config;
}

describe("a bundle's checkout, for every layout", () => {
  test("read and write resolve the same content root", () => {
    const { layouts: all, locks } = layouts();
    const config = configure(all, locks);
    const read = resolveSourceEntries(storage.stashDir, config);
    for (const layout of all) {
      const source = read.find((entry) => entry.registryId === layout.name);
      expect({ name: layout.name, read: source?.path }).toEqual({
        name: layout.name,
        read: fs.realpathSync(layout.read),
      });
      const target = resolveWriteTarget(config, layout.name, { requireWritable: false });
      expect({ name: layout.name, path: target.source.path, repoPath: target.source.repoPath }).toEqual({
        name: layout.name,
        path: layout.write.path,
        repoPath: layout.write.repoPath,
      });
    }
  });

  test("akm sync commits in the checkout's repository, inside the directory akm keeps for it", () => {
    const { layouts: all, locks } = layouts();
    configure(all, locks);
    const a1 = path.dirname(locks[0]!.localRoot!);
    const a1Nested = locks[1]!.localRoot!;
    const mirror = getCachePaths("https://example.test/mirror.git").repoDir;
    const shared = locks[3]!.localRoot!;
    const cases: { name: string; repo: string; changed: string[]; committed: string[] }[] = [
      // The lock root is content/: a change outside it stays uncommitted.
      { name: "a1", repo: a1, changed: ["content/knowledge/a.md", "README.md"], committed: ["content/knowledge/a.md"] },
      // `root` does not narrow what sync commits.
      {
        name: "a1-nested",
        repo: a1Nested,
        changed: ["sub/knowledge/a.md", "README.md"],
        committed: ["README.md", "sub/knowledge/a.md"],
      },
      // A mirror commits the whole repository, content/ or not.
      {
        name: "mirror",
        repo: mirror,
        changed: ["content/knowledge/a.md", "README.md"],
        committed: ["README.md", "content/knowledge/a.md"],
      },
      {
        name: "shared",
        repo: shared,
        changed: ["knowledge/a.md", "content/knowledge/b.md"],
        committed: ["content/knowledge/b.md", "knowledge/a.md"],
      },
    ];
    for (const { name, repo: dir, changed, committed } of cases) {
      for (const file of changed) write(path.join(dir, file), `${name} changed\n`);
      const result = akmSync({ name, message: `sync ${name}` });
      expect({ name, committed: result.committed }).toEqual({ name, committed: true });
      expect({
        name,
        files: git(dir, "show", "--name-only", "--format=", "HEAD").split("\n").filter(Boolean).sort(),
      }).toEqual({
        name,
        files: committed,
      });
    }
  });

  test("akm sync refuses a read-only registry snapshot", () => {
    const { layouts: all, locks } = layouts();
    configure(all, locks);
    expect(() => akmSync({ name: "a2" })).toThrow('Git bundle "a2" is read-only; only writable bundles are synced.');
  });

  // Changed: a snapshot in a cache inside a repository of the person's own was committed into that repository.
  test("akm sync never reaches past akm's cache into a repository around it", () => {
    const home = repo(path.dirname(getCacheDir()), [".keep"]);
    const { layouts: all, locks } = layouts();
    configure(all, locks);
    const head = git(home, "rev-parse", "HEAD");
    expect(() => akmSync({ name: "a2" })).toThrow(/is read-only/);
    expect(git(home, "rev-parse", "HEAD")).toBe(head);
  });

  // Changed: a lockless bundle whose mirror is no checkout used to be reported as skipped.
  test("akm sync refuses a read-only lockless bundle, and a writable one with no checkout", () => {
    const { layouts: all, locks } = layouts();
    configure(
      [
        ...all,
        {
          name: "never",
          bundle: { git: "https://example.test/never.git", writable: true },
          read: "",
          write: { path: "" },
        },
      ],
      locks,
    );
    expect(() => akmSync({ name: "flat" })).toThrow(/is read-only/);
    expect(() => akmSync({ name: "never" })).toThrow(/is not a checkout at/);
  });

  test("a checkout at $DATA/bundles/<name> comes before the mirror of its URL", () => {
    const url = "https://example.test/own.git";
    repo(getCachePaths(url).repoDir, ["knowledge/a.md"]);
    const own = repo(path.join(getDataDir(), "bundles", "own"), ["knowledge/a.md"]);
    const config: AkmConfig = { semanticSearchMode: "off", bundles: { own: { git: url, writable: true } } };
    saveConfig(config);
    expect(resolveSourceEntries(storage.stashDir, config).find((entry) => entry.registryId === "own")?.path).toBe(
      fs.realpathSync(own),
    );
    expect(resolveWriteTarget(config, "own").source.repoPath).toBe(own);
    write(path.join(own, "knowledge", "a.md"), "changed\n");
    expect(akmSync({ name: "own" }).committed).toBe(true);
    expect(git(own, "status", "--porcelain")).toBe("");
  });
});

describe("a stored git value", () => {
  // Each stored spelling, the provider-ready URL it becomes, and the mirror key a lockless bundle is cloned under.
  const spellings: [string, string, string][] = [
    ["github:o/r", "https://github.com/o/r", "https://github.com/o/r"],
    ["github:o/r#v1", "https://github.com/o/r/tree/v1", "https://github.com/o/r/tree/v1"],
    ["github:o/r.git#v1", "https://github.com/o/r/tree/v1", "https://github.com/o/r/tree/v1"],
    ["https://github.com/o/r/tree/v1", "https://github.com/o/r/tree/v1", "https://github.com/o/r/tree/v1"],
    ["https://gitlab.example/o/r.git", "https://gitlab.example/o/r.git", "https://gitlab.example/o/r.git"],
    ["https://gitlab.example/o/r#v1", "https://gitlab.example/o/r#v1", "https://gitlab.example/o/r"],
    ["git+https://gitlab.example/o/r#v1", "https://gitlab.example/o/r#v1", "https://gitlab.example/o/r"],
    ["git@gitlab.example:o/r.git", "git@gitlab.example:o/r.git", "git@gitlab.example:o/r.git"],
  ];

  test.each(spellings)("%s is read from the mirror its provider clones", (stored, url, mirrorKey) => {
    expect(bundleEntryToSourceEntry("b", { git: stored })?.url).toBe(url);
    const mirror = getCachePaths(mirrorKey).repoDir;
    write(path.join(mirror, "knowledge", "a.md"));
    const config: AkmConfig = { semanticSearchMode: "off", bundles: { b: { git: stored } } };
    const read = resolveSourceEntries(storage.stashDir, config).find((entry) => entry.registryId === "b");
    expect(read?.path).toBe(fs.realpathSync(mirror));
    expect(resolveWriteTarget(config, "b", { requireWritable: false }).source.repoPath).toBe(mirror);
  });

  // Fixed: removing a lockless bundle stored as `github:o/r` failed on the stored value as a URL.
  test("bundle remove reads a stored shorthand as the repository it names", async () => {
    saveConfig({ semanticSearchMode: "off", bundles: { b: { git: "github:o/r" } } });
    const result = await akmRemove({ target: "b", stashDir: storage.stashDir });
    expect(result.removed.id).toBe("b");
    expect(loadConfig().bundles?.b).toBeUndefined();
  });

  test("an install writes the spelling it wrote before", () => {
    expect(installedSourceDescriptor("github", "github:o/r#v1", "")).toEqual({ git: "https://github.com/o/r/tree/v1" });
    expect(installedSourceDescriptor("github", "o/r#v1", "")).toEqual({ git: "https://github.com/o/r/tree/v1" });
    expect(installedSourceDescriptor("github", "o/r", "")).toEqual({ git: "https://github.com/o/r" });
    expect(installedSourceDescriptor("github", "github:o/r.git#feature/x", "")).toEqual({
      git: "https://github.com/o/r/tree/feature/x",
    });
    expect(installedSourceDescriptor("github", "https://github.com/o/r#v1", "")).toEqual({
      git: "https://github.com/o/r#v1",
    });
    expect(installedSourceDescriptor("git", "git+https://gitlab.example/o/r#v1", "")).toEqual({
      git: "https://gitlab.example/o/r#v1",
    });
    expect(installedSourceDescriptor("git", "https://gitlab.example/o/r", "")).toEqual({
      git: "https://gitlab.example/o/r",
    });
  });
});
