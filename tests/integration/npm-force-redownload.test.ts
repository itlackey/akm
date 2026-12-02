// INTEGRATION TEST — writes an npm bundle's cache directory on disk.
//
// A `--force` re-download of an npm bundle at the version it already has is fetched beside the cache directory and
// swapped in only once it succeeds: a download that fails leaves the version already there.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getRegistryCacheDir } from "../../src/core/paths";
import * as resolveModule from "../../src/registry/resolve";
import { syncNpmRef } from "../../src/sources/providers/npm";
import * as providerUtils from "../../src/sources/providers/provider-utils";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => storage.cleanup());

describe("syncNpmRef --force", () => {
  test("a re-download that fails leaves the version already in the cache, and nothing beside it", async () => {
    const resolveSpy = spyOn(resolveModule, "resolveRegistryArtifact").mockResolvedValue({
      id: "npm:pkg",
      source: "npm",
      ref: "npm:pkg@1.0.0",
      artifactUrl: "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz",
      resolvedVersion: "1.0.0",
    });
    const downloadSpy = spyOn(providerUtils, "downloadArchive").mockRejectedValue(new Error("network down"));
    const cacheDir = providerUtils.buildInstallCacheDir(getRegistryCacheDir(), "npm", "npm:pkg", "1.0.0");
    const kept = path.join(cacheDir, "extracted", "knowledge", "kept.md");
    fs.mkdirSync(path.dirname(kept), { recursive: true });
    fs.writeFileSync(kept, "# kept\n");
    try {
      await expect(syncNpmRef("npm:pkg@1.0.0", { force: true })).rejects.toThrow("network down");

      expect(fs.readFileSync(kept, "utf8")).toBe("# kept\n");
      expect(fs.readdirSync(path.dirname(cacheDir))).toEqual([path.basename(cacheDir)]);
    } finally {
      resolveSpy.mockRestore();
      downloadSpy.mockRestore();
    }
  });
});
