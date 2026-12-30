// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { main } from "../../src/cli";
import { loadSubCommands } from "../../src/cli/command-traits";
import { reportChildExit } from "../../src/cli/shared";
import { describeUsage, startUsage, type UsageCommand } from "../../src/cli/usage";
import {
  crashCause,
  noteUpgrade,
  noteUsage,
  resolveCliUsageSource,
  setUsageError,
  setUsageErrorCode,
  takeUsageOutcome,
} from "../../src/cli/usage-kinds";
import { ConfigError } from "../../src/core/errors";
import { getConfigDir, getDataDir } from "../../src/core/paths";
import { openDatabase } from "../../src/storage/database";
import { readUsage } from "../../src/storage/repositories/cli-usage-repository";
import { withIsolatedAkmStorage, writeSandboxConfig } from "../_helpers/sandbox";

// These tests read the whole command tree, whose commands are imported on demand.
await loadSubCommands(main);

const CLI = path.resolve(import.meta.dir, "../../src/cli.ts");
let cleanup = () => {};
afterEach(() => cleanup());
function sandbox() {
  const storage = withIsolatedAkmStorage();
  cleanup = storage.cleanup;
  return storage;
}
function cli(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync("bun", [CLI, ...args], { encoding: "utf8", env: { ...env }, timeout: 30000 });
}
function report(args: string[] = [], env?: NodeJS.ProcessEnv) {
  const result = cli(["doctor", "metrics", "usage", "--export", "--format", "json", ...args], env);
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout);
}

test("no command prints the store's instance id: not the usage report, and not its export", () => {
  sandbox();
  expect(cli(["--version"]).status).toBe(0);
  const db = openDatabase(path.join(getDataDir(), "metrics.db"));
  const { value: instance } = db.prepare("SELECT value FROM cli_usage_meta WHERE key='instance'").get() as {
    value: string;
  };
  db.close();
  expect(instance).toMatch(/^[0-9a-f-]{36}$/);
  for (const format of ["json", "text", "yaml"]) {
    const result = cli(["doctor", "metrics", "usage", "--export", "--format", format]);
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain(instance);
    expect(result.stdout).not.toContain("instance");
  }
});

test("show records the type of the asset it showed, and nothing of its ref", () => {
  const storage = sandbox();
  writeSandboxConfig({
    bundles: { fixture: { path: storage.stashDir, adapter: "akm" } },
  });
  fs.mkdirSync(path.join(storage.stashDir, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(storage.stashDir, "knowledge/private-guide.md"), "# Guide\n\nPRIVATE_CONTENT\n");
  const shown = cli(["show", "fixture//knowledge/private-guide"]);
  expect(shown.status, shown.stderr).toBe(0);
  const result = report();
  const shows = result.details.filter((row: { command: string[] }) => row.command[0] === "show");
  expect(shows).toHaveLength(1);
  expect(shows[0]).toMatchObject({ assetType: "knowledge", exitCode: 0, category: "success" });
  expect(JSON.stringify(result)).not.toContain("private-guide");
});

test("run records one invocation with its resolved asset type and redacted asset inputs", () => {
  const storage = sandbox();
  writeSandboxConfig({
    bundles: { fixture: { path: storage.stashDir, adapter: "akm" } },
  });
  fs.mkdirSync(path.join(storage.stashDir, "tasks"), { recursive: true });
  fs.writeFileSync(
    path.join(storage.stashDir, "tasks/check.yml"),
    "version: 4\nrun: printf task-ok\nshell: sh\ninputs:\n  label: { type: string, required: true }\n",
  );
  const executed = cli(["run", "fixture//tasks/check", "--label=PRIVATE_TASK_INPUT"]);
  expect(executed.status, executed.stderr).toBe(0);
  const result = report();
  const runs = result.details.filter((row: { command: string[] }) => row.command[0] === "run");
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ command: ["run"], assetType: "task", exitCode: 0, category: "success" });
  expect(runs[0].arguments.some((arg: { kind: string }) => arg.kind === "asset-input")).toBe(true);
  expect(runs[0].arguments.every((arg: { explicit: boolean }) => arg.explicit)).toBe(true);
  expect(result.details.some((row: { command: string[] }) => row.command.join(" ") === "task run")).toBe(false);
  expect(JSON.stringify(result)).not.toContain("PRIVATE_TASK_INPUT");
  expect(JSON.stringify(result)).not.toContain("fixture//tasks/check");
  const aggregate = result.aggregates.find(
    (row: { dimensions: { command: string[] } }) => row.dimensions.command[0] === "run",
  );
  expect(aggregate.outcomes["success:0:task"]).toBe(1);
});

test("real entry captures help/version/invalid/config failures once and redacts secrets", () => {
  sandbox();
  expect(cli(["--version"]).status).toBe(0);
  expect(
    cli([
      "show",
      "private/path?secret=VALUE",
      "--help",
      "--format=json",
      "--format=json",
      "--no-quiet",
      "--no-quiet=true",
      "--quiet=SENSITIVE_BOOLEAN_VALUE",
      "-qq",
      "--type=PRIVATE_ENUM_VALUE",
      "--",
      "--secret=VALUE",
    ]).status,
  ).toBe(0);
  expect(cli(["show", "private/path?secret=VALUE", "--private-token=VALUE"]).status).toBe(2);
  const configDir = getConfigDir();
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "config.json"), "{broken");
  expect(cli(["show", "private/path?secret=VALUE"]).status).toBe(78);
  fs.unlinkSync(path.join(configDir, "config.json"));
  const result = report();
  expect(result.details).toHaveLength(5); // report itself is pending
  const attempts = result.aggregates.reduce((sum: number, row: { attempts: number }) => sum + row.attempts, 0);
  expect(attempts).toBe(5);
  expect(JSON.stringify(result)).not.toContain("VALUE");
  expect(JSON.stringify(result)).not.toContain("private");
  const help = result.details.find((row: { childArgumentCount: number }) => row.childArgumentCount === 1);
  expect(
    help.arguments.filter((arg: { name: string; explicit: boolean }) => arg.name === "format" && arg.explicit),
  ).toHaveLength(2);
  expect(
    help.arguments.filter((arg: { name: string; spelling: string }) => arg.name === "quiet" && arg.spelling === "-q"),
  ).toHaveLength(2);
  expect(help.arguments.find((arg: { name: string }) => arg.name === "quiet")).toMatchObject({
    negated: true,
    value: false,
    explicit: true,
  });
  expect(
    help.arguments.find(
      (arg: { name: string; value: unknown }) => arg.name === "quiet" && arg.value === "[not-applied]",
    ),
  ).toBeDefined();
  expect(result.details.map((row: { category: string }) => row.category)).toContain("config");
});

test("concurrent CLI writes commit beside a reader that stays open, and overlapping export snapshots keep stable aggregate identities", async () => {
  sandbox();
  const INVOCATIONS = 16;
  expect(cli(["--version"]).status).toBe(0);
  // A reader that stays open for the whole run: under a rollback journal every commit would wait on it.
  const reader = openDatabase(path.join(getDataDir(), "metrics.db"), { readonly: true });
  try {
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM cli_usage_invocations").get();
    await Promise.all(
      Array.from(
        { length: INVOCATIONS },
        () =>
          new Promise<void>((resolve, reject) => {
            const child = spawn("bun", [CLI, "--version"], { env: { ...process.env }, stdio: "ignore" });
            child.on("error", reject);
            child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
          }),
      ),
    );
  } finally {
    reader.close();
  }
  const first = report(["--source", "unknown"]);
  const second = report(["--source", "unknown"]);
  const version = (
    rows: Array<{
      dimensions: { command: string[]; arguments: Array<{ name: string }> };
      attempts: number;
      key: string;
    }>,
  ) => rows.filter((row) => row.dimensions.command.length === 0);
  const db = openDatabase(path.join(getDataDir(), "metrics.db"), { readonly: true });
  try {
    const stored = (
      db
        .prepare(
          "SELECT count(*) AS n FROM cli_usage_invocations WHERE json_array_length(json_extract(data, '$.command')) = 0",
        )
        .get() as { n: number }
    ).n;
    // Capture waits at most 250 ms (`openUsage`), so a contended write may be dropped by design. Under WAL the
    // first concurrent writer always commits beside the open reader; under a rollback journal none of them can.
    expect(stored).toBeGreaterThan(1);
    expect(stored).toBeLessThanOrEqual(INVOCATIONS + 1);
    expect(version(first.aggregates).reduce((sum, row) => sum + row.attempts, 0)).toBe(stored);
    const merged = new Map([...first.aggregates, ...second.aggregates].map((row) => [row.key, row]));
    expect(version([...merged.values()]).reduce((sum, row) => sum + row.attempts, 0)).toBe(stored);
    expect(new Set(second.details.map((row: { id: string }) => row.id)).size).toBe(second.details.length);
  } finally {
    db.close();
  }
}, 60_000);

test("retention expires detail without losing durable counts and unavailable capture preserves exits", () => {
  sandbox();
  expect(cli(["--version"]).status).toBe(0);
  const db = openDatabase(path.join(getDataDir(), "metrics.db"));
  db.prepare("UPDATE cli_usage_invocations SET ts='2000-01-01T00:00:00.000Z'").run();
  db.close();
  expect(cli(["--version"]).status).toBe(0);
  const result = report();
  expect(result.details).toHaveLength(2);
  expect(
    result.aggregates
      .filter((row: { dimensions: { command: string[] } }) => row.dimensions.command.length === 0)
      .reduce((sum: number, row: { attempts: number }) => sum + row.attempts, 0),
  ).toBe(2);
  const blocker = path.join(getDataDir(), "blocker");
  fs.writeFileSync(blocker, "file");
  const outcome = cli(["--version"], { ...process.env, AKM_DATA_DIR: blocker });
  expect(outcome.status).toBe(0);
  expect(outcome.stderr).toBe("");
});

test("existing doctor metrics output remains a single report", () => {
  sandbox();
  const result = cli(["doctor", "metrics", "--since", "7d", "--format", "json"]);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).shape).toBe("metrics");
  expect(cli(["doctor", "metrics", "--since", "7d", "usage"]).status).toBe(2);
  expect(cli(["doctor", "metrics", "--format", "json", "usage"]).status).toBe(0);
  expect(cli(["doctor", "metrics", "usage", "--source", "typo"]).status).toBe(2);
  expect(cli(["doctor", "metrics", "usage", "--since", "7d", "--until", "30d"]).status).toBe(2);
});

test("catchable cancellation finalizes once and abrupt kill remains unfinished", async () => {
  const storage = sandbox();
  const envDir = path.join(storage.stashDir, "env");
  fs.mkdirSync(envDir, { recursive: true });
  fs.writeFileSync(path.join(envDir, "cancel.env"), "EXAMPLE=value\n");
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    const child = spawn(
      "bun",
      [CLI, "env", "run", "env/cancel", "--", "bun", "-e", "console.log('READY');setTimeout(()=>{},2000)"],
      { env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("child did not start")), 10000);
        child.stdout.on("data", (data) => {
          if (String(data).includes("READY")) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.once("error", reject);
      });
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill(signal);
      await exited;
    } finally {
      // env run may have been hard-killed before forwarding the signal.
      child.kill("SIGKILL");
    }
  }
  const result = report();
  const envRuns = result.details.filter((row: { command: string[] }) => row.command.join(" ") === "env run");
  expect(envRuns).toHaveLength(2);
  expect(envRuns.map((row: { category: string }) => row.category).sort()).toEqual(["cancelled", "unfinished"]);
  expect(envRuns.find((row: { category: string }) => row.category === "cancelled").exitCode).toBe(143);
});

test("every declared command-tree help route records exactly one redacted attempt", async () => {
  sandbox();
  const paths: string[][] = [];
  function walk(command: UsageCommand, commandPath: string[]) {
    paths.push(commandPath);
    for (const [name, child] of Object.entries(command.subCommands ?? {})) walk(child, [...commandPath, name]);
  }
  walk(main as UsageCommand, []);
  // Capture is fail-open (250 ms busy budget), so processes sharing one metrics.db may drop rows under load, by
  // design. Each worker gets its own data dir: the routes still run four at a time, with nothing to contend over.
  let next = 0;
  const workers = Array.from({ length: 4 }, (_, index) => ({
    env: { ...process.env, AKM_DATA_DIR: path.join(getDataDir(), `worker-${index}`) },
    routes: 0,
  }));
  await Promise.all(
    workers.map(async (worker) => {
      while (next < paths.length) {
        const commandPath = paths[next++]!;
        worker.routes++;
        await new Promise<void>((resolve, reject) => {
          const child = spawn("bun", [CLI, ...commandPath, "--help"], { env: worker.env, stdio: "ignore" });
          child.once("error", reject);
          child.once("exit", (code) =>
            code === 0 ? resolve() : reject(new Error(`${commandPath.join(" ")}: ${code}`)),
          );
        });
      }
    }),
  );
  expect(workers.reduce((sum, worker) => sum + worker.routes, 0)).toBe(paths.length);
  for (const worker of workers) {
    // One row per route, plus the report's own invocation.
    const result = report([], worker.env);
    expect(result.details).toHaveLength(worker.routes + 1);
    expect(result.details.filter((row: { category: string }) => row.category === "success")).toHaveLength(
      worker.routes,
    );
    expect(result.aggregates.reduce((sum: number, row: { attempts: number }) => sum + row.attempts, 0)).toBe(
      worker.routes + 1,
    );
  }
}, 120000);

test("writer contention has a bounded fail-open budget", () => {
  sandbox();
  const baselineStart = Date.now();
  expect(cli(["--version"]).status).toBe(0);
  const baselineMs = Date.now() - baselineStart;
  const db = openDatabase(path.join(getDataDir(), "metrics.db"));
  try {
    db.exec("BEGIN IMMEDIATE");
    const lockedStart = Date.now();
    const result = cli(["--version"]);
    const lockedMs = Date.now() - lockedStart;
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    // The SQLite busy budget is 250 ms; allow process-start and scheduler
    // variation while still rejecting an unbounded lock retry loop.
    expect(lockedMs - baselineMs).toBeLessThan(2000);
  } finally {
    db.exec("ROLLBACK");
    db.close();
  }
});

test("run resolves colliding asset inputs against its selected executor in details and aggregates", () => {
  const storage = sandbox();
  writeSandboxConfig({
    bundles: { fixture: { path: storage.stashDir, adapter: "akm" } },
  });
  fs.mkdirSync(path.join(storage.stashDir, "tasks"), { recursive: true });
  fs.mkdirSync(path.join(storage.stashDir, "workflows"), { recursive: true });
  fs.writeFileSync(
    path.join(storage.stashDir, "tasks/check.yml"),
    `version: 4
run: printf task-ok
shell: sh
inputs:
  prompt: { type: string }
  agent: { type: string }
  cwd: { type: string }
`,
  );
  fs.writeFileSync(
    path.join(storage.stashDir, "workflows/check.md"),
    `---
type: workflow
params:
  prompt: { type: string }
  agent: { type: string }
  cwd: { type: string }
steps:
  - id: execute
    unit:
      exec:
        command: ["sh", "-c", "printf workflow-ok"]
---
## execute
Execute without a model.
`,
  );
  for (const ref of ["fixture//tasks/check", "fixture//tasks/check", "fixture//workflows/check"]) {
    const result = cli(["run", ref, "--prompt=PRIVATE_PROMPT", "--agent=PRIVATE_INPUT", "--cwd=PRIVATE_WORKSPACE"]);
    expect(result.status, result.stderr).toBe(0);
  }
  const result = report();
  const runs = result.details.filter((row: { command: string[] }) => row.command[0] === "run");
  expect(runs).toHaveLength(3);
  for (const run of runs) {
    expect(run.arguments.filter((arg: { kind: string }) => arg.kind === "asset-input")).toHaveLength(3);
    expect(run.arguments.filter((arg: { kind: string }) => arg.kind === "positional")).toHaveLength(1);
    expect(run.arguments.every((arg: { value: unknown }) => arg.value === "[redacted]")).toBe(true);
  }
  const aggregates = result.aggregates.filter(
    (row: { dimensions: { command: string[] } }) => row.dimensions.command[0] === "run",
  );
  expect(aggregates).toHaveLength(2); // task id and workflow target are distinct positional roles
  expect(aggregates.reduce((sum: number, row: { attempts: number }) => sum + row.attempts, 0)).toBe(3);
  for (const aggregate of aggregates) {
    expect(aggregate.completed).toBe(aggregate.attempts);
    expect(aggregate.unfinished).toBe(0);
    expect(aggregate.dimensions.arguments.filter((arg: { kind: string }) => arg.kind === "asset-input")).toHaveLength(
      3,
    );
  }
  expect(
    aggregates.find((row: { outcomes: Record<string, number> }) => row.outcomes["success:0:task"])?.outcomes,
  ).toEqual({ "success:0:task": 2 });
  expect(
    aggregates.find((row: { outcomes: Record<string, number> }) => row.outcomes["success:0:workflow"])?.outcomes,
  ).toEqual({ "success:0:workflow": 1 });
  expect(
    result.details.filter((row: { command: string[] }) => ["task run", "workflow run"].includes(row.command.join(" "))),
  ).toHaveLength(0);
  expect(JSON.stringify(result)).not.toContain("PRIVATE_");
});

test("unsupported memory and session run attempts retain their resolved type", () => {
  const storage = sandbox();
  writeSandboxConfig({
    bundles: { fixture: { path: storage.stashDir, adapter: "akm" } },
  });
  for (const [directory, type] of [
    ["memories", "memory"],
    ["sessions/codex", "session"],
  ]) {
    fs.mkdirSync(path.join(storage.stashDir, directory!), { recursive: true });
    fs.writeFileSync(
      path.join(storage.stashDir, directory!, "private.md"),
      `---\ntype: ${type}\n---\nPRIVATE_CONTENT\n`,
    );
    const result = cli(["run", `fixture//${directory}/private`]);
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
  }
  const result = report();
  const runs = result.details.filter((row: { command: string[] }) => row.command[0] === "run");
  expect(runs.map((row: { assetType: string }) => row.assetType).sort()).toEqual(["memory", "session"]);
  expect(runs.every((row: { category: string }) => row.category === "usage")).toBe(true);
  expect(JSON.stringify(result)).not.toContain("PRIVATE_CONTENT");
});

test("legacy scheduler context selects usage storage before capture and retains the original command arguments", () => {
  const storage = sandbox();
  const scheduledData = path.join(storage.root, "scheduled-data");
  const descriptor = path.join(storage.root, "PRIVATE_CONTEXT_PATH.json");
  fs.mkdirSync(path.join(storage.stashDir, "tasks"), { recursive: true });
  fs.writeFileSync(path.join(storage.stashDir, "tasks/check.yml"), "version: 4\nrun: printf task-ok\nshell: sh\n");
  fs.writeFileSync(descriptor, JSON.stringify({ environment: { AKM_DATA_DIR: scheduledData } }));
  const executed = cli(["--scheduler-context", descriptor, "task", "run", "tasks/check", "--scheduled"]);
  expect(executed.status, executed.stderr).toBe(0);
  expect(fs.existsSync(path.join(getDataDir(), "metrics.db"))).toBe(false);
  const captured = cli(["doctor", "metrics", "usage", "--export"], { ...process.env, AKM_DATA_DIR: scheduledData });
  expect(captured.status, captured.stderr).toBe(0);
  const result = JSON.parse(captured.stdout);
  const scheduled = result.details.find((row: { command: string[] }) => row.command.join(" ") === "task run");
  expect(scheduled).toMatchObject({ command: ["task", "run"], exitCode: 0, category: "success" });
  expect(scheduled.arguments.find((arg: { name: string }) => arg.name === "scheduler-context")).toMatchObject({
    kind: "string",
    value: "[redacted]",
    explicit: true,
  });
  expect(JSON.stringify(result)).not.toContain("PRIVATE_CONTEXT_PATH");
  expect(JSON.stringify(result)).not.toContain(scheduledData);
  const invalid = cli([
    "--scheduler-context",
    path.join(storage.root, "absent.json"),
    "task",
    "run",
    "tasks/check",
    "--scheduled",
  ]);
  expect(invalid.status).toBe(78);
  const failed = report().details.find((row: { command: string[] }) => row.command.join(" ") === "task run");
  expect(failed).toMatchObject({ category: "config", exitCode: 78 });
});

test("usage keeps root config selection separate from dynamic leaf config input", () => {
  const root = {
    args: { config: { type: "string" } },
    subCommands: {
      run: { configFile: false as const, args: { ref: { type: "positional" }, format: { type: "string" } } },
    },
  };
  const usage = describeUsage(root, ["--config", "PRIVATE_FILE", "run", "tasks/check", "--config", "PRIVATE_INPUT"]);
  expect(usage.command).toEqual(["run"]);
  expect(usage.arguments).toEqual([
    { name: "config", spelling: "--config", kind: "string", explicit: true, negated: false, value: "[redacted]" },
    { name: "ref", spelling: "positional", kind: "positional", explicit: true, value: "[redacted]" },
    {
      name: "[unknown]",
      spelling: "[redacted]",
      kind: "asset-input",
      explicit: true,
      negated: false,
      value: "[redacted]",
    },
  ]);
  expect(JSON.stringify(usage)).not.toContain("PRIVATE_");
});

test("usage command discovery honors inherited config value arity between groups", () => {
  const root = {
    args: { config: { type: "string" } },
    subCommands: { config: { subCommands: { path: { args: {} } } } },
  };
  const usage = describeUsage(root, ["config", "--config", "PRIVATE_FILE", "path"]);
  expect(usage.command).toEqual(["config", "path"]);
  expect(usage.arguments).toEqual([
    { name: "config", spelling: "--config", kind: "string", explicit: true, negated: false, value: "[redacted]" },
  ]);
  expect(JSON.stringify(usage)).not.toContain("PRIVATE_FILE");
});

test("usage observers preserve a host-owned once signal handler and its asynchronous cleanup", async () => {
  const storage = sandbox();
  const marker = path.join(storage.root, "host-cleanup");
  const entry = path.join(storage.root, "host-entry.ts");
  fs.mkdirSync(path.join(storage.stashDir, "env"), { recursive: true });
  fs.writeFileSync(path.join(storage.stashDir, "env/cancel.env"), "EXAMPLE=value\n");
  fs.writeFileSync(
    entry,
    [
      `import { runCli } from ${JSON.stringify(CLI)};`,
      'import fs from "node:fs";',
      'process.once("SIGTERM", () => {',
      `  setTimeout(() => { fs.writeFileSync(${JSON.stringify(marker)}, "cleaned"); process.exitCode = 23; }, 50);`,
      "});",
      "await runCli();",
    ].join("\n"),
  );
  const child = spawn(
    "bun",
    [
      entry,
      "env",
      "run",
      "env/cancel",
      "--",
      "bun",
      "-e",
      "console.log('READY', process.pid);setTimeout(()=>{},30000)",
    ],
    {
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    const grandchild = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("child did not start")), 10000);
      child.stdout.on("data", (data) => {
        const ready = /READY (\d+)/.exec(String(data));
        if (ready) {
          clearTimeout(timer);
          resolve(Number(ready[1]));
        }
      });
      child.once("error", reject);
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    const sent = Date.now();
    child.kill("SIGTERM");
    expect(await exited).toEqual({ code: 23, signal: null });
    expect(Date.now() - sent).toBeLessThan(10000);
    expect(fs.readFileSync(marker, "utf8")).toBe("cleaned");
    // The host kept its handler and its exit code, and akm still stopped the child it started.
    expect(() => process.kill(grandchild, 0)).toThrow();
  } finally {
    child.kill("SIGKILL");
  }
}, 20000);

const usageFile = () => path.join(getDataDir(), "metrics.db");

test("--read-only records nothing; help, version and info are still counted", () => {
  sandbox();
  const result = cli(["doctor", "--read-only", "--no-probe", "--format", "json", "--quiet"]);
  expect(result.status).toBeLessThanOrEqual(1);
  expect(fs.existsSync(usageFile())).toBe(false);
  for (const args of [["--version"], ["--help"], ["info"]]) {
    cli(args);
    expect(fs.existsSync(usageFile()), args.join(" ")).toBe(true);
    fs.rmSync(usageFile(), { force: true });
  }
});

function treeHash(...roots: string[]): string[] {
  const out: string[] = [];
  const walk = (entry: string) => {
    if (!fs.existsSync(entry)) return;
    const stat = fs.lstatSync(entry);
    if (stat.isDirectory()) {
      out.push(`${entry}/`);
      for (const name of fs.readdirSync(entry).sort()) walk(path.join(entry, name));
    } else {
      out.push(`${entry} ${new Bun.CryptoHasher("sha256").update(fs.readFileSync(entry)).digest("hex")}`);
    }
  };
  for (const root of roots) walk(root);
  return out;
}

test("migrate status --read-only writes nothing, with and without an existing metrics.db", () => {
  const storage = sandbox();
  const roots = [storage.configDir, storage.dataDir, storage.stateDir];
  // No metrics.db and no config directory yet: the plan must not create either.
  fs.rmSync(getConfigDir(), { recursive: true, force: true });
  let before = treeHash(...roots);
  let result = cli(["migrate", "status", "--read-only", "--format", "json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).status).toBe("current");
  expect(fs.existsSync(usageFile())).toBe(false);
  expect(treeHash(...roots)).toEqual(before);
  // An existing metrics.db is left byte-for-byte alone.
  expect(cli(["--version"]).status).toBe(0);
  expect(fs.existsSync(usageFile())).toBe(true);
  before = treeHash(...roots);
  result = cli(["migrate", "status", "--read-only", "--format", "json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(treeHash(...roots)).toEqual(before);
  // Without the flag the invocation is recorded as before.
  expect(cli(["migrate", "status", "--format", "json"]).status).toBe(0);
  expect(treeHash(...roots)).not.toEqual(before);
});

test("usage.capture: false turns capture off; a broken or odd config keeps it on", () => {
  sandbox();
  const configFile = path.join(getConfigDir(), "config.json");
  fs.mkdirSync(getConfigDir(), { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify({ usage: { capture: false } }));
  expect(cli(["--version"]).status).toBe(0);
  expect(fs.existsSync(usageFile())).toBe(false);
  // Selected with --config too.
  expect(cli(["--config", configFile, "--version"]).status).toBe(0);
  expect(fs.existsSync(usageFile())).toBe(false);
  for (const text of [
    "{broken",
    JSON.stringify({ usage: { capture: "no" } }),
    JSON.stringify({ usage: { capture: true } }),
  ]) {
    fs.writeFileSync(configFile, text);
    cli(["--version"]);
    expect(fs.existsSync(usageFile()), text).toBe(true);
    fs.rmSync(usageFile(), { force: true });
  }
});

test("usage tables coexist with 0.11's metrics.db: own names, no user_version, no schema_migrations ledger", () => {
  sandbox();
  const file = path.join(getDataDir(), "metrics.db");
  // A metrics.db as 0.11 creates it: a schema_migrations ledger and rollup tables.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const seed = openDatabase(file);
  seed.exec(
    "CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now'))); INSERT INTO schema_migrations(id) VALUES ('001-metrics-baseline'); CREATE TABLE usage_daily (day TEXT);",
  );
  seed.close();
  expect(cli(["--version"]).status).toBe(0);
  const db = openDatabase(file);
  const tables = (
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]
  ).map((row) => row.name);
  expect(tables).toEqual([
    "cli_usage_aggregates",
    "cli_usage_invocations",
    "cli_usage_meta",
    "schema_migrations",
    "usage_daily",
  ]);
  expect((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(0);
  expect(db.prepare("SELECT id FROM schema_migrations").all()).toEqual([{ id: "001-metrics-baseline" }]);
  db.close();
  expect(report().details.length).toBeGreaterThan(0);
});

test("usage source: an explicit AKM_EVENT_SOURCE wins, a detected harness is agent, a terminal is user, otherwise unknown", () => {
  expect(resolveCliUsageSource({})).toBe("unknown");
  expect(resolveCliUsageSource({}, true)).toBe("user");
  expect(resolveCliUsageSource({ CLAUDE_CODE_SESSION_ID: "s1" }, true)).toBe("agent");
  expect(resolveCliUsageSource({ AKM_EVENT_SOURCE: "unknown" }, true)).toBe("unknown");
  expect(resolveCliUsageSource({ CLAUDE_CODE_SESSION_ID: "s1" })).toBe("agent");
  expect(resolveCliUsageSource({ AKM_AGENT_HARNESS: "opencode" })).toBe("agent");
  expect(resolveCliUsageSource({ CLAUDE_CODE_SESSION_ID: "s1", AKM_EVENT_SOURCE: "task" })).toBe("task");
  expect(resolveCliUsageSource({ CLAUDE_CODE_SESSION_ID: "s1", AKM_EVENT_SOURCE: "bogus" })).toBe("agent");
});

test("a CLI run under a harness records source agent", () => {
  sandbox();
  const env = { ...process.env, AKM_EVENT_SOURCE: undefined, AKM_AGENT_HARNESS: "opencode" };
  expect(cli(["--version"], env).status).toBe(0);
  const rows = report().details.filter((row: { command: string[] }) => row.command.length === 0);
  expect(rows).toHaveLength(1);
  expect(rows[0].source).toBe("agent");
});

test("harness id is recorded in details and aggregates only when detected; old rows still report", () => {
  sandbox();
  const base = { ...process.env, AKM_EVENT_SOURCE: undefined, AKM_AGENT_HARNESS: undefined };
  expect(cli(["--version"], { ...base, AKM_AGENT_HARNESS: "opencode" }).status).toBe(0);
  expect(cli(["--version"], base).status).toBe(0);
  const result = report();
  const roots = result.details.filter((row: { command: string[] }) => row.command.length === 0);
  const withHarness = roots.find((row: { harness?: string }) => row.harness !== undefined);
  const without = roots.find((row: { harness?: string }) => row.harness === undefined);
  expect(withHarness).toMatchObject({ source: "agent", harness: "opencode" });
  expect(without).toBeDefined();
  expect("harness" in without).toBe(false);
  const aggs = result.aggregates.filter(
    (row: { dimensions: { command: string[] } }) => row.dimensions.command.length === 0,
  );
  expect(aggs).toHaveLength(2);
  expect(
    aggs.filter((row: { dimensions: { harness?: string } }) => row.dimensions.harness === "opencode"),
  ).toHaveLength(1);
  const plain = aggs.find((row: { dimensions: { harness?: string } }) => !("harness" in row.dimensions));
  // The no-harness aggregate identity is exactly the pre-change shape (no harness key).
  expect(plain.key).not.toContain("harness");
  expect(Object.keys(plain.dimensions).slice(0, 3)).toEqual(["day", "version", "source"]);

  // A row written before this field existed (same shape, no harness) reads alongside new rows.
  const db = openDatabase(path.join(getDataDir(), "metrics.db"));
  const old = JSON.parse(JSON.stringify(without));
  old.id = "00000000-old";
  db.prepare("INSERT INTO cli_usage_invocations(id,ts,aggregate_key,data) VALUES (?,?,?,?)").run(
    old.id,
    old.ts,
    plain.key,
    JSON.stringify({ ...old, durationMs: undefined, exitCode: undefined, category: undefined }),
  );
  db.close();
  const mixed = report();
  const ids = mixed.details.filter((row: { command: string[] }) => row.command.length === 0);
  expect(ids).toHaveLength(3);
  expect(ids.filter((row: { harness?: string }) => row.harness === "opencode")).toHaveLength(1);
  expect(ids.filter((row: { harness?: string }) => row.harness === undefined)).toHaveLength(2);
  expect(mixed.schemaVersion).toBe(1);
});

test("a corrupt usage store is reported by bare akm doctor and is not recreated", () => {
  sandbox();
  const store = path.join(getDataDir(), "metrics.db");
  fs.mkdirSync(path.dirname(store), { recursive: true });
  fs.writeFileSync(store, "this is not a sqlite database".repeat(200));
  const before = fs.readFileSync(store);
  const result = cli(["doctor", "--no-probe", "--format", "json"]);
  const advisories = JSON.parse(result.stdout).advisories as Array<{ name: string; status: string }>;
  expect(advisories.find((a) => a.name === "cli-usage-store")?.status).toBe("warn");
  expect(fs.readFileSync(store).equals(before)).toBe(true);
});

test("a healthy or absent usage store adds no doctor advisory", () => {
  sandbox();
  const quiet = () =>
    (JSON.parse(cli(["doctor", "--no-probe", "--format", "json"]).stdout).advisories as Array<{ name: string }>).some(
      (a) => a.name === "cli-usage-store",
    );
  expect(quiet()).toBe(false);
  expect(cli(["--version"]).status).toBe(0);
  expect(quiet()).toBe(false);
});

test("a run the scheduler started is source task: task dispatch, run --scheduled and task run --scheduled", async () => {
  const usage = (...own: string[]) => describeUsage(main as UsageCommand, own);
  expect(resolveCliUsageSource({}, false, usage("task", "dispatch"))).toBe("task");
  expect(resolveCliUsageSource({}, false, usage("run", "stash//tasks/nightly", "--scheduled"))).toBe("task");
  expect(resolveCliUsageSource({}, false, usage("task", "run", "nightly", "--scheduled"))).toBe("task");
  expect(resolveCliUsageSource({}, true, usage("task", "run", "nightly", "--scheduled"))).toBe("task");
  // Not scheduled: as before.
  expect(resolveCliUsageSource({}, false, usage("task", "run", "nightly"))).toBe("unknown");
  expect(resolveCliUsageSource({}, false, usage("task", "run", "nightly", "--scheduled=false"))).toBe("unknown");
  // An explicit AKM_EVENT_SOURCE still wins.
  expect(resolveCliUsageSource({ AKM_EVENT_SOURCE: "improve" }, false, usage("task", "dispatch"))).toBe("improve");
});

/** One in-process invocation of `own`, finished with `exitCode`; `during` runs between start and finish. */
async function invoke(own: string[], exitCode: number, during = () => {}) {
  const before = process.exitCode;
  const finish = await startUsage(main as UsageCommand, own, 0, "0.10.0");
  during();
  process.exitCode = exitCode;
  try {
    finish();
  } finally {
    // Bun ignores `process.exitCode = undefined`, so restoring a never-set code takes 0.
    process.exitCode = before ?? 0;
  }
}

test("only error categories are failures: a health warning is counted as its outcome, not a failure", async () => {
  sandbox();
  await invoke(["doctor"], 4);
  await invoke(["doctor"], 1);
  const [row] = readUsage().aggregates;
  expect(row).toMatchObject({ attempts: 2, completed: 2, failures: 1 });
  expect(row?.outcomes).toEqual({ "health-warning:4:unresolved": 1, "general:1:unresolved": 1 });
});

test("the error's closed code is kept on the invocation and its outcome; any other string is not", async () => {
  sandbox();
  await invoke(["search", "q"], 2, () => setUsageErrorCode("INVALID_FLAG_VALUE"));
  await invoke(["search", "q"], 2, () => setUsageErrorCode("RESOURCE_ALREADY_EXISTS"));
  await invoke(["search", "q"], 1, () => setUsageErrorCode("ACME_CHILD_CODE")); // a child's code akm does not define
  await invoke(["search", "q"], 0, () => setUsageErrorCode("INVALID_FLAG_VALUE")); // recovered: a success keeps none
  const usage = readUsage();
  // Invocations in the same millisecond come back in id order, which is random: compare them as a set.
  expect(usage.details.map((row) => `${row.exitCode}:${row.errorCode}`).sort()).toEqual([
    "0:undefined",
    "1:undefined",
    "2:INVALID_FLAG_VALUE",
    "2:RESOURCE_ALREADY_EXISTS",
  ]);
  expect(usage.aggregates[0]?.outcomes).toEqual({
    "usage:2:unresolved:INVALID_FLAG_VALUE": 1,
    "usage:2:unresolved:RESOURCE_ALREADY_EXISTS": 1,
    "general:1:unresolved": 1,
    "success:0:unresolved": 1,
  });
  expect(JSON.stringify(usage)).not.toContain("ACME");
});

test("a CLI error records its code: an unknown flag is UNKNOWN_FLAG", () => {
  sandbox();
  expect(cli(["show", "x", "--no-such-flag"]).status).toBe(2);
  const [row] = report().details.filter((detail: { command: string[] }) => detail.command[0] === "show");
  expect(row).toMatchObject({ category: "usage", exitCode: 2, errorCode: "UNKNOWN_FLAG" });
});

test("notes from akm's closed list are kept on the outcome, with or without an error code; any other is not", async () => {
  sandbox();
  await invoke(["search", "q"], 0, () => noteUsage("results_none", "ACME_PRIVATE_NOTE"));
  await invoke(["upgrade"], 1, () => noteUsage("plugin_codex_failed", "install_bun"));
  await invoke(["upgrade"], 2, () => {
    setUsageErrorCode("INVALID_FLAG_VALUE");
    noteUsage("migration_blocked");
  });
  await invoke(["upgrade"], 0); // notes are taken by the run that added them: none carry over
  const outcomes = Object.assign({}, ...readUsage().aggregates.map((row) => row.outcomes));
  expect(outcomes).toEqual({
    "success:0:unresolved::results_none": 1,
    "general:1:unresolved::install_bun+plugin_codex_failed": 1,
    "usage:2:unresolved:INVALID_FLAG_VALUE:migration_blocked": 1,
    "success:0:unresolved": 1,
  });
  expect(JSON.stringify(readUsage())).not.toContain("ACME");
});

test("akm upgrade's result is noted: upgraded, how akm is installed, the migration, and each plugin's outcome", () => {
  takeUsageOutcome();
  noteUpgrade({
    currentVersion: "1",
    newVersion: "2",
    upgraded: true,
    installMethod: "bun",
    migration: { status: "current" },
    plugins: [
      { harness: "claude-code", outcome: "failed", message: "PRIVATE_MESSAGE" },
      { harness: "opencode-v2", outcome: "deferred" },
    ],
  });
  expect(takeUsageOutcome().notes).toEqual([
    "install_bun",
    "migration_current",
    "plugin_claude-code_failed",
    "plugin_opencode-v2_deferred",
    "upgraded",
  ]);
});

test("a crash keeps its cause from closed lists only, never its message", async () => {
  const errno = Object.assign(new Error("PRIVATE_PATH /home/x"), { code: "ENOENT" });
  expect(crashCause(errno)).toBe("ENOENT");
  expect(crashCause(Object.assign(new Error("x"), { code: "SQLITE_CONSTRAINT_UNIQUE" }))).toBe("SQLITE_CONSTRAINT"); // Bun
  expect(crashCause(Object.assign(new Error("x"), { code: "ERR_SQLITE_ERROR", errcode: 517 }))).toBe("SQLITE_BUSY"); // Node
  expect(crashCause(new TypeError("PRIVATE"))).toBe("TypeError");
  expect(crashCause(Object.assign(new Error("x"), { code: "ACME_PRIVATE" }))).toBe("Error");
  class AcmePrivateError extends Error {
    override name = "AcmePrivateError";
  }
  expect(crashCause(new AcmePrivateError("x"))).toBe("other");
  expect(crashCause("PRIVATE string")).toBe("other");

  sandbox();
  await invoke(["search", "q"], 70, () => setUsageError(new TypeError("PRIVATE_MESSAGE")));
  await invoke(["search", "q"], 70, () => setUsageError(errno, "uncaught"));
  await invoke(["search", "q"], 70, () => setUsageError("PRIVATE_REASON", "unhandled"));
  await invoke(["search", "q"], 78, () => setUsageError(new ConfigError("PRIVATE", "INVALID_CONFIG_FILE")));
  expect(readUsage().aggregates[0]?.outcomes).toEqual({
    "internal:70:unresolved::cause_TypeError": 1,
    "internal:70:unresolved::cause_ENOENT+crash_uncaught": 1,
    "internal:70:unresolved::cause_other+crash_unhandled": 1,
    "config:78:unresolved:INVALID_CONFIG_FILE": 1,
  });
  expect(JSON.stringify(readUsage())).not.toContain("PRIVATE");
});

test("an uncaught exception is recorded with its cause by the CLI's own handler", () => {
  sandbox();
  fs.mkdirSync(getDataDir(), { recursive: true });
  const dir = fs.mkdtempSync(path.join(getDataDir(), "crash-"));
  const harness = path.join(dir, "harness.ts");
  const src = path.resolve(import.meta.dir, "../../src");
  fs.writeFileSync(
    harness,
    [
      `import { loadInvokedCommand, main } from ${JSON.stringify(path.join(src, "cli.ts"))};`,
      `import { startUsage } from ${JSON.stringify(path.join(src, "cli/usage.ts"))};`,
      `await loadInvokedCommand(["bun", "akm", "search", "q"]);`,
      `await startUsage(main, ["search", "q"], 0, "0.10.0");`,
      `setTimeout(() => { throw new RangeError("PRIVATE_MESSAGE"); }, 0);`,
    ].join("\n"),
  );
  const crashed = spawnSync("bun", [harness], { encoding: "utf8", env: { ...process.env }, timeout: 30000 });
  expect(crashed.status, crashed.stderr).toBe(70);
  expect(readUsage().aggregates[0]?.outcomes).toEqual({ "internal:70:unresolved::cause_RangeError+crash_uncaught": 1 });
  expect(JSON.stringify(readUsage())).not.toContain("PRIVATE");
});

test("a program akm ran that failed is counted as child, not as akm's own exit class", async () => {
  sandbox();
  // Bun ignores `process.exitCode = undefined` (invoke's reset), so each run starts from 0, as `akm run` does.
  const child = (code: number) => () => {
    process.exitCode = 0;
    reportChildExit(code);
  };
  for (const code of [1, 2, 70]) await invoke(["exec"], code, child(code));
  await invoke(["exec"], 0, child(0));
  await invoke(["exec"], 78, () => {
    process.exitCode = 78; // akm failed first: a later child result never takes it over
    reportChildExit(3);
  });
  const [row] = readUsage().aggregates;
  expect(row).toMatchObject({ attempts: 5, failures: 4 });
  expect(row?.outcomes).toEqual({
    "child:1:unresolved": 1,
    "child:2:unresolved": 1,
    "child:70:unresolved": 1,
    "success:0:unresolved": 1,
    "config:78:unresolved": 1,
  });
});

test("a script run records its type, and a script or task process that fails is a child failure", () => {
  const storage = sandbox();
  writeSandboxConfig({ bundles: { fixture: { path: storage.stashDir, adapter: "akm" } } });
  fs.mkdirSync(path.join(storage.stashDir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(storage.stashDir, "tasks"), { recursive: true });
  fs.writeFileSync(path.join(storage.stashDir, "scripts/fail.sh"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  fs.writeFileSync(path.join(storage.stashDir, "scripts/ok.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(storage.stashDir, "tasks/fails.yml"), "version: 4\nrun: exit 3\nshell: sh\n");
  expect(cli(["index"]).status).toBe(0);
  expect(cli(["run", "fixture//scripts/ok.sh"]).status).toBe(0);
  expect(cli(["run", "fixture//scripts/fail.sh"]).status).toBe(2);
  expect(cli(["run", "fixture//tasks/fails"]).status).toBe(1);
  const outcomes = Object.assign(
    {},
    ...report()
      .aggregates.filter((each: { dimensions: { command: string[] } }) => each.dimensions.command[0] === "run")
      .map((each: { outcomes: Record<string, number> }) => each.outcomes),
  );
  expect(outcomes).toEqual({ "success:0:script": 1, "child:2:script": 1, "child:1:task": 1 });
});

test("a search that finds nothing is noted results_none", () => {
  const storage = sandbox();
  writeSandboxConfig({ bundles: { fixture: { path: storage.stashDir, adapter: "akm" } } });
  fs.mkdirSync(storage.stashDir, { recursive: true });
  const searched = cli(["search", "PRIVATE_QUERY_NOTHING_MATCHES", "--format", "json"]);
  expect(searched.status, searched.stderr).toBe(0);
  const [row] = report().aggregates.filter((each: { dimensions: { command: string[] } }) =>
    each.dimensions.command.includes("search"),
  );
  expect(row.outcomes).toEqual({ "success:0:unresolved::results_none": 1 });
  expect(JSON.stringify(report())).not.toContain("PRIVATE_QUERY");
});

test("an unknown flag akm declares on another command is named; any other unknown spelling is not", () => {
  sandbox();
  expect(cli(["show", "x", "--api-key-env", "PRIVATE_VALUE"]).status).toBe(2);
  expect(cli(["show", "x", "--private-made-up-flag"]).status).toBe(2);
  const spellings = report()
    .details.filter((row: { command: string[] }) => row.command[0] === "show")
    .flatMap((row: { arguments: Array<{ name: string; spelling: string }> }) =>
      row.arguments.filter((a) => a.name === "[unknown]").map((a) => a.spelling),
    )
    .sort();
  expect(spellings).toEqual(["--api-key-env", "[redacted]"]);
  expect(JSON.stringify(report())).not.toContain("PRIVATE_");
});

test("the Deprecated backups prune is recorded as doctor backups prune, with the typed command kept", () => {
  sandbox();
  expect(cli(["backups", "prune", "--dry-run"]).status).toBe(0);
  const row = report().details.find(
    (detail: { invokedCommand: string[] }) => detail.invokedCommand.join(" ") === "backups prune",
  );
  expect(row).toMatchObject({ command: ["doctor", "backups", "prune"], invokedCommand: ["backups", "prune"] });
});

test("Deprecated use and the running task's ref are kept on the invocation only, and grouped by task", () => {
  sandbox();
  const env = { ...process.env, AKM_TASK_REF: "fixture//tasks/nightly" };
  expect(cli(["judge", "--list"], env).status).toBe(0); // Deprecated command
  expect(cli(["doctor", "judge", "--list"], env).status).toBe(0); // its replacement, the same definition
  expect(cli(["judge", "--list"]).status).toBe(0); // outside a task
  const result = report();
  const detail = (command: string[], task?: string) =>
    result.details.find(
      (row: { invokedCommand: string[]; task?: string }) =>
        row.invokedCommand.join(" ") === command.join(" ") && row.task === task,
    );
  expect(detail(["judge"], "fixture//tasks/nightly")).toMatchObject({ deprecated: { command: true, flags: [] } });
  expect(detail(["doctor", "judge"], "fixture//tasks/nightly")?.deprecated).toBeUndefined();
  expect(detail(["judge"])).toMatchObject({ deprecated: { command: true } });
  expect(result.deprecatedByTask).toEqual({
    "fixture//tasks/nightly": { calls: 1, commands: { judge: 1 }, flags: {} },
    "[none]": { calls: 1, commands: { judge: 1 }, flags: {} },
  });
  // Never an aggregate's dimension, so nothing the daily report reads carries it.
  expect(JSON.stringify(result.aggregates)).not.toContain("nightly");
});
