import { describe, expect, test } from "bun:test";
import { getConfigValue, listConfig, setConfigValue, unsetConfigValue } from "../src/commands/config";
import type { AkmConfig } from "../src/core/config/config";
import { resolveTarget } from "../src/integrations/agent/resolution";

describe("config CLI helpers", () => {
  test("listConfig omits unconfigured embedding, connections and harnesses", () => {
    const config = listConfig({ configVersion: "0.9.0", semanticSearchMode: "auto" });
    expect(config.embedding).toBeUndefined();
    expect(config.connections).toBeUndefined();
    expect(config.harnesses).toBeUndefined();
    expect(config.output).toEqual({ format: "json", detail: "brief" });
  });

  // R-063 #5: these used to go through `parseConfigValue`, a compatibility
  // shim (removed — dead code, zero production callers) that just called
  // `setConfigValue` against a sentinel base and diffed out the touched
  // top-level keys. `setConfigValue` is the live implementation backing
  // `akm config set`, so these now call it directly and read back the
  // touched sub-path — same coverage of the config-walker validation rules,
  // no shim in between.
  test("setConfigValue supports output config keys", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(setConfigValue(base, "output.format", "yaml").output).toEqual({ format: "yaml" });
    expect(setConfigValue(base, "output.detail", "full").output).toEqual({ detail: "full" });
  });

  test("setConfigValue supports embedding JSON with dimensions", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(
      setConfigValue(
        base,
        "embedding",
        '{"endpoint":"https://api.openai.com/v1/embeddings","model":"text-embedding-3-small","dimension":384}',
      ).embedding,
    ).toEqual({
      endpoint: "https://api.openai.com/v1/embeddings",
      model: "text-embedding-3-small",
      dimension: 384,
    });
  });

  test("setConfigValue supports a connection JSON with request fields and per-model settings", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const connection = {
      endpoint: "https://api.openai.com/v1",
      models: { fast: "gpt-4o-mini", reasoning: { model: "gpt-5", reasoning_effort: "high" } },
      temperature: 0.6,
      max_tokens: 300,
    };
    expect(setConfigValue(base, "connections.fast", JSON.stringify(connection)).connections).toEqual({
      fast: connection,
    });
  });

  test("setConfigValue rejects a connection JSON with no endpoint", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() => setConfigValue(base, "connections.fast", '{"models":{"fast":"m"}}')).toThrow(/endpoint/);
  });

  test("setConfigValue takes a model alias as a name or as a JSON entry", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const named = setConfigValue(base, "connections.lab.models.fast", "qwen3-8b");
    expect(named.connections?.lab?.models).toEqual({ fast: "qwen3-8b" });
    const entry = setConfigValue(base, "connections.lab.models.reasoning", '{"model":"glm-5","top_p":0.9}');
    expect(entry.connections?.lab?.models).toEqual({ reasoning: { model: "glm-5", top_p: 0.9 } });
  });

  test("setConfigValue stores a request field on a connection as written", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const updated = setConfigValue(base, "connections.lab.chat_template_kwargs", '{"enable_thinking":false}');
    expect(updated.connections?.lab?.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  test("setConfigValue refuses the retired key sources", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() =>
      setConfigValue(base, "sources", '[{"type":"website","url":"https://example.com","writable":true}]'),
    ).toThrow("Unknown config key: sources");
  });

  test("setConfigValue rejects writable non-filesystem bundles through config CLI", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() =>
      setConfigValue(base, "bundles", '{"w":{"website":{"url":"https://example.com"},"writable":true}}'),
    ).toThrow("writable: true is only supported on path, git and location bundle sources");
  });

  test("setConfigValue takes a location bundle, which names the adapter that reads it", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const keyring = { location: "akm", adapter: "secret-tool" };
    expect(setConfigValue(base, "bundles", JSON.stringify({ keyring })).bundles?.keyring).toEqual(keyring);
    expect(() => setConfigValue(base, "bundles", '{"k":{"location":"akm"}}')).toThrow(
      "a location bundle names the adapter that reads it, in `adapter`",
    );
    expect(() => setConfigValue(base, "bundles", '{"k":{"location":"akm","path":"/tmp/k"}}')).toThrow(
      "a bundle entry must carry exactly one source descriptor; got path, location",
    );
  });

  test("setConfigValue refuses an adapter id akm does not have, as it is typed", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const bundle = { path: "/tmp/docs", adapter: "agent-skills" };
    const withDocs = setConfigValue(base, "bundles", JSON.stringify({ docs: bundle }));
    expect(setConfigValue(withDocs, "bundles.docs.adapter", "okf").bundles?.docs?.adapter).toBe("okf");
    expect(() => setConfigValue(withDocs, "bundles.docs.adapter", "agent_skills")).toThrow(
      /Bundle "docs" names adapter "agent_skills", which akm does not have\. Expected one of: .*\bagent-skills\b/,
    );
    expect(() => setConfigValue(base, "bundles", JSON.stringify({ docs: { ...bundle, adapter: "x" } }))).toThrow(
      /names adapter "x"/,
    );
  });

  test("setConfigValue refuses a bundles.<name>.components path and names the keys that replace it", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const withDocs = setConfigValue(base, "bundles", JSON.stringify({ docs: { path: "/tmp/docs" } }));
    expect(() => setConfigValue(withDocs, "bundles.docs.components.main.adapter", "okf")).toThrow(
      /bundles\.docs\.adapter, bundles\.docs\.root or bundles\.docs\.writable/,
    );
  });

  test("setConfigValue rejects a writable website or npm bundle", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() =>
      setConfigValue(base, "bundles", '{"web":{"website":{"url":"https://example.com"},"writable":true}}'),
    ).toThrow("writable: true is only supported on path, git and location bundle sources");
    expect(() => setConfigValue(base, "bundles", '{"pkg":{"npm":"example-package","writable":true}}')).toThrow(
      "writable: true is only supported on path, git and location bundle sources",
    );
  });

  test("setConfigValue takes root only on a path or git bundle", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() => setConfigValue(base, "bundles", '{"pkg":{"npm":"example-package","root":"docs"}}')).toThrow(
      "root is only supported on path and git bundle sources",
    );
  });

  test("setConfigValue sets embedding via JSON", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const updated = setConfigValue(
      base,
      "embedding",
      '{"endpoint":"http://localhost:11434/v1/embeddings","model":"nomic-embed-text"}',
    );
    expect(updated.embedding).toEqual({
      endpoint: "http://localhost:11434/v1/embeddings",
      model: "nomic-embed-text",
    });
  });

  test("setConfigValue sets a harness via JSON", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const updated = setConfigValue(base, "harnesses.claude-work", '{"platform":"claude","bin":"/opt/claude"}');
    expect(updated.harnesses?.["claude-work"]).toEqual({ platform: "claude", bin: "/opt/claude" });
  });

  test("getConfigValue returns null for unconfigured embedding/connection", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(getConfigValue(base, "embedding")).toBeNull();
    expect(getConfigValue(base, "connections.default")).toBeNull();
  });

  test("getConfigValue returns configured embedding/connection objects", () => {
    const llm = {
      endpoint: "http://localhost:11434/v1",
      models: { fast: "llama3.2" },
      temperature: 0.3,
    };
    const base: AkmConfig = {
      configVersion: "0.9.0",
      semanticSearchMode: "auto",
      embedding: {
        endpoint: "https://api.openai.com/v1/embeddings",
        model: "text-embedding-3-small",
      },
      connections: { default: llm },
    };
    expect(getConfigValue(base, "embedding")).toEqual(base.embedding);
    expect(getConfigValue(base, "connections.default")).toEqual(llm);
  });

  test("unsetConfigValue clears embedding and a connection", () => {
    const base: AkmConfig = {
      configVersion: "0.9.0",
      semanticSearchMode: "auto",
      embedding: {
        endpoint: "https://api.openai.com/v1/embeddings",
        model: "text-embedding-3-small",
      },
      connections: { default: { endpoint: "http://localhost:11434/v1", models: { fast: "llama3.2" } } },
    };
    const noEmbed = unsetConfigValue(base, "embedding");
    expect(noEmbed.embedding).toBeUndefined();

    const noLlm = unsetConfigValue(base, "connections.default");
    expect(noLlm.connections?.default).toBeUndefined();
  });

  test("unsetConfigValue leaves a parent object in place when its last key goes: {} is how a harness is enabled", () => {
    const base: AkmConfig = {
      configVersion: "0.9.0",
      semanticSearchMode: "auto",
      harnesses: { opencode: { modelWork: false } },
    };
    const unset = unsetConfigValue(base, "harnesses.opencode.modelWork");
    expect(unset.harnesses).toEqual({ opencode: {} });
    const target = resolveTarget({ config: unset, layers: [] });
    expect(target.kind).toBe("harness");
    expect(target.name).toBe("opencode");
  });

  test("setConfigValue merges output format and detail", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const withFormat = setConfigValue(base, "output.format", "text");
    const withDetail = setConfigValue(withFormat, "output.detail", "full");

    expect(withDetail.output).toEqual({ format: "text", detail: "full" });
  });

  test("getConfigValue reads output keys", () => {
    const base: AkmConfig = {
      configVersion: "0.9.0",
      semanticSearchMode: "auto",
      output: { format: "yaml", detail: "normal" },
    };
    expect(getConfigValue(base, "output.format")).toBe("yaml");
    expect(getConfigValue(base, "output.detail")).toBe("normal");
  });

  test("unsetConfigValue clears individual output keys", () => {
    const base: AkmConfig = {
      configVersion: "0.9.0",
      semanticSearchMode: "auto",
      output: { format: "yaml", detail: "normal" },
    };
    expect(unsetConfigValue(base, "output.format").output).toEqual({ detail: "normal" });
    expect(unsetConfigValue(base, "output.detail").output).toEqual({ format: "yaml" });
  });

  test("setConfigValue accepts previously hand-listed sub-keys now that the schema is the source of truth (#455)", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const withProvider = setConfigValue(base, "embedding.provider", "ollama");
    expect(withProvider.embedding?.provider).toBe("ollama");
    const withTimeout = setConfigValue(base, "connections.local.timeoutMs", "5000");
    expect(withTimeout.connections?.local?.timeoutMs).toBe(5000);
  });

  test.each(["connections.local.probeTimeoutMs", "experimental.connectionProbeTimeoutMs"])(
    "%s accepts only bounded positive integer milliseconds",
    (key) => {
      const base: AkmConfig = { semanticSearchMode: "auto" };
      expect(getConfigValue(setConfigValue(base, key, "20000"), key)).toBe(20000);
      for (const invalid of ["0", "-1", "1.5", "null", "2147483648"]) {
        expect(() => setConfigValue(base, key, invalid)).toThrow();
      }
    },
  );

  test("setConfigValue refuses a key not in the schema, as config get and unset do (B10-46)", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() => setConfigValue(base, "totally.unknown.path", "x")).toThrow("Unknown config key: totally.unknown.path");
    expect(() => getConfigValue(base, "totally.unknown.path")).toThrow("Unknown config key");
    expect(() => unsetConfigValue(base, "totally.unknown.path")).toThrow("Unknown config key");
  });

  test("unsetConfigValue removes a key the file holds but the schema does not know, so an older akm's key can be cleaned up (B10-46)", () => {
    const written = { configVersion: "0.9.0", semanticSearchMode: "auto", fooBar: 1 } as unknown as AkmConfig;
    const cleaned = unsetConfigValue(written, "fooBar") as unknown as Record<string, unknown>;
    expect("fooBar" in cleaned).toBe(false);
    expect(cleaned.semanticSearchMode).toBe("auto");
  });

  test("a key inside a value akm does not define is read, set and unset like any other key", () => {
    const base = {
      configVersion: "0.9.0",
      plugins: { curateLimit: 8, redact: { highEntropy: true } },
      connections: {
        lab: {
          endpoint: "http://localhost:1/v1",
          chat_template_kwargs: { enable_thinking: false },
          models: { fast: { model: "qwen3-8b", reasoning: { effort: "low" } } },
        },
      },
      improve: { processes: { reflect: { llm: { extraParams: { top: { k: 1 } } } } } },
    } as unknown as AkmConfig;
    const plugins = (config: AkmConfig) => (config as unknown as { plugins: unknown }).plugins;

    // A plugin setting below the first level (`plugins.redact.pii`): the plugins define it, not akm.
    const set = setConfigValue(base, "plugins.redact.pii", "true");
    expect(plugins(set)).toEqual({ curateLimit: 8, redact: { highEntropy: true, pii: true } });
    expect(getConfigValue(set, "plugins.redact.pii")).toBe(true);
    expect(plugins(unsetConfigValue(set, "plugins.redact.pii"))).toEqual({
      curateLimit: 8,
      redact: { highEntropy: true },
    });
    expect(plugins(unsetConfigValue(base, "plugins.redact.pii"))).toEqual(plugins(base));

    // The same below a connection's request field, a model's, and an extraParams entry: the endpoint defines those.
    const kwargs = setConfigValue(base, "connections.lab.chat_template_kwargs.enable_thinking", "true");
    expect(kwargs.connections?.lab?.chat_template_kwargs).toEqual({ enable_thinking: true });
    expect(getConfigValue(base, "connections.lab.models.fast.reasoning.effort")).toBe("low");
    expect(getConfigValue(base, "improve.processes.reflect.llm.extraParams.top.k")).toBe(1);

    // Below a value akm does define, a key is still unknown.
    expect(() => setConfigValue(base, "connections.lab.endpoint.host", "x")).toThrow("Unknown config key");
    expect(() => getConfigValue(base, "output.format.x")).toThrow("Unknown config key");
  });

  test("a list is set whole: an index into one is not a key, inside a value akm does not define either", () => {
    const base = { configVersion: "0.9.0", plugins: { skip: ["a", "b"] } } as unknown as AkmConfig;
    // Without this the list would be replaced by `{ "0": "c" }`.
    expect(() => setConfigValue(base, "plugins.skip.0", "c")).toThrow("Unknown config key: plugins.skip.0");
    expect(() => getConfigValue(base, "plugins.skip.0")).toThrow("Unknown config key");
    expect(() => getConfigValue(base, "plugins.skip.length")).toThrow("Unknown config key");
    expect(() => unsetConfigValue(base, "plugins.skip.0")).toThrow("Unknown config key");
    const set = setConfigValue(base, "plugins.skip", '["c"]') as unknown as { plugins: unknown };
    expect(set.plugins).toEqual({ skip: ["c"] });
    // A key below a number or a string is the owner asking for an object there, as for any key that takes one.
    const below = setConfigValue(set as unknown as AkmConfig, "plugins.limit", "8");
    expect((setConfigValue(below, "plugins.limit.max", "9") as unknown as { plugins: unknown }).plugins).toEqual({
      skip: ["c"],
      limit: { max: 9 },
    });
  });

  test("a key named after a built-in object property is an unknown key, not a crash or a file akm cannot load", () => {
    const base = { configVersion: "0.9.0", plugins: { curateLimit: 8 } } as unknown as AkmConfig;
    // `toString` was read off Object.prototype as if it were a schema; the reader refuses a file with `constructor`,
    // `__proto__` or `prototype` as a key, wherever in the key it is.
    for (const key of [
      "toString",
      "output.toString",
      "plugins.constructor",
      "plugins.constructor.x",
      "plugins.__proto__",
      "plugins.prototype",
      "plugins.redact.prototype.x",
      "connections.valueOf",
    ]) {
      expect(() => setConfigValue(base, key, "1")).toThrow(`Unknown config key: ${key}`);
      expect(() => getConfigValue(base, key)).toThrow(`Unknown config key: ${key}`);
      expect(() => unsetConfigValue(base, key)).toThrow(`Unknown config key: ${key}`);
    }
  });

  test("an empty value or null never deletes a key, and an empty value is never read as 0 or null", () => {
    const base = {
      configVersion: "0.9.0",
      connections: { lab: { endpoint: "http://localhost:1/v1" } },
      plugins: { curateLimit: 8 },
      registries: [{ url: "https://example.test/index.json" }],
      projects: { site: { paths: ["/srv/site"] } },
    } as unknown as AkmConfig;
    // `config unset` is the only deletion: neither "" (an unset shell variable) nor "null" removes a section.
    for (const key of ["connections", "plugins", "registries", "projects", "projects.site.paths"]) {
      expect(() => setConfigValue(base, key, "")).toThrow(`Invalid JSON for ${key}`);
      expect(() => setConfigValue(base, key, "null")).toThrow(`Invalid value for ${key}`);
    }
    // A value akm does not define is written as given: an empty string and `null` are values there.
    const plugins = (config: AkmConfig) => (config as unknown as { plugins: unknown }).plugins;
    expect(plugins(setConfigValue(base, "plugins.curateLimit", ""))).toEqual({ curateLimit: "" });
    expect(plugins(setConfigValue(base, "plugins.curateLimit", "null"))).toEqual({ curateLimit: null });
    // A number key takes a number: "" is not 0 (`archiveRetentionDays: 0` stops proposals from ever expiring).
    for (const blank of ["", " "]) {
      expect(() => setConfigValue(base, "archiveRetentionDays", blank)).toThrow("expected a number");
      // A nullable key takes the word `null` (`timeoutMs: null` runs unbounded), not an empty value.
      expect(() => setConfigValue(base, "connections.lab.timeoutMs", blank)).toThrow(
        `Invalid value for connections.lab.timeoutMs: expected a number, got "${blank}".`,
      );
    }
    // A refusal names the key once, and says why in words (not as the schema library's JSON).
    const refusal = (key: string, value: string) => {
      try {
        setConfigValue(base, key, value);
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(refusal("connections.lab.timeoutMs", "abc")).toBe(
      'Invalid value for connections.lab.timeoutMs: expected a number, got "abc".',
    );
    expect(refusal("connections.lab.timeoutMs", "0")).toBe(
      "Invalid value for connections.lab.timeoutMs:\n  - connections.lab.timeoutMs: Too small: expected number to be >0",
    );
    // Every reason is given, and for a key that takes true, false or an object, the object's reason for an object.
    expect(refusal("projects.site.from", "")).toContain("\n  - projects.site.from: expected a non-empty string");
    expect(refusal("improve.strategies.mine.processes.triage.judgment", '{"enabled":"yes"}')).toContain(
      "\n  - improve.strategies.mine.processes.triage.judgment.enabled: ",
    );
    expect(setConfigValue(base, "connections.lab.timeoutMs", "null").connections?.lab?.timeoutMs).toBeNull();
    expect(setConfigValue(base, "archiveRetentionDays", "0").archiveRetentionDays).toBe(0);
  });

  test("setConfigValue rejects non-integer embedding dimension in JSON", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() =>
      setConfigValue(
        base,
        "embedding",
        '{"endpoint":"https://api.openai.com/v1/embeddings","model":"text-embedding-3-small","dimension":384.5}',
      ),
    ).toThrow(/expected int, received number/);
  });

  test("setConfigValue accepts an embedding dimension above 4096 (the vec-table cap is gone)", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const updated = setConfigValue(
      base,
      "embedding",
      '{"endpoint":"https://api.openai.com/v1/embeddings","model":"m","dimension":8192}',
    );
    expect(updated.embedding?.dimension).toBe(8192);
  });

  test("setConfigValue rejects invalid output values", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() => setConfigValue(base, "output.format", "xml")).toThrow(/expected one of "json"\|"yaml"\|"text"/);
    expect(() => setConfigValue(base, "output.detail", "max")).toThrow(/expected one of "brief"\|"normal"\|"full"/);
  });

  test("setConfigValue rejects retired boolean semanticSearchMode value 'true'", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() => setConfigValue(base, "semanticSearchMode", "true")).toThrow(/Invalid value for semanticSearchMode/);
  });

  test("setConfigValue rejects retired boolean semanticSearchMode value 'false'", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() => setConfigValue(base, "semanticSearchMode", "false")).toThrow(/Invalid value for semanticSearchMode/);
  });

  test("setConfigValue accepts 'auto' for semanticSearchMode", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const result = setConfigValue(base, "semanticSearchMode", "auto");
    expect(result.semanticSearchMode).toBe("auto");
  });

  test("setConfigValue accepts 'off' for semanticSearchMode", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const result = setConfigValue(base, "semanticSearchMode", "off");
    expect(result.semanticSearchMode).toBe("off");
  });

  test("setConfigValue rejects invalid semanticSearchMode", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(() => setConfigValue(base, "semanticSearchMode", "yes")).toThrow("Invalid value for semanticSearchMode");
  });
});

// ── #454: apiKey rejection at set time ──────────────────────────────────────

describe("apiKey rejection (#454)", () => {
  const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };

  test("a literal apiKey is refused on every block that has one, pointing at $VAR and credentials.json", () => {
    for (const key of ["connections.fast.apiKey", "embedding.apiKey"]) {
      expect(() => setConfigValue(base, key, "sk-test")).toThrow(/use a \$VAR reference.*credentials\.json/);
    }
  });

  test("a $VAR or ${VAR} reference is accepted", () => {
    expect(setConfigValue(base, "connections.local.apiKey", "$LOCAL_API_KEY").connections?.local?.apiKey).toBe(
      "$LOCAL_API_KEY",
    );
    expect(setConfigValue(base, "embedding.apiKey", "${EMBED_KEY}").embedding?.apiKey).toBe("${EMBED_KEY}");
  });

  test("a secrets ref is not a key akm reads, so it is refused too", () => {
    expect(() => setConfigValue(base, "connections.lab.apiKey", "${secrets/lab-api-key}")).toThrow(/apiKey cannot be/);
  });

  test("a whole-object set accepts a $VAR apiKey and still refuses a literal", () => {
    const withReference = setConfigValue(
      base,
      "connections.lab",
      JSON.stringify({ endpoint: "https://lab.example/v1", models: { fast: "x" }, apiKey: "$LAB_KEY" }),
    );
    expect(withReference.connections?.lab?.apiKey).toBe("$LAB_KEY");
    for (const [key, value] of [
      ["connections.lab", { endpoint: "https://lab.example/v1", models: { fast: "x" }, apiKey: "sk-literal" }],
      ["connections", { lab: { endpoint: "https://lab.example/v1", apiKey: "sk-literal" } }],
      ["embedding", { endpoint: "https://e.example/v1", apiKey: "sk-literal" }],
    ] as const) {
      expect(() => setConfigValue(base, key, JSON.stringify(value))).toThrow(/apiKey cannot be a literal/);
    }
  });
});

// ── #455: every nested schema key is settable ───────────────────────────────

describe("nested schema keys are all settable via zod walker (#455)", () => {
  test("improve's strategy, connection and harness are settable", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    expect(setConfigValue(base, "improve.strategy", "fast").improve?.strategy).toBe("fast");
    expect(setConfigValue(base, "improve.connection", "lab").improve?.connection).toBe("lab");
    expect(setConfigValue(base, "improve.harness", "claude").improve?.harness).toBe("claude");
  });

  test("feedback.requireReason / archiveRetentionDays / improve.eventRetentionDays settable", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const a = setConfigValue(base, "feedback.requireReason", "false");
    expect(a.feedback?.requireReason).toBe(false);
    const b = setConfigValue(base, "archiveRetentionDays", "90");
    expect(b.archiveRetentionDays).toBe(90);
    const c = setConfigValue(base, "improve.eventRetentionDays", "180");
    expect(c.improve?.eventRetentionDays).toBe(180);
  });

  test("a request field and the owned timeout are settable on a connection", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const c1 = setConfigValue(base, "connections.local.temperature", "0.7");
    expect(c1.connections?.local?.temperature).toBe(0.7);
    const c2 = setConfigValue(base, "connections.local.timeoutMs", "30000");
    expect(c2.connections?.local?.timeoutMs).toBe(30000);
  });
});

// ── #460: unknown-key hint references current schema (no legacy `agent`) ────

describe("unknown-key hint stays in sync with schema (#460)", () => {
  test("unknown top-level key error lists schema-derived keys and does not mention retired profiles", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    try {
      getConfigValue(base, "totally.unknown.path");
      throw new Error("should have thrown");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // The schema-driven hint must include `connections` and `harnesses`, but not
      // the retired top-level profile vocabulary.
      // Hint may be on .hint() if it's a UsageError; concatenate everything.
      const combined = `${message} ${(err as { hint?: () => string }).hint?.() ?? ""}`;
      expect(combined).toContain("connections");
      expect(combined).toContain("harnesses");
      expect(combined).not.toContain("profiles");
    }
  });
});

describe("registries tolerate unknown fields at set time", () => {
  test("set registries tolerates and preserves an unknown field on a registry entry", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "auto" };
    const updated = setConfigValue(
      base,
      "registries",
      '[{"name":"x","url":"https://example.com/r.json","secret":"oops"}]',
    );
    const reg = (updated.registries?.[0] ?? {}) as Record<string, unknown>;
    expect(reg.name).toBe("x");
    expect(reg.secret).toBe("oops");
  });
});

// ── #464.b: semanticSearchMode can be unset ─────────────────────────────────

describe("semanticSearchMode is unsettable (#464.b)", () => {
  test("unsetConfigValue removes semanticSearchMode entirely (falls back to DEFAULT_CONFIG at load)", () => {
    const base: AkmConfig = { configVersion: "0.9.0", semanticSearchMode: "off" };
    const cleared = unsetConfigValue(base, "semanticSearchMode");
    expect(cleared.semanticSearchMode).toBeUndefined();
  });
});
