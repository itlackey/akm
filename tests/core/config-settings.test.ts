// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The settings a host can offer, read from the config schema. */

import { describe, expect, test } from "bun:test";
import { configSettings, settingAt } from "../../src/core/config/config-settings";

const settings = new Map(configSettings().map((setting) => [setting.key, setting]));
const kinds = (...keys: string[]) => keys.map((key) => settings.get(key)?.kind);

describe("configSettings", () => {
  test("says what each setting takes", () => {
    expect(kinds("feedback.requireReason", "archiveRetentionDays", "embedding.model")).toEqual([
      "boolean",
      "number",
      "text",
    ]);
    expect(kinds("search.defaultExcludeTypes", "scheduler.enabled", "registries", "plugins")).toEqual([
      "list",
      "list",
      "json",
      "json",
    ]);
    expect(settings.get("upgrade.channel")).toMatchObject({ kind: "choice", choices: ["latest", "next"] });
  });

  test("says what a setting names", () => {
    expect(settings.get("defaultBundle")).toMatchObject({ kind: "text", names: "bundle" });
    expect(settings.get("improve.processes.reflect.connection")).toMatchObject({ names: "connection" });
    expect(settings.get("improve.harness")).toMatchObject({ names: "harness" });
    expect(settings.get("rules")).toMatchObject({ kind: "list", names: "rule" });
    expect(settings.get("embedding.queryTemplate")).toMatchObject({ kind: "text", lines: true });
  });

  test("leaves out the deprecated ones, the version, and what is under a name a person chose", () => {
    for (const key of [
      "extends",
      "workflow.maxConcurrency",
      "improve.stateGc.collect",
      "improve.qualityGate.model",
      "configVersion",
    ])
      expect(settings.has(key)).toBe(false);
    expect([...settings.keys()].filter((key) => /^(bundles|connections|harnesses|projects)/.test(key))).toEqual([]);
  });

  test("every setting says what it does", () => {
    expect([...settings.values()].filter((setting) => !setting.description).map((setting) => setting.key)).toEqual([]);
  });
});

describe("settingAt", () => {
  test("finds a setting under a name, a deprecated one, and a plugin's own", () => {
    const at = (key: string) => settingAt(key.split("."), {});
    expect(at("harnesses.work.platform")?.choices).toContain("opencode");
    expect(at("bundles.team.writable")?.kind).toBe("boolean");
    expect(at("extends")?.kind).toBe("text");
    expect(at("plugins.redact.pii")).toEqual({ key: "plugins.redact.pii", kind: "text" });
  });

  test("tells a section from an entry under a name", () => {
    expect(settingAt(["upgrade"], {})).toBeUndefined();
    expect(settingAt(["improve", "processes", "reflect"], {})).toBeUndefined();
    expect(settingAt(["harnesses", "claude"], {})?.kind).toBe("json");
  });

  test("finds none at a key akm does not know, nor for the version", () => {
    expect(settingAt(["nothing"], {})).toBeUndefined();
    expect(settingAt(["configVersion"], {})).toBeUndefined();
  });
});
