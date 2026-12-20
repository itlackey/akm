// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `connections-and-harnesses` health check: one table of the connections and harnesses and
 * the work that runs on them, with reachability and versions from the probes
 * the caller supplies. Registered in place of the earlier per-connection checks.
 */

import { describe, expect, test } from "bun:test";
import type { spawnSync } from "node:child_process";
import { HEALTH_CHECKS, type HealthCheckContext } from "../src/commands/health/checks";
import {
  type ReachabilityProbe,
  runConnectionsAndHarnessesCheck,
} from "../src/commands/health/connections-and-harnesses-check";
import type { HealthCheckResult } from "../src/commands/health/types";
import type { AkmConfig } from "../src/core/config/config";

const cfg = (partial: Partial<AkmConfig> = {}): AkmConfig => ({ semanticSearchMode: "off", ...partial });
const MODELS = { fast: "small", balanced: "mid", reasoning: "big" };
const onPath =
  (...bins: string[]) =>
  (bin: string) =>
    bins.includes(bin) ? `/usr/bin/${bin}` : undefined;

/** A stand-in for `spawnSync`: the version a binary prints, or a failing exit. */
const versions = (byBin: Record<string, string>): typeof spawnSync =>
  ((bin: string) =>
    bin in byBin
      ? { status: 0, stdout: `${byBin[bin]}\nmore`, stderr: "" }
      : { status: 1, stdout: "", stderr: "" }) as unknown as typeof spawnSync;

const rowsOf = (result: HealthCheckResult) =>
  (result.evidence?.rows as Array<Record<string, unknown>>).map((row) => ({ ...row }));

describe("runConnectionsAndHarnessesCheck", () => {
  const config = cfg({
    connections: { default: { endpoint: "http://localhost:11434/v1", models: MODELS } },
    harnesses: { claude: {} },
  });

  test("passes, with one table, when every connection answers and every harness is installed", async () => {
    const probed: string[] = [];
    const probeReachable: ReachabilityProbe = async ({ endpoint }) => {
      probed.push(endpoint);
      return { reachable: true };
    };

    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => config,
      probeReachable,
      which: onPath("claude"),
      spawnSync: versions({ claude: "2.1.0 (Claude Code)" }),
      env: {},
    });

    expect(result).toMatchObject({ name: "connections-and-harnesses", status: "pass", kind: "deterministic" });
    expect(result.message).toBe("1 connection and 1 harness, all ready.");
    const rows = rowsOf(result);
    expect(rows.map((row) => `${row.type}:${row.name ?? row.process}`)).toEqual([
      "connection:default",
      "harness:claude",
      "process:improve",
      "process:judges",
      "process:agents",
      "process:extract",
      "process:enrich",
      "process:embedding",
    ]);
    expect(rows[0]).toMatchObject({ reachable: true, key: "none", default: true });
    expect(rows[1]).toMatchObject({ installed: true, version: "2.1.0 (Claude Code)" });
    expect(probed).toEqual(["http://localhost:11434/v1"]);
  });

  test("an endpoint that does not answer is a warning naming the connection and why", async () => {
    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => config,
      probeReachable: async () => ({ reachable: false, error: "connection refused" }),
      which: onPath("claude"),
      spawnSync: versions({}),
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain('connection "default" is not reachable (connection refused)');
  });

  test("a harness that is not installed is a warning", async () => {
    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => config,
      which: onPath(),
      spawnSync: versions({}),
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain('harness "claude" (claude) was not found on PATH');
    expect(rowsOf(result)[1]).toMatchObject({ installed: false });
    expect(rowsOf(result)[1]).not.toHaveProperty("version");
  });

  test("a key variable that is not set is a warning that never names the variable", async () => {
    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () =>
        cfg({ connections: { lab: { endpoint: "http://lab/v1", apiKey: "$LAB_SECRET_VAR", models: MODELS } } }),
      env: {},
      which: onPath(),
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain('connection "lab": the variable holding its key is not set');
    expect(JSON.stringify(result)).not.toContain("LAB_SECRET_VAR");
  });

  test("a version that cannot be read is no reason to warn", async () => {
    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => config,
      probeReachable: async () => ({ reachable: true }),
      which: onPath("claude"),
      spawnSync: versions({}),
    });
    expect(result.status).toBe("pass");
    expect(rowsOf(result)[1]).not.toHaveProperty("version");
  });

  test.each(["ENOEXEC", "EACCES", "ETIMEDOUT"])("a failed harness launch warns: %s", async (code) => {
    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => config,
      probeReachable: async () => ({ reachable: true }),
      which: onPath("claude"),
      spawnSync: (() => ({
        status: null,
        error: Object.assign(new Error(code), { code }),
      })) as unknown as typeof spawnSync,
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain('harness "claude" could not be probed');
    expect(result.message).toContain(code);
    expect(rowsOf(result)[1]).toMatchObject({ installed: true, error: code });
    expect(result.message).not.toContain("all ready");
  });

  test("a harness version probe killed by a signal warns", async () => {
    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => config,
      probeReachable: async () => ({ reachable: true }),
      which: onPath("claude"),
      spawnSync: (() => ({ status: null, signal: "SIGKILL" })) as unknown as typeof spawnSync,
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain("SIGKILL");
  });

  test("a thrown harness launch error is retained", async () => {
    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => config,
      probeReachable: async () => ({ reachable: true }),
      which: onPath("claude"),
      spawnSync: (() => {
        throw new Error("cannot launch");
      }) as unknown as typeof spawnSync,
    });
    expect(result.status).toBe("warn");
    expect(rowsOf(result)[1]).toMatchObject({ error: "cannot launch" });
  });

  test("without a probe nothing is contacted and no harness is run, and the message says so", async () => {
    const ran: string[] = [];
    const spawn = ((bin: string) => {
      ran.push(bin);
      return { status: 0, stdout: "9.9.9", stderr: "" };
    }) as unknown as typeof spawnSync;

    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => config,
      which: onPath("claude"),
      spawnSync: spawn,
    });

    expect(ran).toEqual([]);
    expect(result.status).toBe("pass");
    expect(result.message).toBe("1 connection and 1 harness, all ready. Reachability was not probed.");
    expect(rowsOf(result)[0]).not.toHaveProperty("reachable");
    expect(rowsOf(result)[1]).not.toHaveProperty("version");
  });

  test("a shared endpoint is probed once per effective timeout", async () => {
    const timeouts: number[] = [];
    await runConnectionsAndHarnessesCheck({
      loadConfig: () =>
        cfg({
          connections: {
            a: { endpoint: "http://shared/v1", models: MODELS },
            b: { endpoint: "http://shared/v1/", models: MODELS, probeTimeoutMs: 3000 },
            c: { endpoint: "http://shared/v1", models: MODELS, probeTimeoutMs: 20000 },
          },
        }),
      probeReachable: async (_, timeoutMs) => {
        timeouts.push(timeoutMs);
        return { reachable: true };
      },
    });
    expect(timeouts).toEqual([3000, 20000]);
  });

  test("the connection overrides the global probe timeout independently of model timeouts", async () => {
    const timeouts: number[] = [];
    await runConnectionsAndHarnessesCheck({
      loadConfig: () =>
        cfg({
          experimental: { connectionProbeTimeoutMs: 20000 },
          connections: {
            a: { endpoint: "http://remote/v1", models: MODELS, timeoutMs: 60000 },
            b: { endpoint: "http://local/v1", models: MODELS, probeTimeoutMs: 5000 },
          },
        }),
      probeReachable: async (_, timeoutMs) => {
        timeouts.push(timeoutMs);
        return { reachable: true };
      },
    });
    expect(timeouts).toEqual([20000, 5000]);
  });

  test("nothing configured is unknown, and says how to get started", async () => {
    const result = await runConnectionsAndHarnessesCheck({ loadConfig: () => cfg() });
    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("off");
    expect(result.message).toContain("akm setup");
    expect(rowsOf(result).every((row) => row.type === "process" && row.kind === null)).toBe(true);
  });

  test("a work row that cannot resolve because of the config is reported with its reason", async () => {
    const result = await runConnectionsAndHarnessesCheck({
      loadConfig: () => cfg({ connections: { default: { endpoint: "http://a/v1" } } }),
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain('Connection "default" lists no models');
  });

  describe("several connections and none called default", () => {
    const ambiguous = cfg({
      connections: {
        first: { endpoint: "http://a/v1", models: MODELS },
        second: { endpoint: "http://b/v1", models: MODELS },
      },
    });

    test("is a failing check, not 'all ready', and says to name one default", async () => {
      const result = await runConnectionsAndHarnessesCheck({ loadConfig: () => ambiguous, which: onPath() });
      expect(result.status).toBe("warn");
      expect(result.message).not.toContain("all ready");
      expect(result.message).toContain('none is named "default": name one default in config.json');
      // Said once for the work that has nowhere to run, not once per kind of work.
      expect(result.message.match(/name one default/g)).toHaveLength(1);
      const work = rowsOf(result).filter((row) => row.type === "process" && row.problem);
      expect(work.map((row) => row.process)).toEqual(["improve", "judges", "agents", "extract", "enrich"]);
    });

    test("naming one default makes the same installation ready", async () => {
      const named = cfg({
        connections: { default: ambiguous.connections?.first, second: ambiguous.connections?.second } as never,
      });
      const result = await runConnectionsAndHarnessesCheck({ loadConfig: () => named, which: onPath() });
      expect(result.status).toBe("pass");
    });

    test("several harnesses and none called default is said with the word spelled out (F12)", async () => {
      const result = await runConnectionsAndHarnessesCheck({
        loadConfig: () => cfg({ harnesses: { claude: {}, codex: {} } }) as AkmConfig,
        which: onPath("claude", "codex"),
      });
      expect(result.status).toBe("warn");
      expect(result.message).toContain("Several harnesses are configured (claude, codex)");
      expect(result.message).not.toContain("harnesss");
    });

    test("is still reported with a harness, which gives the work a place to run but does not make the connections' default clear", async () => {
      const result = await runConnectionsAndHarnessesCheck({
        loadConfig: () => ({ ...ambiguous, harnesses: { claude: {} } }) as AkmConfig,
        which: onPath("claude"),
      });
      expect(result.status).toBe("warn");
      expect(result.message).toContain('none is named "default": name one default in config.json');
      expect(rowsOf(result).find((row) => row.process === "agents")?.problem).toBeUndefined();
    });
  });

  test("an empty installation is unknown and one with no embedding is ready", async () => {
    const empty = await runConnectionsAndHarnessesCheck({ loadConfig: () => cfg() });
    expect(empty.status).toBe("unknown");
    expect(empty.reason).toBe("off");
    const off = await runConnectionsAndHarnessesCheck({
      loadConfig: () =>
        cfg({
          connections: { default: { endpoint: "http://a/v1", models: MODELS } },
        }),
      which: onPath(),
    });
    expect(off.status).toBe("pass");
    expect(rowsOf(off).find((row) => row.process === "embedding")).toMatchObject({ kind: null });
  });
});

describe("the health-check registry", () => {
  test("`connections-and-harnesses` is one hard check in place of the earlier connection, model-alias and improve-strategy advisories", () => {
    const names = HEALTH_CHECKS.map((check) => check.name);
    expect(names).toContain("connections-and-harnesses");
    expect(HEALTH_CHECKS.find((check) => check.name === "connections-and-harnesses")?.channel).toBe("hard");
    for (const gone of [
      "default-engine",
      "default-llm-engine",
      "configured-engines",
      "selected-model-aliases",
      "model-map-files",
      "active-improve-strategy",
      "thinking-control",
      "engine-last-used",
    ]) {
      expect(names).not.toContain(gone);
    }
  });

  test("is a pure projection of ctx.connectionsAndHarnesses", () => {
    const table: HealthCheckResult = {
      name: "connections-and-harnesses",
      kind: "deterministic",
      status: "pass",
      confidence: "high",
      message: "ok",
    };
    const check = HEALTH_CHECKS.find((c) => c.name === "connections-and-harnesses");
    expect(check?.run({ connectionsAndHarnesses: table } as unknown as HealthCheckContext)).toBe(table);
  });
});
