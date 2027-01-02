// INTEGRATION TEST — real git repositories served by a real git daemon, and the real CLI.
//
// Every git bundle akm clones lives at `$DATA/bundles/<name>` as a full clone: `bundle add`, `bundle update` and
// `setup` clone it there, `index` never clones or fetches, `bundle remove` deletes a read-only one and keeps a writable
// one, `bundle rename` moves it, and the `bundleCheckouts` migration step brings the checkouts an older akm kept in
// its cache there.

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { akmClone } from "../../../src/commands/sources/source-clone";
import { loadConfig, saveConfig } from "../../../src/core/config/config";
import { getCacheDir, getDataDir, getDbPath } from "../../../src/core/paths";
import { type LockfileEntry, readLockfile } from "../../../src/integrations/lockfile";
import { getCachePaths, parseGitRepoUrl } from "../../../src/sources/providers/git";
import { closeDatabase, openReadonlyExistingDatabase } from "../../../src/storage/repositories/index-connection";
import { runCliCapture } from "../../_helpers/cli";
import { type GitDaemon, startGitDaemon } from "../../_helpers/git-daemon";
import { seedLockEntries } from "../../_helpers/lockfile";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage, withTTY } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let daemon: GitDaemon;
let url = "";

function git(args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=AKM Test", "-c", "user.email=akm@example.test", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

/** Commit `files` (path -> text) in `dir`, pushing to origin's main when `push`. */
function commit(dir: string, files: Record<string, string>, push = false): string {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  git(["-C", dir, "add", "-A"]);
  git(["-C", dir, "commit", "-q", "-m", "write"]);
  if (push) git(["-C", dir, "push", "-q", "origin", "HEAD:main"]);
  return git(["-C", dir, "rev-parse", "HEAD"]);
}

const NOTE = "---\ndescription: a note\n---\n\n# A note\n";

function own(name: string): string {
  return path.join(getDataDir(), "bundles", name);
}

async function cli(...args: string[]) {
  return withTTY(false, () => runCliCapture([...args, "--format=json"]));
}

function indexedFiles(): string[] {
  const db = openReadonlyExistingDatabase(getDbPath());
  if (!db) return [];
  try {
    return (db.prepare("SELECT file_path FROM entries").all() as Array<{ file_path: string }>).map((r) => r.file_path);
  } finally {
    closeDatabase(db);
  }
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  const bare = path.join(storage.root, "remote.git");
  git(["init", "-q", "--bare", "--initial-branch=main", bare]);
  const seed = path.join(storage.root, "seed");
  git(["init", "-q", "--initial-branch=main", seed]);
  git(["-C", seed, "remote", "add", "origin", bare]);
  commit(
    seed,
    {
      "knowledge/note.md": NOTE,
      // The retired `akm.include` list: a clone is the whole repository all the same.
      "package.json": JSON.stringify({ name: "fixture", akm: { include: ["skills"] } }),
    },
    true,
  );
  daemon = startGitDaemon(storage.root, "remote.git");
  url = `${daemon.baseUrl}/remote.git`;
  saveConfig({ semanticSearchMode: "off" });
});

afterEach(() => {
  daemon.stop();
  storage.cleanup();
});

describe("a git bundle's checkout is $DATA/bundles/<name>", () => {
  test("bundle add clones the whole repository there, read-only too, and writes no lock row", async () => {
    const result = await cli("bundle", "add", url, "--name", "team");
    expect(result.code, result.stderr).toBe(0);

    expect(git(["-C", own("team"), "rev-parse", "--is-shallow-repository"])).toBe("false");
    expect(fs.readFileSync(path.join(own("team"), "knowledge", "note.md"), "utf8")).toBe(NOTE);
    expect(loadConfig().bundles?.team).toEqual(expect.objectContaining({ git: url }));
    expect(readLockfile()).toEqual([]);
    expect(fs.existsSync(path.join(getCacheDir(), "registry"))).toBe(false);
    expect(indexedFiles()).toContain(path.join(own("team"), "knowledge", "note.md"));
  }, 60_000);

  test.each(["add", "pull", "update", "update --all"])(
    "%s recovers a missing managed default checkout",
    async (command) => {
      await withEnv({ AKM_BUNDLE_DIR: undefined, HOME: storage.root }, async () => {
        const added = await cli("bundle", "add", url, "--name", "team");
        expect(added.code, added.stderr).toBe(0);
        expect(loadConfig().defaultBundle).toBe("team");
        fs.renameSync(own("team"), path.join(storage.root, "offline"));
        const args =
          command === "add"
            ? ["add", url, "--name", "team"]
            : command === "update"
              ? ["update", "team"]
              : command.split(" ");
        const result = await cli("bundle", ...args);
        expect(result.code, result.stderr).toBe(0);
        expect(fs.readFileSync(path.join(own("team"), "knowledge", "note.md"), "utf8")).toBe(NOTE);
        expect(indexedFiles()).toContain(path.join(own("team"), "knowledge", "note.md"));
      });
    },
  );

  test("bundle update clones a configured bundle with no checkout, then pulls it in place", async () => {
    saveConfig({ semanticSearchMode: "off", bundles: { team: { git: url } } });

    expect((await cli("bundle", "update", "team")).code).toBe(0);
    expect(fs.existsSync(path.join(own("team"), "knowledge", "note.md"))).toBe(true);

    const upstream = path.join(storage.root, "upstream");
    git(["clone", "-q", path.join(storage.root, "remote.git"), upstream]);
    const head = commit(upstream, { "knowledge/new.md": NOTE }, true);
    const result = await cli("bundle", "update", "team");
    expect(result.code, result.stderr).toBe(0);
    expect(git(["-C", own("team"), "rev-parse", "HEAD"])).toBe(head);
  }, 60_000);

  test("index skips a git bundle with no checkout, naming the command that clones it, and clones nothing", async () => {
    saveConfig({ semanticSearchMode: "off", bundles: { team: { git: url } } });

    const result = await cli("index");
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain('git bundle "team" has no checkout');
    expect(result.stderr).toContain("akm bundle update team");
    expect(fs.existsSync(own("team"))).toBe(false);
    expect(fs.existsSync(getCachePaths(parseGitRepoUrl(url).canonicalUrl).repoDir)).toBe(false);
  }, 60_000);

  test("bundle update fails on a snapshot an older akm extracted, naming `akm migrate apply`", async () => {
    const snapshot = path.join(getCacheDir(), "registry", "team", "rev", "extracted");
    fs.mkdirSync(path.join(snapshot, "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(snapshot, "knowledge", "note.md"), NOTE);
    saveConfig({ semanticSearchMode: "off", bundles: { team: { git: url } } });
    seedLockEntries([
      { id: "team", source: "git", ref: url, localRoot: snapshot, installedAt: "2026-01-01T00:00:00Z" },
    ]);

    const result = await cli("bundle", "update", "team");
    expect(result.code).not.toBe(0);
    expect(JSON.parse(result.stderr).error).toContain("akm migrate apply");

    const all = await cli("bundle", "update", "--all");
    expect(JSON.parse(all.stdout).skipped).toEqual([
      expect.objectContaining({ id: "team", status: "failed", reason: expect.stringContaining("akm migrate apply") }),
    ]);
  }, 60_000);

  test("bundle add clones over a temporary directory a killed clone left behind", async () => {
    fs.mkdirSync(path.join(getDataDir(), "bundles", ".team.akm-tmp"), { recursive: true });
    fs.writeFileSync(path.join(getDataDir(), "bundles", ".team.akm-tmp", "partial"), "");

    const result = await cli("bundle", "add", url, "--name", "team");
    expect(result.code, result.stderr).toBe(0);
    expect(fs.existsSync(path.join(own("team"), "knowledge", "note.md"))).toBe(true);
    expect(fs.existsSync(path.join(getDataDir(), "bundles", ".team.akm-tmp"))).toBe(false);
  }, 60_000);

  /** Tag origin's main `v1`, then push a commit adding `knowledge/v2.md` as tag `v2` and branch `dev`. */
  function pushV1V2(): void {
    const upstream = path.join(storage.root, "upstream");
    git(["clone", "-q", path.join(storage.root, "remote.git"), upstream]);
    git(["-C", upstream, "tag", "v1"]);
    commit(upstream, { "knowledge/v2.md": NOTE });
    git(["-C", upstream, "tag", "v2"]);
    git(["-C", upstream, "push", "-q", "origin", "HEAD:dev", "v1", "v2"]);
  }

  test("re-adding a read-only bundle at another ref clones that ref", async () => {
    pushV1V2();
    expect((await cli("bundle", "add", `${url}#v1`, "--name", "ro")).code).toBe(0);
    const readd = await cli("bundle", "add", `${url}#v2`, "--name", "ro");
    expect(readd.code, readd.stderr).toBe(0);
    expect(loadConfig().bundles?.ro).toEqual(expect.objectContaining({ git: `${url}#v2` }));
    expect(fs.existsSync(path.join(own("ro"), "knowledge", "v2.md"))).toBe(true);
  }, 60_000);

  test("re-adding a writable bundle at another ref is refused, naming both refs", async () => {
    pushV1V2();
    const rwAdd = await cli("bundle", "add", `${url}#main`, "--name", "rw", "--writable");
    expect(rwAdd.code, rwAdd.stderr).toBe(0);
    const refused = await cli("bundle", "add", `${url}#dev`, "--name", "rw");
    expect(refused.code).not.toBe(0);
    expect(JSON.parse(refused.stderr).error).toContain("is at main; not switching it to dev");
    expect(loadConfig().bundles?.rw).toEqual(expect.objectContaining({ git: `${url}#main` }));
    expect(fs.existsSync(path.join(own("rw"), "knowledge", "v2.md"))).toBe(false);
  }, 60_000);

  test("bundle remove deletes a read-only clone and keeps a writable one", async () => {
    expect((await cli("bundle", "add", url, "--name", "ro")).code).toBe(0);
    const rmRo = await cli("bundle", "remove", "ro", "--yes");
    expect(rmRo.code, rmRo.stderr).toBe(0);
    expect(fs.existsSync(own("ro"))).toBe(false);

    expect((await cli("bundle", "add", url, "--name", "rw", "--writable")).code).toBe(0);
    const removed = await cli("bundle", "remove", "rw", "--yes");
    expect(removed.code, removed.stderr).toBe(0);
    expect(JSON.parse(removed.stdout).removed.keptCheckout).toBe(own("rw"));
    expect(fs.existsSync(path.join(own("rw"), "knowledge", "note.md"))).toBe(true);
  }, 60_000);

  test("sync refuses a read-only bundle and commits nothing in its clone", async () => {
    expect((await cli("bundle", "add", url, "--name", "ro")).code).toBe(0);
    const head = git(["-C", own("ro"), "rev-parse", "HEAD"]);
    fs.writeFileSync(path.join(own("ro"), "knowledge", "edit.md"), "# Edit\n");

    const result = await cli("sync", "ro");
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stderr).error).toBe('Git bundle "ro" is read-only; only writable bundles are synced.');
    expect(git(["-C", own("ro"), "rev-parse", "HEAD"])).toBe(head);
  }, 60_000);

  test("import from a git origin removes its temporary clone, whether the asset is there or not", async () => {
    const tmp = path.join(storage.root, "tmp");
    fs.mkdirSync(tmp);
    const dest = path.join(storage.root, "dest");
    // A `github:` origin, the git form an import ref can name, served from the bare repository.
    const env: Record<string, string> = {
      TMPDIR: tmp,
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${path.join(storage.root, "remote.git")}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/acme/fixture.git",
    };
    const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    Object.assign(process.env, env);
    try {
      const imported = await akmClone({ sourceRef: "github:acme/fixture//knowledge/note", dest });
      expect(fs.readFileSync(imported.destination.path, "utf8")).toContain("# A note");
      await expect(akmClone({ sourceRef: "github:acme/fixture//knowledge/missing", dest })).rejects.toThrow(
        "not found",
      );
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    expect(fs.readdirSync(tmp)).toEqual([]);
  }, 60_000);

  test("bundle rename moves the checkout and reindexes its files where they now are", async () => {
    expect((await cli("bundle", "add", url, "--name", "old")).code).toBe(0);

    const result = await cli("bundle", "rename", "old", "new");
    expect(result.code, result.stderr).toBe(0);
    expect(fs.existsSync(own("old"))).toBe(false);
    expect(fs.existsSync(path.join(own("new"), "knowledge", "note.md"))).toBe(true);
    expect(indexedFiles()).toEqual([path.join(own("new"), "knowledge", "note.md")]);
  }, 60_000);

  test("setup clones each configured git bundle with no checkout", async () => {
    const from = path.join(storage.root, "setup.json");
    fs.writeFileSync(from, JSON.stringify({ bundles: { team: { git: url } } }));
    const result = await cli("setup", "--from", from, "--no-init", "--no-probe");
    expect(result.code, result.stderr).toBe(0);
    expect(fs.existsSync(path.join(own("team"), "knowledge", "note.md"))).toBe(true);
  }, 60_000);
});

describe("the bundleCheckouts migration step", () => {
  /** A clone of the served repository at `dir`, as an older akm left one in its cache. */
  function cloneAt(dir: string): string {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    git(["clone", "-q", url, dir]);
    return dir;
  }

  test("moves a registry checkout and a mirror, clones a snapshot again, and drops their lock rows", async () => {
    // A writable registry install, its content one directory down.
    const install = cloneAt(path.join(getCacheDir(), "registry", "a1", "writable", "extracted"));
    // A lockless mirror.
    const mirror = cloneAt(getCachePaths(parseGitRepoUrl(url).canonicalUrl).repoDir);
    // A read-only snapshot with no `.git`.
    const snapshot = path.join(getCacheDir(), "registry", "a2", "rev", "extracted");
    fs.mkdirSync(path.join(snapshot, "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(snapshot, "knowledge", "note.md"), NOTE);
    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        a1: { git: url, writable: true },
        b: { git: url },
        a2: { git: url },
      },
    });
    const stale: LockfileEntry = {
      id: "gone",
      source: "github",
      ref: "github:x/y",
      localRoot: "/nowhere",
      installedAt: "2026-01-01",
    };
    seedLockEntries([
      { id: "a1", source: "git", ref: url, localRoot: path.join(install, "knowledge"), installedAt: "2026-01-01" },
      { id: "a2", source: "github", ref: url, localRoot: snapshot, installedAt: "2026-01-01" },
      stale,
    ]);

    const status = await cli("migrate", "status");
    expect(JSON.parse(status.stdout).bundleCheckouts.changed).toBe(3);

    const result = await cli("migrate", "apply");
    expect(result.code, result.stderr).toBe(0);
    const checkouts = JSON.parse(result.stdout).bundleCheckouts;
    expect(checkouts.changed).toBe(3);
    expect(checkouts.bundles).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ outcome: "done" })));
    expect(fs.existsSync(install)).toBe(false);
    expect(fs.existsSync(mirror)).toBe(false);
    for (const name of ["a1", "b", "a2"]) {
      expect(fs.existsSync(path.join(own(name), ".git"))).toBe(true);
    }
    // The content directory the lock row named becomes the bundle's root.
    expect(loadConfig().bundles?.a1?.root).toBe("knowledge");
    expect(loadConfig().bundles?.b?.root).toBeUndefined();
    // A lock row of a bundle no longer configured is left as it is.
    expect(readLockfile()).toEqual([expect.objectContaining({ id: "gone" })]);
    expect(indexedFiles()).toContain(path.join(own("a2"), "knowledge", "note.md"));

    expect(JSON.parse((await cli("migrate", "status")).stdout)).not.toHaveProperty("bundleCheckouts");
  }, 60_000);

  describe("when the cache and data directories are on different mounts", () => {
    const realRename = fs.renameSync;
    let install = "";

    /** A writable registry checkout whose rename to `$DATA/bundles` fails as it does across mounts. */
    beforeEach(() => {
      install = cloneAt(path.join(getCacheDir(), "registry", "a1", "writable", "extracted"));
      fs.writeFileSync(path.join(install, "knowledge", "local.md"), NOTE);
      fs.chmodSync(path.join(install, "knowledge", "local.md"), 0o600);
      fs.symlinkSync("note.md", path.join(install, "knowledge", "link.md"));
      fs.utimesSync(path.join(install, "knowledge", "note.md"), new Date("2026-01-02"), new Date("2026-01-02"));
      saveConfig({ semanticSearchMode: "off", bundles: { a1: { git: url, writable: true } } });
      seedLockEntries([
        { id: "a1", source: "git", ref: url, localRoot: path.join(install, "knowledge"), installedAt: "2026-01-01" },
      ]);
      spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (from === install)
          throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
        realRename(from, to);
      });
    });

    afterEach(() => mock.restore());

    test("the checkout is copied whole, .git and local work included, and the cache copy removed", async () => {
      const head = git(["-C", install, "rev-parse", "HEAD"]);

      const result = await cli("migrate", "apply");
      expect(result.code, result.stdout + result.stderr).toBe(0);
      expect(fs.existsSync(install)).toBe(false);
      const moved = own("a1");
      expect(git(["-C", moved, "rev-parse", "--show-toplevel"])).toBe(fs.realpathSync(moved));
      expect(git(["-C", moved, "rev-parse", "HEAD"])).toBe(head);
      expect(git(["-C", moved, "status", "--porcelain"])).toBe("?? knowledge/link.md\n?? knowledge/local.md");
      expect(fs.statSync(path.join(moved, "knowledge", "local.md")).mode & 0o777).toBe(0o600);
      expect(fs.readlinkSync(path.join(moved, "knowledge", "link.md"))).toBe("note.md");
      expect(fs.statSync(path.join(moved, "knowledge", "note.md")).mtime.toISOString()).toBe(
        new Date("2026-01-02").toISOString(),
      );
      expect(loadConfig().bundles?.a1?.root).toBe("knowledge");
      expect(readLockfile()).toEqual([]);
      expect(JSON.parse((await cli("migrate", "status")).stdout)).not.toHaveProperty("bundleCheckouts");
    }, 60_000);

    test("a copy that fails leaves the cache checkout as it was and no partial target, for the next run", async () => {
      spyOn(fs, "cpSync").mockImplementation((_from, to) => {
        fs.mkdirSync(path.join(String(to), "knowledge"), { recursive: true });
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      });

      const result = await cli("migrate", "apply");
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).blockers).toEqual([expect.stringContaining("ENOSPC")]);
      expect(fs.existsSync(own("a1"))).toBe(false);
      expect(git(["-C", install, "rev-parse", "--show-toplevel"])).toBe(fs.realpathSync(install));
      expect(fs.existsSync(path.join(install, "knowledge", "local.md"))).toBe(true);
      expect(loadConfig().bundles?.a1?.root).toBeUndefined();
      expect(readLockfile()).toEqual([expect.objectContaining({ id: "a1" })]);
    }, 60_000);
  });

  test("a snapshot whose clone fails is reported and left for the next run", async () => {
    const snapshot = path.join(getCacheDir(), "registry", "a2", "rev", "extracted");
    fs.mkdirSync(path.join(snapshot, "knowledge"), { recursive: true });
    const gone = `${daemon.baseUrl}/gone.git`;
    saveConfig({ semanticSearchMode: "off", bundles: { a2: { git: gone } } });
    seedLockEntries([{ id: "a2", source: "git", ref: gone, localRoot: snapshot, installedAt: "2026-01-01" }]);

    const result = await cli("migrate", "apply");
    expect(result.code).toBe(1);
    const plan = JSON.parse(result.stdout);
    expect(plan.blockers).toEqual([expect.stringContaining('git bundle "a2" was not brought to')]);
    expect(plan.bundleCheckouts.bundles).toEqual([
      expect.objectContaining({ bundleId: "a2", outcome: { failed: expect.any(String) } }),
    ]);
    expect(fs.existsSync(own("a2"))).toBe(false);
    expect(fs.readdirSync(path.join(getDataDir(), "bundles"))).toEqual([]);
    expect(readLockfile()).toEqual([expect.objectContaining({ id: "a2" })]);
  }, 60_000);
});
