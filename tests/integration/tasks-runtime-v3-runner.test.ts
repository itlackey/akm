import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { SpawnFn } from "../../src/core/subprocess";
import { _setWarnSinkForTests } from "../../src/core/warn";
import { openLogsDatabase, queryTaskLogs } from "../../src/storage/logs-db";
import { runTask } from "../../src/tasks/run/run-task";
import { readTaskHistory } from "../../src/tasks/run/task-history";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let tasksDir: string;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  tasksDir = path.join(storage.stashDir, "tasks");
  fs.mkdirSync(tasksDir, { recursive: true });
  writeSandboxConfig({
    bundles: { fixture: { path: storage.stashDir, writable: true } },
    defaultBundle: "fixture",
    semanticSearchMode: "off",
  });
});

afterEach(() => storage.cleanup());

function writeTask(id: string, yaml: string): void {
  fs.writeFileSync(path.join(tasksDir, `${id}.yml`), yaml, "utf8");
}

function logFiles(): string[] {
  const root = path.join(storage.cacheDir, "akm", "tasks", "logs");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { recursive: true }).map(String);
}

function closedStream(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.close();
    },
  });
}

function completedSpawn(exitCode: number): ReturnType<SpawnFn> {
  return {
    exitCode,
    exited: Promise.resolve(exitCode),
    stdout: closedStream(),
    stderr: closedStream(),
    stdin: null,
    kill() {},
  };
}

function outputSpawn(stdout: string, stderr = ""): ReturnType<SpawnFn> {
  const stream = (text: string) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        if (text.length > 0) controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });
  return {
    exitCode: 0,
    exited: Promise.resolve(0),
    stdout: stream(stdout),
    stderr: stream(stderr),
    stdin: null,
    kill() {},
  };
}

describe("task runner mutation boundary", () => {
  for (const [label, yaml, message] of [
    // The runtime reads only task source v4 (#987): a v2 or v3 document
    // fails naming `akm migrate apply`, the one place it is converted.
    ["v2", 'version: 2\nschedule: "@daily"\ncommand: echo legacy\n', "akm migrate apply"],
    ["v3", 'version: 3\nrun: echo legacy\nschedule: "@daily"\n', "akm migrate apply"],
    // P4 (spec §3.2.2, row B-17): the bounded YAML front end's sourceLabel is
    // "task source" now, not "task v3 source".
    ["malformed", 'version: 4\nrun: [unterminated\nschedule: "@daily"\n', "Invalid task source"],
    // P4 FLIP (docs/plans/specs/p4-deletions-closeout.md §3.1, row B-04,
    // F-A1.14): the locator grammar is deleted from classifyTaskSourceV4Uses,
    // so a github-action-shaped uses: fails at PARSE with task source v4's
    // own B-11 message, not the old prepare-side "remote action acquisition
    // is unsupported" arm.
    [
      "remote action",
      'version: 4\nuses: actions/checkout@v4\nschedule: "@daily"\n',
      "GitHub Action targets were removed",
    ],
    ["unresolved", 'version: 4\nuses: scripts/missing.sh\nschedule: "@daily"\n', "not found"],
    [
      "nonprojectable command parameters",
      'version: 4\nuses: commands/missing\nwith:\n  value: no\nschedule: "@daily"\n',
      "with is legal only with",
    ],
    [
      "no connection or harness to run on",
      'version: 4\nuses: akm/command\nwith:\n  content: Review\nschedule: "@daily"\n',
      "nothing to run agent work on",
    ],
    [
      "a harness that is not configured",
      'version: 4\nuses: akm/command\nwith:\n  content: Review\nharness: missing\nschedule: "@daily"\n',
      'Harness "missing" is not configured',
    ],
  ] as const) {
    test.each([false, true])(`${label} source fails before dispatch (scheduled=%p)`, async (scheduled) => {
      writeTask("blocked", yaml);
      let failure: unknown;
      try {
        await runTask("blocked", { bundleDir: storage.stashDir, bundleName: "fixture", scheduled });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain(message);
      if (scheduled) {
        expect(readTaskHistory({ id: "blocked" })).toMatchObject([
          {
            status: "failed",
            trigger: "schedule",
            target: { kind: "unknown" },
            detail: { reason: "task_load_failed" },
          },
        ]);
        expect(logFiles().some((file) => file.endsWith(".log"))).toBe(true);
      } else {
        expect(readTaskHistory({ id: "blocked" })).toEqual([]);
        expect(logFiles()).toEqual([]);
      }
    });
  }

  test("a post-dispatch nonzero shell result records exactly one failed attempt", async () => {
    writeTask("fails", 'version: 4\nrun: exit 7\nshell: sh\nschedule: "@daily"\n');
    const result = await runTask("fails", {
      bundleDir: storage.stashDir,
      bundleName: "fixture",
      scheduled: true,
    });
    // D8 (spec docs/plans/specs/p1b-model-extraction.md §5.3, §6 F-2):
    // corollary of the authorized result-vocabulary flip — a shell dispatch
    // now reports "shell", not the former shared "command" string. This is
    // the one necessary follow-on edit G-1's stashDir->bundleDir rename does
    // not itself cover; every other line in this file's diff is that
    // mechanical substitution.
    expect(result).toMatchObject({ status: "failed", target: { kind: "shell" }, detail: { exitCode: 7 } });
    expect(readTaskHistory({ id: "fails" })).toHaveLength(1);
    expect(logFiles().some((file) => file.endsWith(".log"))).toBe(true);
  });

  test("a secret-shaped literal task env: value warns and the task still runs (#1237)", async () => {
    writeTask(
      "secret-env",
      'version: 4\nrun: exit 0\nshell: sh\nenv:\n  API_TOKEN: github_pat_012345678901234567890123456789\nschedule: "@daily"\n',
    );
    const warnings: string[] = [];
    _setWarnSinkForTests((level, args) => {
      if (level === "warn") warnings.push(args.map(String).join(" "));
    });
    try {
      const result = await runTask("secret-env", {
        bundleDir: storage.stashDir,
        bundleName: "fixture",
        scheduled: true,
      });
      expect(result).toMatchObject({ status: "completed" });
    } finally {
      _setWarnSinkForTests(undefined);
    }
    expect(warnings.some((message) => message.includes("env.API_TOKEN looks like a credential"))).toBe(true);
    expect(warnings.some((message) => message.includes("akm run --secret"))).toBe(true);
    expect(warnings.join("\n")).not.toContain("github_pat_");
  });

  test("workflow task env: is dropped (with a warning) and the workflow still dispatches", async () => {
    const workflowsDir = path.join(storage.stashDir, "workflows");
    fs.mkdirSync(workflowsDir, { recursive: true });
    fs.writeFileSync(
      path.join(workflowsDir, "env-target.md"),
      ["---", "type: workflow", "steps:", "  - id: run", "---", "", "## run", "", "Run it.", ""].join("\n"),
    );
    writeTask(
      "workflow-env",
      [
        "version: 4",
        "uses: workflows/env-target",
        "env:",
        "  TASK_LOCAL_VALUE: ordinary-local-value",
        'schedule: "@daily"',
        "",
      ].join("\n"),
    );
    let dispatched = false;

    const result = await runTask("workflow-env", {
      bundleDir: storage.stashDir,
      bundleName: "fixture",
      scheduled: true,
      runWorkflowStepsImpl: (async ({ target, params = {} }: { target: string; params?: Record<string, unknown> }) => {
        dispatched = true;
        return {
          run: {
            id: "run-workflow-env",
            workflowRef: target,
            workflowTitle: "Env target",
            status: "completed" as const,
            params,
            createdAt: "2025-01-01T00:00:00Z",
            updatedAt: "2025-01-01T00:00:00Z",
            completedAt: "2025-01-01T00:00:00Z",
            currentStepId: null,
          },
          executed: [],
        };
      }) as never,
    });

    expect(dispatched).toBe(true);
    expect(result.status).toBe("completed");
    expect(readTaskHistory({ id: "workflow-env" })).toHaveLength(1);
  });

  test("a bundle-qualified script resolves from the named configured bundle", async () => {
    const shared = path.join(storage.root, "shared-bundle");
    fs.mkdirSync(path.join(shared, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(shared, "scripts", "ok.sh"), "#!/bin/sh\nprintf qualified\n");
    writeSandboxConfig({
      bundles: {
        fixture: { path: storage.stashDir, writable: true },
        shared: { path: shared, writable: false },
      },
      defaultBundle: "fixture",
      semanticSearchMode: "off",
    });
    writeTask("qualified", 'version: 4\nuses: shared//scripts/ok.sh\nschedule: "@daily"\n');

    const result = await runTask("qualified", {
      bundleDir: storage.stashDir,
      bundleName: "fixture",
      scheduled: true,
    });
    // D8 (spec §5.3, §6 F-2) corollary — a script dispatch now reports
    // "script", not the former shared "command" string. See the comment at
    // this file's other vocabulary-corollary edit.
    expect(result).toMatchObject({ status: "completed", target: { kind: "script" } });
    expect(fs.readFileSync(result.log, "utf8")).toContain("qualified");
    expect(readTaskHistory({ id: "qualified" })).toHaveLength(1);
  });

  test("run dispatch preserves the exact authored shell string, cwd, and scalar env", async () => {
    fs.mkdirSync(path.join(storage.stashDir, "work"));
    const command = `printf '%s' "a b"`;
    writeTask(
      "exact-shell",
      [
        "version: 4",
        `run: ${JSON.stringify(command)}`,
        "shell: zsh",
        "working-directory: work",
        "env:",
        "  COUNT: 0",
        "  ENABLED: false",
        'schedule: "@daily"',
        "",
      ].join("\n"),
    );
    let observed: { cmd: string[]; cwd?: string; env?: Record<string, string> } | undefined;
    const spawnFn: SpawnFn = (cmd, options) => {
      observed = { cmd, cwd: options.cwd, env: options.env };
      return {
        exitCode: 0,
        exited: Promise.resolve(0),
        stdout: new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
        stderr: new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
        stdin: null,
        kill() {},
      };
    };

    const result = await runTask("exact-shell", {
      bundleDir: storage.stashDir,
      bundleName: "fixture",
      spawnFn,
    });
    expect(result.status).toBe("completed");
    expect(observed?.cmd).toEqual(["zsh", "-c", command]);
    expect(observed?.cwd).toBe(path.join(storage.stashDir, "work"));
    expect(observed?.env).toMatchObject({ COUNT: "0", ENABLED: "false", AKM_EVENT_SOURCE: "task" });
  });

  test("akm.redact resolves a declared name from prepared task env for every durable/output sink", async () => {
    const secret = "task-local-harbour-lantern";
    writeTask(
      "local-redaction",
      [
        "version: 4",
        "run: echo ignored",
        "env:",
        `  TASK_LOCAL_VALUE: ${secret}`,
        'schedule: "@daily"',
        "redact: [TASK_LOCAL_VALUE]",
        "",
      ].join("\n"),
    );

    const result = await runTask("local-redaction", {
      bundleDir: storage.stashDir,
      bundleName: "fixture",
      scheduled: true,
      spawnFn: (_cmd, options) => {
        expect(options.env?.TASK_LOCAL_VALUE).toBe(secret);
        return outputSpawn(`stdout ${secret}\n`, `stderr ${secret}\n`);
      },
    });

    expect(JSON.stringify(result)).not.toContain(secret);
    expect(fs.readFileSync(result.log, "utf8")).not.toContain(secret);
    expect(JSON.stringify(readTaskHistory({ id: "local-redaction" }))).not.toContain(secret);
    const db = openLogsDatabase();
    try {
      const rows = queryTaskLogs(db, { taskId: "local-redaction" });
      expect(rows.length).toBeGreaterThan(0);
      expect(JSON.stringify(rows)).not.toContain(secret);
    } finally {
      db.close();
    }
  });

  test("a .mjs script target runs like a .js one, from a snapshot that keeps its extension", async () => {
    const scripts = path.join(storage.stashDir, "scripts");
    fs.mkdirSync(scripts, { recursive: true });
    fs.writeFileSync(path.join(scripts, "report.mjs"), 'import os from "node:os";\nconsole.log(os.EOL.length);\n');
    writeTask("module-js", 'version: 4\nuses: scripts/report.mjs\nschedule: "@daily"\n');
    let command: string[] = [];

    const result = await runTask("module-js", {
      bundleDir: storage.stashDir,
      bundleName: "fixture",
      spawnFn: (cmd) => {
        command = [...cmd];
        return completedSpawn(0);
      },
    });

    expect(result.status).toBe("completed");
    expect(command[0]).toBe(process.execPath);
    expect(path.basename(command.at(-1) as string)).toBe("snapshot.mjs");
  });

  test.each([
    ["deleted", undefined],
    ["replaced", 'console.log("replacement")\n'],
  ] as const)("frozen JS bytes survive source %s after prepare", async (_label, replacement) => {
    const scripts = path.join(storage.stashDir, "scripts");
    fs.mkdirSync(scripts, { recursive: true });
    const script = path.join(scripts, "frozen.js");
    const original = 'console.log("original frozen bytes")\n';
    fs.writeFileSync(script, original);
    writeTask("frozen-js", 'version: 4\nuses: scripts/frozen.js\nschedule: "@daily"\n');
    let materializedFile: string | undefined;
    let sourceMutated = false;

    const result = await runTask("frozen-js", {
      bundleDir: storage.stashDir,
      bundleName: "fixture",
      beforeNativeDispatch: () => {
        if (replacement === undefined) fs.rmSync(script);
        else fs.writeFileSync(script, replacement);
        sourceMutated = true;
      },
      spawnFn: (cmd) => {
        materializedFile = cmd.at(-1);
        expect(materializedFile).toBeTruthy();
        expect(fs.readFileSync(materializedFile as string, "utf8")).toBe(original);
        if (process.platform !== "win32") expect(fs.statSync(materializedFile as string).mode & 0o777).toBe(0o700);
        return completedSpawn(0);
      },
    });

    expect(result.status).toBe("completed");
    expect(sourceMutated).toBe(true);
    expect(materializedFile).toBeTruthy();
    expect(fs.existsSync(path.dirname(materializedFile as string))).toBe(false);
  });

  test.each(["success", "nonzero", "spawn", "timeout"] as const)(
    "removes the 0700 frozen-script temp tree after %s",
    async (outcome) => {
      const scripts = path.join(storage.stashDir, "scripts");
      fs.mkdirSync(scripts, { recursive: true });
      fs.writeFileSync(path.join(scripts, "cleanup.ts"), 'console.log("cleanup")\n');
      writeTask(
        "cleanup",
        `version: 4\nuses: scripts/cleanup.ts\nschedule: "@daily"\ntimeout: ${outcome === "timeout" ? 1 : "null"}\n`,
      );
      let directory: string | undefined;
      let settle: ((code: number) => void) | undefined;
      const spawnFn: SpawnFn = (cmd) => {
        directory = path.dirname(cmd.at(-1) as string);
        if (process.platform !== "win32") {
          expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
          expect(fs.statSync(cmd.at(-1) as string).mode & 0o777).toBe(0o700);
        }
        if (outcome === "spawn") throw new Error("synthetic spawn failure");
        if (outcome !== "timeout") return completedSpawn(outcome === "success" ? 0 : 9);
        const proc = {
          exitCode: null as number | null,
          exited: new Promise<number>((resolve) => {
            settle = resolve;
          }),
          stdout: closedStream(),
          stderr: closedStream(),
          stdin: null,
          kill() {
            this.exitCode = 143;
            settle?.(143);
          },
        };
        return proc;
      };

      const result = await runTask("cleanup", {
        bundleDir: storage.stashDir,
        bundleName: "fixture",
        spawnFn,
      });

      expect(result.status).toBe(outcome === "success" ? "completed" : "failed");
      expect(directory).toBeTruthy();
      expect(fs.existsSync(directory as string)).toBe(false);
    },
  );
});
