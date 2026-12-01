// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The config step on the three forms a 0.10 read still takes and 0.11 stops reading: `extends` is inlined,
 * `AKM_BUNDLE_DIR` is carried into config, a `secret://` value is rewritten as its `${ref}`. Each runs through
 * `runMigration` as `akm migrate status` / `apply` do: the status changes nothing, apply converts under the config
 * backup, a second apply finds nothing to do, and what a read resolves is the same before and after.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resolveStashDir } from "../../../src/core/common";
import { loadConfig, resetConfigCache } from "../../../src/core/config/config";
import { getConfigPath } from "../../../src/core/paths";
import { resolveSourceEntries } from "../../../src/indexer/search/search-source";
import { runMigration } from "../../../src/migrate/run";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage } from "../../_helpers/sandbox";

type Dict = Record<string, unknown>;

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  resetConfigCache();
});
afterEach(() => {
  resetConfigCache();
  storage.cleanup();
});

const configDir = (): string => path.dirname(getConfigPath());
const fileText = (): string => fs.readFileSync(getConfigPath(), "utf8");
const readConfig = (): Dict => JSON.parse(fileText()) as Dict;

function writeJson(file: string, value: Dict): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** The sandbox's AKM_BUNDLE_DIR as the default bundle: nothing for the step to carry. */
const home = (): Dict => ({
  configVersion: "0.9.0",
  defaultBundle: "primary",
  bundles: { primary: { path: storage.stashDir, writable: true } },
});

/** The config every read resolves, as plain data. */
function effective(): Dict {
  resetConfigCache();
  return JSON.parse(JSON.stringify(loadConfig())) as Dict;
}

/** What a read resolves through `extends`, but for the key itself, which a read keeps as the file wrote it. */
function effectiveThroughExtends(): Dict {
  const { extends: _ref, ...rest } = effective();
  return rest;
}

/** Status reports and writes nothing; apply converts under a backup of the file as it was; a second apply has nothing to do. */
async function statusThenApply(): Promise<{ notes: string[]; written: Dict }> {
  const original = fileText();
  const status = await runMigration({ apply: false });
  expect(status.failedSteps).toBeUndefined();
  expect(status.configFile).toMatchObject({ changed: true, applied: false });
  expect(fileText()).toBe(original);

  const applied = await runMigration({ apply: true });
  expect(applied.failedSteps).toBeUndefined();
  expect(applied.configFile).toMatchObject({ changed: true, applied: true });
  expect(fs.readFileSync(applied.configFile?.backupPath as string, "utf8")).toBe(original);

  const written = fileText();
  const again = await runMigration({ apply: true });
  expect(again.configFile).toMatchObject({ changed: false, applied: false });
  expect(fileText()).toBe(written);
  return { notes: [...(applied.configFile?.notes ?? [])], written: readConfig() };
}

describe("extends", () => {
  test("a chain of bases is inlined as every read merged it, and the key is removed", async () => {
    const shared = path.join(configDir(), "shared");
    writeJson(path.join(shared, "root.json"), {
      configVersion: "0.9.0",
      output: { format: "yaml", detail: "brief" },
      archiveRetentionDays: 30,
      projects: { web: { paths: ["/srv/web"], defaultBundle: "primary" } },
    });
    writeJson(path.join(shared, "team.json"), {
      configVersion: "0.9.0",
      extends: "./root.json",
      output: { detail: "full" },
      archiveRetentionDays: 60,
      // Host-local: a read never takes them from a base, so they are not inlined either.
      defaultBundle: "team-bundle",
      registries: [{ url: "https://registry.example.test/index.json" }],
      connections: {
        lab: { endpoint: "http://lab.example.test/v1", models: { fast: "m-fast" }, apiKey: "$TEAM_KEY" },
      },
      harnesses: { claude: { platform: "claude", bin: "/opt/team/claude" } },
      projects: { web: { paths: ["/srv/other"] }, api: { paths: ["/srv/api"] } },
    });
    writeJson(getConfigPath(), {
      ...home(),
      extends: "./shared/team.json",
      output: { format: "json" },
      connections: { lab: { models: { balanced: "m-bal" } } },
    });
    const before = effectiveThroughExtends();

    const { notes, written } = await statusThenApply();

    expect(written.extends).toBeUndefined();
    expect(written.defaultBundle).toBe("primary");
    expect(written.registries).toBeUndefined();
    expect(written.output).toEqual({ format: "json", detail: "full" });
    expect(written.archiveRetentionDays).toBe(60);
    // A project is replaced whole by name.
    expect(written.projects).toEqual({ web: { paths: ["/srv/other"] }, api: { paths: ["/srv/api"] } });
    // A base's connection key and harness bin never reached a read; they are not inlined.
    expect(written.connections).toEqual({
      lab: { endpoint: "http://lab.example.test/v1", models: { fast: "m-fast", balanced: "m-bal" } },
    });
    expect(written.harnesses).toEqual({ claude: { platform: "claude" } });
    expect(effective()).toEqual(before);
    expect(notes.join("\n")).toContain('extends "./shared/team.json": what this file inherited is copied into it');
    // The base files are left as they are.
    expect(JSON.parse(fs.readFileSync(path.join(shared, "team.json"), "utf8")).extends).toBe("./root.json");
  });

  test("a connection only the base defines becomes this file's own, and the note says its stored key now applies", async () => {
    writeJson(path.join(configDir(), "base.json"), {
      configVersion: "0.9.0",
      connections: { shared: { endpoint: "http://shared.example.test/v1", models: { fast: "s" } } },
    });
    writeJson(getConfigPath(), { ...home(), extends: "base.json" });
    const before = effectiveThroughExtends();

    const { notes, written } = await statusThenApply();

    expect(written.connections).toEqual({
      shared: { endpoint: "http://shared.example.test/v1", models: { fast: "s" } },
    });
    expect(effective()).toEqual(before);
    expect(notes.join("\n")).toContain("connections shared: defined only by the extends base until now");
  });

  test("a base in a bundle (bundle//path) is inlined", async () => {
    writeJson(path.join(storage.stashDir, "shared", "config.json"), {
      configVersion: "0.9.0",
      output: { format: "yaml" },
    });
    writeJson(getConfigPath(), { ...home(), extends: "primary//shared/config.json" });
    const before = effectiveThroughExtends();

    const { written } = await statusThenApply();

    expect(written.extends).toBeUndefined();
    expect(written.output).toEqual({ format: "yaml" });
    expect(effective()).toEqual(before);
  });

  test("a cycle fails the step as it fails every read, and nothing is written", async () => {
    writeJson(path.join(configDir(), "a.json"), { configVersion: "0.9.0", extends: "./config.json" });
    writeJson(getConfigPath(), { ...home(), extends: "./a.json" });
    const original = fileText();

    const plan = await runMigration({ apply: true });

    expect(plan.failedSteps?.find((failed) => failed.step === "configFile")?.error).toContain("cycle");
    expect(fileText()).toBe(original);
  });
});

describe("AKM_BUNDLE_DIR", () => {
  /** What a read resolves the bundles to: the working bundle, then each configured one, in search order. */
  async function sources(env: Dict): Promise<unknown> {
    return withEnv(env as Record<string, string | undefined>, () => {
      resetConfigCache();
      const resolved = resolveSourceEntries();
      return {
        stashDir: resolveStashDir(),
        order: resolved.map((source) => ({ path: source.path, writable: source.writable })),
        working: { bundleId: resolved[0]?.bundleId, isDefault: resolved[0]?.isDefault },
      };
    });
  }

  function otherBundles(): Dict {
    const a = path.join(storage.root, "a");
    const b = path.join(storage.root, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    return { a: { path: a }, b: { path: b } };
  }

  test("a directory no bundle is at is registered, made the default and searched first, the previous default second", async () => {
    writeJson(getConfigPath(), { configVersion: "0.9.0", defaultBundle: "b", bundles: otherBundles() });
    const before = await sources({ AKM_BUNDLE_DIR: storage.stashDir });

    const { notes, written } = await statusThenApply();

    expect(written.defaultBundle).toBe("stash");
    expect(Object.keys(written.bundles as Dict)).toEqual(["stash", "b", "a"]);
    expect((written.bundles as Dict).stash).toEqual({ path: storage.stashDir, writable: true });
    expect(await sources({ AKM_BUNDLE_DIR: undefined })).toEqual(before);
    expect(await sources({ AKM_BUNDLE_DIR: storage.stashDir })).toEqual(before);
    const said = notes.join("\n");
    expect(said).toContain(`AKM_BUNDLE_DIR names ${storage.stashDir}: registered as bundle "stash"`);
    expect(said).toContain("Unset AKM_BUNDLE_DIR");
  });

  test("a bundle already configured at the directory becomes the default; no second entry is made", async () => {
    writeJson(getConfigPath(), {
      configVersion: "0.9.0",
      defaultBundle: "a",
      bundles: { ...otherBundles(), mine: { path: storage.stashDir, writable: true } },
    });
    const before = await sources({ AKM_BUNDLE_DIR: storage.stashDir });

    const { written } = await statusThenApply();

    expect(written.defaultBundle).toBe("mine");
    expect(Object.keys(written.bundles as Dict)).toEqual(["mine", "a", "b"]);
    expect(await sources({ AKM_BUNDLE_DIR: undefined })).toEqual(before);
  });

  test("a config whose default bundle is already at the directory, under another spelling, is left as it is; the note still says to unset it", async () => {
    const alias = path.join(storage.root, "stash-alias");
    fs.symlinkSync(storage.stashDir, alias, "dir");
    writeJson(getConfigPath(), home());
    const original = fileText();

    const plan = await withEnv({ AKM_BUNDLE_DIR: alias }, () => runMigration({ apply: true }));

    expect(plan.configFile).toMatchObject({ changed: false, applied: false });
    expect(fileText()).toBe(original);
    expect(plan.configFile?.notes?.join("\n")).toContain('the defaultBundle "primary". Unset AKM_BUNDLE_DIR');
  });

  test("a directory that does not exist is not carried", async () => {
    writeJson(getConfigPath(), home());
    const original = fileText();
    const missing = path.join(storage.root, "missing");

    const plan = await withEnv({ AKM_BUNDLE_DIR: missing }, () => runMigration({ apply: false }));

    expect(plan.configFile).toMatchObject({ changed: false });
    expect(fileText()).toBe(original);
    expect(plan.configFile?.notes?.join("\n")).toContain(`${missing}, which is not a directory; nothing is carried`);
  });
});

describe("secret://", () => {
  test("a secret:// value is rewritten as the ${ref} every read takes it as", async () => {
    writeJson(getConfigPath(), {
      ...home(),
      bundles: {
        ...(home().bundles as Dict),
        team: { git: "https://git.example.test/team/repo.git", credential: "secret://team//secrets/gitea" },
        other: { git: "https://git.example.test/other/repo.git", credential: "secret://other-key" },
      },
    });
    const before = effective();

    const { written } = await statusThenApply();

    expect(JSON.stringify(written)).not.toContain("secret://");
    const bundles = written.bundles as Record<string, Dict>;
    expect(bundles.team?.credential).toBe(["$", "{team//secrets/gitea}"].join(""));
    expect(bundles.other?.credential).toBe(["$", "{secrets/other-key}"].join(""));
    expect(effective()).toEqual(before);
  });
});
