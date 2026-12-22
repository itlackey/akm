// INTEGRATION TEST — real directories and a real lock file in an isolated storage.
//
// Where a bundle's content is, by every question that asks: the directory the indexer reads (`resolveSourceEntries`),
// the bundle a directory is (`bundleAtDir`), and what a write there is (`writeTargetAt`).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { AkmConfig } from "../../../src/core/config/config";
import { bundleAtDir } from "../../../src/core/config/config-sources";
import { bundleCheckoutDir } from "../../../src/core/paths";
import { writeTargetAt } from "../../../src/core/write-source";
import { resolveSourceEntries } from "../../../src/indexer/search/search-source";
import { writeLockfile } from "../../../src/integrations/lockfile";
import { getCachePaths } from "../../../src/sources/providers/git";
import { getWebsiteCachePaths, validateWebsiteUrl } from "../../../src/sources/website-url";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => storage.cleanup());

const dir = (...parts: string[]) => {
  const full = path.join(storage.root, ...parts);
  fs.mkdirSync(full, { recursive: true });
  return full;
};
const configOf = (bundles: Record<string, unknown>) => ({ bundles }) as unknown as AkmConfig;

describe("the bundle at a directory", () => {
  test("owns every directory the indexer reads for it: path, path with a root, git clone, git with a root", () => {
    const lib = dir("lib");
    dir("lib", "docs");
    const clone = bundleCheckoutDir("team");
    fs.mkdirSync(clone, { recursive: true });
    fs.mkdirSync(path.join(clone, "kb"), { recursive: true });
    const config = configOf({
      plain: { path: dir("plain") },
      rooted: { path: lib, root: "docs" },
      team: { git: "https://example.test/acme/team.git", root: "kb" },
    });

    const sources = resolveSourceEntries(null, config).filter((source) => source.registryId !== undefined);

    expect(sources.map((source) => source.registryId).sort()).toEqual(["plain", "rooted", "team"]);
    for (const source of sources) expect(bundleAtDir(config, source.path as string)).toBe(source.registryId);
  });

  test("a git bundle's lock root is its bundle", async () => {
    const config = configOf({ team: { git: "https://example.test/acme/team.git" } });
    const locked = dir("locked-team");
    await writeLockfile([{ id: "team", source: "git", ref: "git:team", localRoot: locked }]);

    expect(resolveSourceEntries(null, config).find((source) => source.registryId === "team")?.path).toBe(locked);
    expect(bundleAtDir(config, locked)).toBe("team");
  });

  test("an npm bundle's lock root is its bundle, and one with no lock has no directory", async () => {
    const config = configOf({ pack: { npm: "@acme/pack" } });
    const locked = dir("locked-pack");
    expect(bundleAtDir(config, locked)).toBeUndefined();
    await writeLockfile([{ id: "pack", source: "npm", ref: "npm:@acme/pack", localRoot: locked }]);
    expect(bundleAtDir(config, locked)).toBe("pack");
  });

  // The three directories below are read as a bundle's content but are not found as the bundle's directory.
  test("a locked bundle with a root: the lock root is its directory, though reads walk <lock root>/<root>", async () => {
    const config = configOf({ team: { git: "https://example.test/acme/team.git", root: "kb" } });
    const locked = dir("locked-team");
    dir("locked-team", "kb");
    await writeLockfile([{ id: "team", source: "git", ref: "git:team", localRoot: locked }]);

    expect(bundleAtDir(config, locked)).toBe("team");
    expect(bundleAtDir(config, path.join(locked, "kb"))).toBeUndefined();
  });

  test("the mirror an older akm cloned a lockless git bundle into is read as the bundle, and is not found as it", () => {
    const url = "https://example.test/acme/legacy.git";
    const config = configOf({ legacy: { git: url } });
    const mirror = getCachePaths(url).repoDir;
    fs.mkdirSync(mirror, { recursive: true });

    expect(resolveSourceEntries(null, config).find((source) => source.registryId === "legacy")?.path).toBe(
      fs.realpathSync(mirror),
    );
    expect(bundleAtDir(config, mirror)).toBeUndefined();
    expect(writeTargetAt(mirror, config)).toMatchObject({ source: { kind: "filesystem" }, config: { writable: true } });
  });

  test("a website bundle's cache is read as the bundle, and is not found as it", () => {
    const url = "https://docs.example.test";
    const config = configOf({ site: { website: { url } } });
    const cache = getWebsiteCachePaths(validateWebsiteUrl(url)).rootDir;
    fs.mkdirSync(cache, { recursive: true });

    expect(resolveSourceEntries(null, config).find((source) => source.registryId === "site")?.path).toBe(
      fs.realpathSync(cache),
    );
    expect(bundleAtDir(config, cache)).toBeUndefined();
    expect(writeTargetAt(cache, config)).toMatchObject({ source: { kind: "filesystem" }, config: { writable: true } });
  });
});
