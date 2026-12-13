import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { loadUserConfig, normalizeConfigFile, resetConfigCache } from "../../src/core/config/config";
import { getConfigPath } from "../../src/core/paths";
import { _resetWarnOnceForTests, _setWarnSinkForTests } from "../../src/core/warn";
import { type Cleanup, sandboxXdgConfigHome } from "../_helpers/sandbox";

// Tests for loading the retired `index` config block.

let envCleanup: Cleanup = () => {};

beforeEach(() => {
  const cfgResult = sandboxXdgConfigHome();
  envCleanup = cfgResult.cleanup;
  resetConfigCache();
});

afterEach(() => {
  envCleanup();
  envCleanup = () => {};
  resetConfigCache();
});

function writeUserConfig(raw: object): void {
  const configPath = getConfigPath();
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(raw, null, 2));
}

const SAMPLE_LLM = {
  endpoint: "http://localhost:11434/v1/chat/completions",
  models: { fast: "llama3.2" },
};

describe("config loader: `index` block parsing", () => {
  test("loads valid index-wide and per-pass connection selectors", () => {
    writeUserConfig({
      configVersion: "0.9.0",
      connections: {
        primary: { ...SAMPLE_LLM },
        secondary: { ...SAMPLE_LLM, models: { fast: "secondary-model" } },
      },
      index: {
        connection: "primary",
        enrichment: { enabled: false },
        memory: { connection: "secondary" },
      },
    });
    const config = loadUserConfig();
    expect(config.index?.connection).toBe("primary");
    expect((config.index?.enrichment as Record<string, unknown> | undefined)?.enabled).toBe(false);
    expect(config.index?.memory?.connection).toBe("secondary");
  });

  test("per-pass inline connection settings load like any unknown key: warned once with the dotted path, kept on disk, dropped by migrate apply", () => {
    const retired = ["endpoint", "provider", "apiKey", "baseUrl", "temperature", "maxTokens", "capabilities"];
    writeUserConfig({
      configVersion: "0.9.0",
      index: { enrichment: { model: "other-model", ...Object.fromEntries(retired.map((key) => [key, "anything"])) } },
    });
    const warnings: string[] = [];
    _setWarnSinkForTests((level, args) => {
      if (level === "warn") warnings.push(args.map(String).join(" "));
    });
    try {
      const config = loadUserConfig();
      expect((config.index?.enrichment as Record<string, unknown> | undefined)?.model).toBe("other-model");
      for (const key of retired) {
        const named = warnings.filter((w) => w.includes(`Unknown config key "index.enrichment.${key}"`));
        expect(named, key).toHaveLength(1);
      }
    } finally {
      _setWarnSinkForTests(undefined);
    }

    // Kept on disk until an explicit `akm migrate apply`.
    const onDisk = () => JSON.parse(fs.readFileSync(getConfigPath(), "utf8")).index.enrichment;
    expect(onDisk().endpoint).toBe("anything");
    expect(normalizeConfigFile(getConfigPath(), { apply: true }).applied).toBe(true);
    expect(onDisk()).toEqual({ model: "other-model" });
  });

  test("rejects a retired boolean llm selector under a pass", () => {
    writeUserConfig({
      configVersion: "0.9.0",
      index: { enrichment: { llm: false } },
    });
    expect(() => loadUserConfig()).toThrow(/typed invocation|object/i);
  });

  test("keeps an unknown key under a pass entry and names it once instead of failing config load", () => {
    writeUserConfig({
      configVersion: "0.9.0",
      index: { enrichment: { enabled: true, foo: true } },
    });
    resetConfigCache();
    _resetWarnOnceForTests();
    const warnings: string[] = [];
    _setWarnSinkForTests((level, args) => {
      if (level === "warn") warnings.push(args.map(String).join(" "));
    });
    try {
      const config = loadUserConfig();
      expect((config.index?.enrichment as Record<string, unknown> | undefined)?.enabled).toBe(true);
      expect((config.index?.enrichment as Record<string, unknown> | undefined)?.foo).toBe(true);
      expect(warnings.filter((w) => w.includes("index.enrichment.foo"))).toHaveLength(1);
    } finally {
      _setWarnSinkForTests(undefined);
    }
  });

  test("rejects array-shaped `index` block", () => {
    writeUserConfig({
      configVersion: "0.9.0",
      // biome-ignore lint/suspicious/noExplicitAny: testing invalid runtime input
      index: [{ llm: false }] as any,
    });
    expect(() => loadUserConfig()).toThrow(/expected an object keyed by pass name/);
  });

  test("rejects non-object pass entry", () => {
    writeUserConfig({
      configVersion: "0.9.0",
      index: { enrichment: false },
    });
    expect(() => loadUserConfig()).toThrow(/expected an object like/);
  });

  test("missing `index` block is fine", () => {
    writeUserConfig({ configVersion: "0.9.0" });
    const config = loadUserConfig();
    expect(config.index).toBeUndefined();
  });
});
