// INTEGRATION TEST — real directories and the real CLI in an isolated storage.
//
// Where a bundle's content is, kind by kind, with the text of each reason it has none, and that a bundle akm cannot
// write is refused for every write command.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { createProposal } from "../../../src/commands/proposal/repository";
import { loadConfig, type SourceConfigEntry, saveConfig } from "../../../src/core/config/config";
import { resolveWriteTarget } from "../../../src/core/write-source";
import { writeLockfile } from "../../../src/integrations/lockfile";
import { resolveEntryContent } from "../../../src/sources/providers/entry-content";
import { getWebsiteCachePaths, validateWebsiteUrl } from "../../../src/sources/website-url";
import { runCliCapture } from "../../_helpers/cli";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage, withTTY } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => storage.cleanup());

describe("resolveEntryContent", () => {
  const entry = (fields: Partial<SourceConfigEntry> & Pick<SourceConfigEntry, "type">): SourceConfigEntry => ({
    name: "b",
    ...fields,
  });

  test("a path bundle's directory is its path", () => {
    expect(resolveEntryContent(entry({ type: "filesystem", path: "/some/where" }))).toEqual({ dir: "/some/where" });
  });

  test("a git bundle with no checkout names the command that clones it", () => {
    expect(resolveEntryContent(entry({ type: "git", url: "https://example.test/acme/b.git" }))).toEqual({
      error: 'Git bundle "b" has no checkout; run `akm bundle update b`.',
    });
  });

  test("an npm bundle with no lock row names the command that installs it", () => {
    expect(resolveEntryContent(entry({ type: "npm", path: "@acme/pack" }))).toEqual({
      error: 'npm source "b" has no resolved content path — run `akm bundle update` to sync it before indexing.',
    });
  });

  test("an npm bundle's directory is its lock row's root", async () => {
    await writeLockfile([{ id: "b", source: "npm", ref: "npm:@acme/pack", localRoot: "/locked/pack" }]);
    expect(resolveEntryContent(entry({ type: "npm", path: "@acme/pack" }))).toEqual({ dir: "/locked/pack" });
  });

  test("a website bundle with a URL that is not one is refused with the URL's reason", () => {
    expect(resolveEntryContent(entry({ type: "website", url: "ftp://example.test/" }))).toEqual({
      error: 'Website URL must use http:// or https://, got "ftp://example.test/"',
    });
    expect(resolveEntryContent(entry({ type: "website", url: "https://u:s3cret@example.test:bad/" }))).toEqual({
      error: 'Website URL is not valid: "https://[redacted]@example.test:bad/"',
    });
  });

  test("a location bundle has no directory", () => {
    expect(resolveEntryContent(entry({ type: "location", location: "alias" }))).toEqual({
      error: 'no source provider is registered for type "location"',
    });
  });
});

describe("a bundle akm cannot write is refused by every write command", () => {
  async function cli(...args: string[]) {
    return withTTY(false, () => runCliCapture([...args, "--format=json"]));
  }

  test.each([
    ["npm", { npm: "@acme/pack" }],
    ["website", { website: { url: "https://docs.example.test" } }],
  ])("--bundle on a %s bundle", async (_kind, descriptor) => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { main: { path: storage.stashDir }, other: descriptor as never },
      defaultBundle: "main",
    });
    const note = path.join(storage.root, "note.md");
    fs.writeFileSync(note, "# note\n");
    const proposal = createProposal(storage.stashDir, {
      ref: "lessons/ripgrep",
      source: "reflect",
      target: { source: "main", root: storage.stashDir },
      payload: { content: "---\ndescription: d\nwhen_to_use: w\n---\n\nbody\n", frontmatter: { description: "d" } },
    });
    const before = fs.readdirSync(storage.stashDir, { recursive: true }).sort();

    for (const [args, refusal] of [
      [["remember", "a thought", "--bundle", "other"], "source other is not writable"],
      [["import", note, "--bundle", "other"], "source other is not writable"],
      [
        ["proposal", "accept", proposal.id, "--bundle", "other"],
        `is bound to target \\"main\\", but that writable target is no longer configured`,
      ],
    ] as const) {
      const result = await cli(...args);
      expect(result.code, args.join(" ")).not.toBe(0);
      expect(result.stderr + result.stdout, args.join(" ")).toContain(refusal);
    }
    expect(fs.readdirSync(storage.stashDir, { recursive: true }).sort()).toEqual(before);
  });
});

describe("a website bundle's cache is never written", () => {
  const url = "https://docs.example.test";

  function configure(): string {
    const cache = getWebsiteCachePaths(validateWebsiteUrl(url)).rootDir;
    fs.mkdirSync(cache, { recursive: true });
    saveConfig({
      semanticSearchMode: "off",
      bundles: { main: { path: storage.stashDir }, site: { website: { url } } },
      defaultBundle: "site",
    });
    return cache;
  }

  test("AKM_BUNDLE_DIR at the cache is refused", async () => {
    const cache = configure();
    const result = await withEnv({ AKM_BUNDLE_DIR: cache }, () =>
      withTTY(false, () => runCliCapture(["remember", "x", "--format=json"])),
    );
    expect(result.code).toBe(78);
    expect(result.stdout + result.stderr).toContain('"error": "Bundle \\"site\\" is not writable."');
    expect(fs.readdirSync(cache)).toEqual([]);
  });

  test("a website default bundle is refused as the default", async () => {
    const cache = configure();
    const result = await withEnv({ AKM_BUNDLE_DIR: undefined }, () =>
      withTTY(false, () => runCliCapture(["remember", "x", "--format=json"])),
    );
    expect(result.code).toBe(78);
    expect(result.stdout + result.stderr).toContain('"error": "defaultBundle \\"site\\" is not writable"');
    expect(result.stdout + result.stderr).toContain(
      "Set `defaultWriteTarget` to a writable bundle. A git or path bundle also takes `writable: true`; a website or npm bundle does not.",
    );
    expect(fs.readdirSync(cache)).toEqual([]);
  });
});

describe("a git bundle whose locator cannot be read", () => {
  test("has no checkout, so it has no write target, and it does not break another bundle's", () => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { main: { path: storage.stashDir }, broken: { git: "owner/repo", writable: true } as never },
      defaultBundle: "main",
    });
    const config = loadConfig();
    expect(() => resolveWriteTarget(config, "broken")).toThrow(
      'Source "broken" has no resolvable on-disk path; writes are unsupported for this entry.',
    );
    expect(resolveWriteTarget(config, "main").source.path).toBe(storage.stashDir);
  });
});
