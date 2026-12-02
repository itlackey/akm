// INTEGRATION TEST — writes a sandboxed config and lockfile.
//
// `akm bundle update <target>`, `akm bundle remove <target>` and `akm sync <target>` resolve their target through one
// function. Every spelling any of them accepted before they shared it must still name the same bundle.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resolveBundleTarget } from "../../src/commands/sources/source-manage";
import { loadConfig, saveConfig } from "../../src/core/config/config";
import { upsertLockEntry } from "../../src/integrations/lockfile";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let repoRoot: string;
let npmRoot: string;
let labRoot: string;
let localDir: string;

beforeEach(async () => {
  storage = withIsolatedAkmStorage();
  repoRoot = path.join(storage.cacheDir, "akm", "registry", "github-acme-repo", "rev1", "extracted");
  npmRoot = path.join(storage.cacheDir, "akm", "registry", "npm-lodash", "1.0.0", "extracted");
  labRoot = path.join(storage.cacheDir, "akm", "registry", "git-lab", "rev2", "extracted");
  localDir = path.join(storage.root, "local-notes");
  for (const dir of [repoRoot, npmRoot, labRoot, localDir]) fs.mkdirSync(dir, { recursive: true });
  saveConfig({
    ...loadConfig(),
    bundles: {
      repo: { git: "https://github.com/acme/repo/tree/main", registryId: "github:acme/repo", adapter: "akm" },
      lodash: { npm: "npm:lodash", registryId: "npm:lodash", adapter: "akm" },
      lab: { git: "https://git.example.test/acme/lab.git", registryId: "git:https://git.example.test/acme/lab" },
      notes: { git: "https://gitlab.example.test/team/notes.git" },
      "plain-gh": { git: "github:acme/plain" },
      branchy: { git: "https://github.com/acme/branchy/tree/dev" },
      site: { website: { url: "https://docs.example.test" }, adapter: "website-snapshot", writable: false },
      pkg: { npm: "@scope/pkg" },
      local: { path: localDir, adapter: "akm" },
    },
  });
  await upsertLockEntry({ id: "repo", source: "github", ref: "github:acme/repo#main", localRoot: repoRoot });
  await upsertLockEntry({ id: "lodash", source: "npm", ref: "npm:lodash", localRoot: npmRoot });
  await upsertLockEntry({
    id: "lab",
    source: "git",
    ref: "git+https://git.example.test/acme/lab.git",
    localRoot: labRoot,
  });
});

afterEach(() => {
  storage.cleanup();
});

function resolve(target: string): string | undefined {
  return resolveBundleTarget(loadConfig(), target);
}

describe("bundle target resolution for update and remove", () => {
  // Each spelling `akm bundle update` or `akm bundle remove` accepted before they shared one resolver.
  const accepted: [target: string, key: string][] = [
    // Lock-backed: name, registry id, lock ref, lock root, and any ref that parses to the registry id.
    ["repo", "repo"],
    ["github:acme/repo", "repo"],
    ["github:acme/repo#main", "repo"],
    ["acme/repo", "repo"],
    ["https://github.com/acme/repo", "repo"],
    ["https://github.com/acme/repo/tree/main", "repo"],
    ["https://github.com/acme/repo.git", "repo"],
    ["lodash", "lodash"],
    ["npm:lodash", "lodash"],
    ["lab", "lab"],
    ["git:https://git.example.test/acme/lab", "lab"],
    ["git+https://git.example.test/acme/lab.git", "lab"],
    ["https://git.example.test/acme/lab.git", "lab"],
    // Plain git: name, configured URL, the URL as normalized and canonical.
    ["notes", "notes"],
    ["https://gitlab.example.test/team/notes.git", "notes"],
    ["plain-gh", "plain-gh"],
    ["https://github.com/acme/plain", "plain-gh"],
    // Plain GitHub git, as `akm sync` accepted it: `[github:]owner/repo`, alone or with the bundle's own `#ref`.
    ["acme/plain", "plain-gh"],
    ["acme/branchy", "branchy"],
    ["github:acme/branchy", "branchy"],
    ["acme/branchy#dev", "branchy"],
    ["github:acme/branchy#dev", "branchy"],
    // Plain website and npm: name and locator.
    ["site", "site"],
    ["https://docs.example.test", "site"],
    ["pkg", "pkg"],
    ["@scope/pkg", "pkg"],
    // Filesystem: name and path.
    ["local", "local"],
  ];

  for (const [target, key] of accepted) {
    test(`${target} names ${key}`, () => {
      expect(resolve(target)).toBe(key);
    });
  }

  test("a lock root or filesystem path names its bundle, absolute or relative", () => {
    expect(resolve(repoRoot)).toBe("repo");
    expect(resolve(npmRoot)).toBe("lodash");
    expect(resolve(labRoot)).toBe("lab");
    expect(resolve(localDir)).toBe("local");
    expect(resolve(path.relative(process.cwd(), localDir))).toBe("local");
    expect(resolve(path.relative(process.cwd(), repoRoot))).toBe("repo");
  });

  test("a name wins over a path that names another bundle", () => {
    const cwd = process.cwd();
    process.chdir(path.dirname(localDir));
    try {
      saveConfig({
        ...loadConfig(),
        bundles: { ...loadConfig().bundles, "local-notes": { git: "https://x.test/n.git" } },
      });
      expect(resolve("local-notes")).toBe("local-notes");
    } finally {
      process.chdir(cwd);
    }
  });

  test("a target that names nothing resolves to nothing", () => {
    expect(resolve("missing")).toBeUndefined();
    expect(resolve("github:acme/branchy#main")).toBeUndefined();
    expect(resolve("acme/plain#main")).toBeUndefined();
    expect(resolve("https://unknown.example.test/x.git")).toBeUndefined();
    expect(resolve(path.join(storage.root, "elsewhere"))).toBeUndefined();
  });
});
