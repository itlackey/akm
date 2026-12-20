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
import { resolveImprovePlan } from "../../../src/commands/improve/improve-strategies";
import { resolveStashDir } from "../../../src/core/common";
import { loadConfig, resetConfigCache } from "../../../src/core/config/config";
import { getConfigPath } from "../../../src/core/paths";
import { _resetWarnOnceForTests, _setWarnSinkForTests } from "../../../src/core/warn";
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
async function statusThenApply() {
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
  expect(applied.configFile?.keys).toEqual(status.configFile?.keys);
  return { keys: status.configFile?.keys, notes: [...(applied.configFile?.notes ?? [])], written: readConfig() };
}

function readWithWarnings() {
  const warnings: string[] = [];
  _resetWarnOnceForTests();
  _setWarnSinkForTests((level, args) => {
    if (level === "warn") warnings.push(args.map(String).join(" "));
  });
  try {
    resetConfigCache();
    return { config: loadConfig(), warnings };
  } finally {
    _setWarnSinkForTests(undefined);
    _resetWarnOnceForTests();
  }
}

function resolveLearning(config: ReturnType<typeof loadConfig>) {
  const strategies = Object.keys(config.improve?.strategies ?? {}).map((name) => {
    const { limit, processes, ...strategy } = resolveImprovePlan(name, config).strategy.config;
    return {
      name,
      ...strategy,
      processes: {
        ...processes,
        extract: { ...processes?.extract, minNewSessions: processes?.extract?.minNewSessions ?? 0 },
      },
      limit: processes?.reflect?.limit ?? limit,
    };
  });
  return { strategies, qualityGate: config.improve?.qualityGate };
}

describe("learning keys that 0.11 removes", () => {
  test("merges the aliases after extends, preserves effective limits and drops unused fields under backup", async () => {
    writeJson(path.join(configDir(), "base.json"), {
      ...home(),
      improve: { strategies: { mine: { processes: { reflect: { enabled: false, limit: 4 } } } } },
    });
    writeJson(getConfigPath(), {
      ...home(),
      extends: "base.json",
      connections: { default: { endpoint: "https://example.test/v1", models: { "*": "test-model" } } },
      improve: {
        qualityGate: { model: "old", timeoutMs: 123 },
        stateGc: { collect: false },
        strategies: {
          mine: { limit: 7 },
          custom: { limit: 9, description: "Custom strategy" },
          consolidate: { limit: 10 },
        },
      },
      experimental: {
        improveAutonomy: true,
        learning: {
          qualityGate: { model: "new" },
          strategies: {
            mine: { processes: { reflect: { enabled: true }, extract: { minNewSessions: 0, maxSessionsPerRun: 3 } } },
            modern: { limit: 11, processes: { reflect: { limit: 3, enabled: false } } },
          },
        },
      },
      setup: { unused: true },
      registries: [{ url: "https://example.test/index.json", options: { unused: true } }],
    });
    const before = resolveLearning(readWithWarnings().config);

    const { keys, notes, written } = await statusThenApply();

    expect(keys).toEqual(
      expect.arrayContaining([
        "improve.strategies",
        "improve.qualityGate",
        "improve.stateGc.collect",
        "experimental.learning.strategies.mine.limit",
        "experimental.learning.strategies.custom.limit",
        "experimental.learning.strategies.consolidate.limit",
        "experimental.learning.strategies.modern.limit",
        "experimental.learning.strategies.mine.processes.extract.minNewSessions",
        "setup",
        "registries.0.options",
      ]),
    );
    expect(notes.join("\n")).toContain("experimental.learning.qualityGate.model takes precedence");
    expect(notes.join("\n")).toContain(
      "experimental.learning.strategies.mine.processes.reflect.enabled takes precedence",
    );
    expect(notes.join("\n")).toContain("dropped 9 because inherited processes.reflect.limit (25) takes precedence");
    expect(notes.join("\n")).toContain("dropped 11 because processes.reflect.limit (3) takes precedence");
    expect(written).toMatchObject({
      configVersion: "0.9.0",
      experimental: {
        improveAutonomy: true,
        learning: {
          qualityGate: { model: "new", timeoutMs: 123 },
          strategies: {
            mine: { processes: { reflect: { enabled: true, limit: 4 }, extract: { maxSessionsPerRun: 3 } } },
            custom: { description: "Custom strategy" },
            modern: { processes: { reflect: { limit: 3, enabled: false } } },
          },
        },
      },
      registries: [{ url: "https://example.test/index.json" }],
    });
    expect(written.setup).toBeUndefined();
    expect(written.improve).toBeUndefined();
    const after = readWithWarnings();
    expect(before.strategies.map(({ name, limit }) => [name, limit])).toEqual([
      ["mine", 4],
      ["custom", 25],
      ["consolidate", 25],
      ["modern", 3],
    ]);
    expect(resolveLearning(after.config)).toEqual(before);
    expect(after.warnings.filter((line) => line.includes("removed in 0.11"))).toEqual([]);
  });

  test("keeps nondefault settings effective and reports each for manual removal on a no-op apply", async () => {
    writeJson(getConfigPath(), {
      ...home(),
      improve: { stateGc: { collect: true } },
      experimental: {
        learning: {
          strategies: {
            mine: {
              processes: {
                consolidate: { limit: 8 },
                extract: { minNewSessions: 3 },
              },
            },
          },
        },
      },
    });
    const before = fileText();
    for (const apply of [false, true]) {
      const result = (await runMigration({ apply })).configFile;
      expect(result).toMatchObject({ changed: false, applied: false, keys: [] });
      expect(result?.notes?.filter((note) => note.includes("remove by hand"))).toHaveLength(3);
      for (const key of ["improve.stateGc.collect", "consolidate.limit", "extract.minNewSessions"]) {
        expect(result?.notes?.find((note) => note.includes(key))).toContain("remove by hand");
      }
      expect(result?.backupPath).toBeUndefined();
      expect(fileText()).toBe(before);
    }
    const { warnings } = readWithWarnings();
    expect(warnings.filter((line) => line.includes("removed in 0.11"))).toHaveLength(3);
  });

  test("persists a legacy process's hoisted quality gate at the experimental path", async () => {
    writeJson(getConfigPath(), {
      ...home(),
      connections: { default: { endpoint: "https://example.test/v1", models: { "*": "test-model" } } },
      improve: { strategies: { mine: { processes: { reflect: { qualityGate: { model: "old" } } } } } },
    });
    const before = resolveLearning(readWithWarnings().config);

    const { keys, written } = await statusThenApply();

    expect(keys).toContain("improve.qualityGate");
    expect(written.improve).toBeUndefined();
    expect(written.experimental).toMatchObject({ learning: { qualityGate: { model: "old" } } });
    expect(resolveLearning(readWithWarnings().config)).toEqual(before);
  });
});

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
