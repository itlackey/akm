// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { defineCommand } from "citty";
import { main, runCli } from "../../../src/cli";
import { akmHealth } from "../../../src/commands/health";
import {
  installLlmUsagePersistence,
  installLlmUsagePersistenceIfAbsent,
  LLM_USAGE_EVENT,
  LLM_USAGE_SUMMARY_EVENT,
} from "../../../src/llm/usage-persist";
import {
  clearLlmUsageSink,
  emitLlmUsage,
  hasLlmUsageSink,
  type LlmUsageRecord,
  setLlmUsageSink,
  withLlmStage,
} from "../../../src/llm/usage-telemetry";
import { type EventsContext, readEvents } from "../../../src/storage/events";
import { openStateDatabase } from "../../../src/storage/state-db";
import { type Cleanup, type IsolatedAkmStorage, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let cleanup: Cleanup = () => {};

function terminalRecord(overrides: Partial<LlmUsageRecord> = {}): LlmUsageRecord {
  return { outcome: "success", modelSource: "configured", durationMs: 1, ...overrides };
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  cleanup = storage.cleanup;
});

afterEach(() => {
  // Our module-level sink is not owned by the preload harness — clear it so a
  // leak cannot write through the next test's (different) isolated state.db.
  clearLlmUsageSink();
  cleanup();
  cleanup = () => {};
});

describe("installLlmUsagePersistence", () => {
  test("persists each record as an llm_usage event and the disposer clears the sink", () => {
    const dispose = installLlmUsagePersistence();
    expect(hasLlmUsageSink()).toBe(true);

    withLlmStage(
      "reflect",
      () => {
        emitLlmUsage(
          terminalRecord({
            durationMs: 100,
            model: "m",
            finishReason: "stop",
            promptTokens: 10,
            completionTokens: 5,
            totalTokens: 15,
          }),
        );
      },
      { engine: "fast", process: "reflect" },
    );
    emitLlmUsage(terminalRecord({ durationMs: 50, model: "m" })); // unattributed, absent tokens

    dispose();
    expect(hasLlmUsageSink()).toBe(false);

    const events = readEvents({ type: LLM_USAGE_EVENT }).events;
    expect(events).toHaveLength(2);

    const reflect = events.find((e) => e.metadata?.stage === "reflect");
    expect(reflect?.metadata).toMatchObject({
      stage: "reflect",
      engine: "fast",
      process: "reflect",
      durationMs: 100,
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
    });

    const unattributed = events.find((e) => e.metadata?.stage === undefined);
    expect(unattributed?.metadata).toMatchObject({ durationMs: 50, model: "m" });
    // Absent token fields are dropped, not zeroed.
    expect(unattributed?.metadata?.promptTokens).toBeUndefined();

    const summaries = readEvents({ type: LLM_USAGE_SUMMARY_EVENT }).events;
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.metadata).toEqual({ expectedTerminalRecords: 2 });
    expect(summaries[0]?.id).toBeGreaterThan(Math.max(...events.map((event) => event.id)));

    dispose();
    expect(readEvents({ type: LLM_USAGE_SUMMARY_EVENT }).events).toHaveLength(1);
  });

  test("summary counts records offered to the sink when a terminal insert is silently ignored", () => {
    const db = openStateDatabase();
    try {
      db.exec(`
        CREATE TRIGGER ignore_llm_usage
        BEFORE INSERT ON events
        WHEN NEW.event_type = 'llm_usage'
        BEGIN
          SELECT RAISE(IGNORE);
        END;
      `);
      const dispose = installLlmUsagePersistence({ db });
      emitLlmUsage(terminalRecord({ model: "configured-model" }));
      dispose();

      const rows = db.prepare("SELECT event_type, metadata_json FROM events ORDER BY id").all() as Array<{
        event_type: string;
        metadata_json: string;
      }>;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.event_type).toBe(LLM_USAGE_SUMMARY_EVENT);
      expect(JSON.parse(rows[0]?.metadata_json ?? "null")).toEqual({ expectedTerminalRecords: 1 });
    } finally {
      db.close();
    }
  });

  test("resolves a context getter for every usage record and the summary", () => {
    const firstDb = openStateDatabase(path.join(storage.dataDir, "usage-first.db"));
    const secondDb = openStateDatabase(path.join(storage.dataDir, "usage-second.db"));
    let eventsCtx: EventsContext = { db: firstDb };
    try {
      const dispose = installLlmUsagePersistence(() => eventsCtx);
      emitLlmUsage(terminalRecord({ model: "prepass" }));
      eventsCtx = { db: secondDb };
      emitLlmUsage(terminalRecord({ model: "main-run" }));
      dispose();

      const firstTypes = firstDb
        .prepare("SELECT event_type FROM events ORDER BY id")
        .all()
        .map((row) => (row as { event_type: string }).event_type);
      expect(firstTypes).toEqual([LLM_USAGE_EVENT]);

      const secondRows = secondDb.prepare("SELECT event_type, metadata_json FROM events ORDER BY id").all() as Array<{
        event_type: string;
        metadata_json: string;
      }>;
      expect(secondRows.map((row) => row.event_type)).toEqual([LLM_USAGE_EVENT, LLM_USAGE_SUMMARY_EVENT]);
      expect(JSON.parse(secondRows[1]?.metadata_json ?? "null")).toEqual({ expectedTerminalRecords: 2 });
    } finally {
      firstDb.close();
      secondDb.close();
    }
  });
});

describe("installLlmUsagePersistence over an installed sink", () => {
  test("the disposer restores the sink that was installed before it", () => {
    const outer: LlmUsageRecord[] = [];
    setLlmUsageSink((record) => {
      outer.push(record);
    });

    const dispose = installLlmUsagePersistence();
    emitLlmUsage(terminalRecord({ model: "inner" }));
    expect(outer).toHaveLength(0);
    expect(readEvents({ type: LLM_USAGE_EVENT }).events).toHaveLength(1);

    dispose();
    expect(hasLlmUsageSink()).toBe(true);
    emitLlmUsage(terminalRecord({ model: "after" }));
    expect(outer.map((record) => record.model)).toEqual(["after"]);
    expect(readEvents({ type: LLM_USAGE_EVENT }).events).toHaveLength(1);
  });

  test("a process-wide sink skips the summary marker when no call was made", () => {
    const dispose = installLlmUsagePersistenceIfAbsent();
    dispose();
    expect(readEvents({ type: LLM_USAGE_SUMMARY_EVENT }).events).toHaveLength(0);
  });
});

describe("runCli", () => {
  const probeName = "llm-sink-probe";

  async function runProbe(run: () => void): Promise<void> {
    const subCommands = main.subCommands as Record<string, unknown>;
    const savedArgv = process.argv;
    subCommands[probeName] = defineCommand({ meta: { name: probeName }, run });
    process.argv = ["bun", "cli.ts", probeName];
    try {
      await runCli();
    } finally {
      process.argv = savedArgv;
      delete subCommands[probeName];
    }
  }

  test("persists LLM usage from a command that installs no sink of its own, then clears the sink", async () => {
    await runProbe(() => {
      withLlmStage("probe", () => emitLlmUsage(terminalRecord({ model: "cli-model", totalTokens: 3 })), {
        engine: "fast",
        process: "probe",
      });
    });

    const events = readEvents({ type: LLM_USAGE_EVENT }).events;
    expect(events).toHaveLength(1);
    expect(events[0]?.metadata).toMatchObject({ stage: "probe", engine: "fast", model: "cli-model", totalTokens: 3 });
    expect(hasLlmUsageSink()).toBe(false);
  });

  test("clears the sink when the command throws", async () => {
    await runProbe(() => {
      emitLlmUsage(terminalRecord({ model: "before-throw" }));
      throw new Error("probe failed");
    });
    expect(readEvents({ type: LLM_USAGE_EVENT }).events).toHaveLength(1);
    expect(hasLlmUsageSink()).toBe(false);
    process.exitCode = 0;
  });
});

describe("installLlmUsagePersistenceIfAbsent", () => {
  test("does not clobber an already-installed sink and returns a no-op disposer", () => {
    let outerCalls = 0;
    setLlmUsageSink(() => {
      outerCalls += 1;
    });

    const dispose = installLlmUsagePersistenceIfAbsent();
    emitLlmUsage(terminalRecord());
    expect(outerCalls).toBe(1); // still the outer sink

    dispose(); // no-op: must NOT clear the outer sink
    expect(hasLlmUsageSink()).toBe(true);
    emitLlmUsage(terminalRecord());
    expect(outerCalls).toBe(2);
  });

  test("installs when no sink is present", () => {
    expect(hasLlmUsageSink()).toBe(false);
    const dispose = installLlmUsagePersistenceIfAbsent();
    expect(hasLlmUsageSink()).toBe(true);
    emitLlmUsage(terminalRecord({ durationMs: 7, model: "m" }));
    dispose();
    expect(readEvents({ type: LLM_USAGE_EVENT }).events).toHaveLength(1);
  });
});

describe("akmHealth llmUsage aggregate", () => {
  test("aggregates per-stage token + time totals from llm_usage events", async () => {
    const dispose = installLlmUsagePersistence();
    withLlmStage(
      "reflect",
      () => {
        emitLlmUsage(
          terminalRecord({
            durationMs: 100,
            promptTokens: 10,
            completionTokens: 5,
            totalTokens: 15,
            reasoningTokens: 2,
          }),
        );
        emitLlmUsage(
          terminalRecord({
            durationMs: 200,
            promptTokens: 20,
            completionTokens: 10,
            totalTokens: 30,
            reasoningTokens: 3,
          }),
        );
      },
      { engine: "fast", process: "reflect" },
    );
    withLlmStage(
      "distill",
      () => {
        emitLlmUsage(terminalRecord({ durationMs: 40, promptTokens: 4, completionTokens: 2, totalTokens: 6 }));
      },
      { engine: "careful", process: "distill" },
    );
    emitLlmUsage(terminalRecord({ durationMs: 10 })); // unattributed, no tokens
    dispose();

    // Seam out the real session-log scan (it walks the host filesystem and is
    // unrelated to this assertion) so the test exercises only the llm_usage
    // aggregation path.
    const result = await akmHealth({ since: "7d" });
    const usage = result.metrics.llmUsage;

    expect(usage?.calls).toBe(4);
    expect(usage?.totalDurationMs).toBe(350);
    expect(usage?.promptTokens).toBe(34);
    expect(usage?.completionTokens).toBe(17);
    expect(usage?.totalTokens).toBe(51);
    expect(usage?.reasoningTokens).toBe(5);

    expect(usage?.byStage.reflect).toMatchObject({
      calls: 2,
      totalDurationMs: 300,
      promptTokens: 30,
      completionTokens: 15,
      totalTokens: 45,
      reasoningTokens: 5,
    });
    expect(usage?.byStage.distill).toMatchObject({ calls: 1, totalDurationMs: 40, totalTokens: 6 });
    expect(usage?.byStage.unattributed).toMatchObject({ calls: 1, totalDurationMs: 10, totalTokens: 0 });
    expect(usage?.byProcess.reflect).toMatchObject({ calls: 2, totalDurationMs: 300, totalTokens: 45 });
    expect(usage?.byProcess.distill).toMatchObject({ calls: 1, totalDurationMs: 40, totalTokens: 6 });
    expect(usage?.byEngine.fast).toMatchObject({ calls: 2, totalDurationMs: 300, totalTokens: 45 });
    expect(usage?.byEngine.careful).toMatchObject({ calls: 1, totalDurationMs: 40, totalTokens: 6 });
  });

  test("reports an empty aggregate when no llm_usage events exist", async () => {
    const result = await akmHealth({ since: "7d" });
    expect(result.metrics.llmUsage?.calls).toBe(0);
    expect(result.metrics.llmUsage?.byStage).toEqual({});
  });
});
