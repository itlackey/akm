// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `scheduler` step: `akm migrate apply` moves this installation's per-task rows (a `--scheduler-context` row as
 * 0.9.15 wrote it, a 0.10 `task run <ref>` row, a disabled row) to the one `akm task dispatch` row, writing what they
 * ran as `scheduler.enabled` first, and the descriptors of the removed rows to the backups directory. `status` writes
 * nothing, a second apply changes nothing, a failure says what is left, and an old row still fires through the current
 * CLI when nobody migrates. The OS scheduler is a fake `crontab` first on PATH, or an in-memory double.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { adoptPackageLauncher } from "../../../scripts/akm-migrate/main";
import { resetConfigCache } from "../../../src/core/config/config";
import { getDataDir } from "../../../src/core/paths";
import { runMigration } from "../../../src/migrate/run";
import {
  applySchedulerMigration,
  inspectSchedulerMigration,
} from "../../../src/migrate/steps/scheduler/scheduler-migrate";
import { CRON_BACKEND, listBlocks } from "../../../src/tasks/backends/cron";
import type { InstalledSchedulerBinding, SchedulerBackend } from "../../../src/tasks/backends/types";
import { resolveAkmInvocation } from "../../../src/tasks/resolve-akm-bin";
import { type SchedulerBinding, schedulerBindingNativeId } from "../../../src/tasks/scheduler-binding";
import type { ScheduledRowEnvironment } from "../../../src/tasks/scheduler-invocation";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const LAUNCHER = `${process.execPath} ${path.join(REPO_ROOT, "src", "cli.ts")}`;

let storage: IsolatedAkmStorage;
let crontabFile: string;
let savedPath: string | undefined;

const configPath = () => path.join(storage.configDir, "akm", "config.json");
const readConfig = () => JSON.parse(fs.readFileSync(configPath(), "utf8")) as { scheduler?: { enabled?: unknown[] } };
const crontab = () => fs.readFileSync(crontabFile, "utf8");
const blockIds = () =>
  listBlocks(crontab())
    .map((block) => block.id)
    .sort();

function writeTask(id: string, schedule: string): void {
  const file = path.join(storage.stashDir, "tasks", `${id}.yml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `version: 4\nrun: echo ${id}\nshell: sh\nschedule: "${schedule}"\n`);
}

/** A descriptor as 0.9.0 – 0.9.17-alpha.6 wrote one: JSON naming the working stash. */
function writeDescriptor(bundleDir = storage.stashDir): string {
  const file = path.join(storage.dataDir, "akm", "tasks", "context", "e89838da.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, environment: { AKM_BUNDLE_DIR: bundleDir } })}\n`);
  return file;
}

const log = (id: string) => path.join(storage.root, "logs", `${id}.log`);

/** A 0.9.15 row: `--scheduler-context <descriptor> task run <id> --bundle <bundle> --scheduled`. */
const contextRow = (id: string, cron: string, context: string, disabled = false) =>
  [
    `# akm:task ${id} BEGIN`,
    `${disabled ? "# akm:disabled " : ""}${cron} ${LAUNCHER} --scheduler-context ${context} task run ${id} --bundle stash --scheduled > ${log(id)} 2>&1`,
    `# akm:task ${id} END`,
  ].join("\n");

/** A 0.10 row: `task run <ref> --scheduled`, its working stash inline. */
const refRow = (id: string, cron: string, bundleDir = storage.stashDir) =>
  [
    `# akm:task ${id} BEGIN`,
    `${cron} AKM_BUNDLE_DIR=${bundleDir} ${LAUNCHER} task run stash//tasks/${id} --scheduled > ${log(id)} 2>&1`,
    `# akm:task ${id} END`,
  ].join("\n");

const FOREIGN = 'MAILTO=""\n15 3 * * * /usr/local/bin/backup --quiet\n';

/** The command of a row's cron line: after its five schedule fields. */
function rowCommand(id: string): string {
  const body = listBlocks(crontab()).find((block) => block.id === id)?.body ?? "";
  return body.split(" ").slice(5).join(" ");
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  writeSandboxConfig({ bundles: { stash: { path: storage.stashDir, writable: true } }, defaultBundle: "stash" });
  resetConfigCache();
  // A fake `crontab` first on PATH: `-l` prints the file, `-` replaces it, and a `fail-write` file makes `-` fail.
  const bin = path.join(storage.root, "bin");
  crontabFile = path.join(storage.root, "crontab");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(storage.root, "logs"), { recursive: true });
  fs.writeFileSync(
    path.join(bin, "crontab"),
    [
      "#!/bin/sh",
      `case "$1" in`,
      `  -l) [ -f "${crontabFile}" ] && cat "${crontabFile}" || { echo "no crontab for sandbox" >&2; exit 1; };;`,
      `  -) [ -f "${path.join(storage.root, "fail-write")}" ] && { echo "write refused" >&2; exit 1; }; cat > "${crontabFile}";;`,
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ""}`;
  writeTask("a", "0 4 * * *");
  writeTask("b", "0 5 * * *");
  writeTask("c", "0 6 * * *");
});

afterEach(() => {
  process.env.PATH = savedPath;
  resetConfigCache();
  storage.cleanup();
});

describe("akm migrate: per-task rows to the dispatch row (cron)", () => {
  test("status reports the rows and writes nothing; apply records what ran, installs the dispatch row, removes the rows; a second apply changes nothing", async () => {
    const context = writeDescriptor();
    fs.writeFileSync(
      crontabFile,
      `${FOREIGN}${contextRow("a", "0 4 * * *", context)}\n${refRow("b", "0 5 * * *")}\n${contextRow("c", "0 6 * * *", context, true)}\n`,
    );
    const before = crontab();
    const configBefore = fs.readFileSync(configPath(), "utf8");

    const status = await runMigration({ apply: false });
    expect(status.failedSteps).toBeUndefined();
    expect(status.scheduler?.rows.sort()).toEqual(["a", "b", "c"]);
    // The config predates `scheduler.enabled`: the rows are the record, and the disabled row's task is not on it.
    expect(status.scheduler?.enabled).toEqual(["stash//tasks/a", "stash//tasks/b"]);
    expect(crontab()).toBe(before);
    expect(fs.readFileSync(configPath(), "utf8")).toBe(configBefore);

    const applied = await runMigration({ apply: true });
    expect(applied.failedSteps).toBeUndefined();
    expect(applied.scheduler?.rows.sort()).toEqual(["a", "b", "c"]);
    expect(readConfig().scheduler?.enabled).toEqual(["stash//tasks/a", "stash//tasks/b"]);
    expect(blockIds()).toEqual(["dispatch"]);
    expect(crontab().startsWith(FOREIGN)).toBe(true);
    expect(rowCommand("dispatch")).toContain(" task dispatch ");
    // The descriptor no row names any more is kept in the backups directory, not deleted.
    const backupPath = applied.scheduler?.backupPath ?? "";
    expect(backupPath.startsWith(path.join(getDataDir(), "backups", "scheduler-context"))).toBe(true);
    expect(fs.existsSync(context)).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(backupPath, path.basename(context)), "utf8")).environment).toEqual({
      AKM_BUNDLE_DIR: storage.stashDir,
    });

    const after = crontab();
    const again = await runMigration({ apply: true });
    expect(again.failedSteps).toBeUndefined();
    expect(again.scheduler).toBeUndefined();
    expect(crontab()).toBe(after);
    expect((await runMigration({ apply: false })).scheduler).toBeUndefined();
  });

  test("a config that already lists what is enabled keeps its list", async () => {
    writeSandboxConfig({ scheduler: { enabled: ["stash//tasks/b"] } });
    resetConfigCache();
    fs.writeFileSync(crontabFile, `${refRow("b", "0 5 * * *")}\n`);

    const applied = await runMigration({ apply: true });
    expect(applied.scheduler?.rows).toEqual(["b"]);
    expect(readConfig().scheduler?.enabled).toEqual(["stash//tasks/b"]);
    expect(blockIds()).toEqual(["dispatch"]);
  });

  test("0.9.16 `{kind, ref, sourceId}` entries in `scheduler.enabled` are written back as plain refs", async () => {
    writeSandboxConfig({
      scheduler: { enabled: [{ kind: "task", ref: "stash//tasks/a", sourceId: "stash-0123" }, "stash//tasks/b"] },
    });
    resetConfigCache();

    const status = await runMigration({ apply: false });
    expect(status.failedSteps).toBeUndefined();
    expect(status.configFile?.changed).toBe(true);
    expect(readConfig().scheduler?.enabled?.[0]).toEqual({
      kind: "task",
      ref: "stash//tasks/a",
      sourceId: "stash-0123",
    });

    const applied = await runMigration({ apply: true });
    expect(applied.failedSteps).toBeUndefined();
    expect(readConfig().scheduler?.enabled).toEqual(["stash//tasks/a", "stash//tasks/b"]);
    const after = fs.readFileSync(configPath(), "utf8");
    await runMigration({ apply: true });
    expect(fs.readFileSync(configPath(), "utf8")).toBe(after);
  });

  test("a crontab write that fails leaves every old row in place and its descriptor where it is, and the next apply moves them", async () => {
    const context = writeDescriptor();
    fs.writeFileSync(crontabFile, `${contextRow("a", "0 4 * * *", context)}\n${refRow("b", "0 5 * * *")}\n`);
    const before = crontab();
    fs.writeFileSync(path.join(storage.root, "fail-write"), "");

    const failed = await runMigration({ apply: true });
    expect(failed.status).toBe("blocked");
    expect(failed.failedSteps?.map((entry) => entry.step)).toEqual(["scheduler"]);
    expect(failed.scheduler?.rows.sort()).toEqual(["a", "b"]);
    expect(failed.failedSteps?.[0]?.error).toContain("Removed: none. The dispatch row is NOT installed");
    expect(crontab()).toBe(before);
    expect(fs.existsSync(context)).toBe(true);

    fs.rmSync(path.join(storage.root, "fail-write"));
    const resumed = await runMigration({ apply: true });
    expect(resumed.failedSteps).toBeUndefined();
    expect(blockIds()).toEqual(["dispatch"]);
  });

  test("an enabled `@reboot` entry, which dispatch has no minute for, blocks the move and nothing is written", async () => {
    writeTask("boot", "@reboot");
    writeSandboxConfig({ scheduler: { enabled: ["stash//tasks/a", "stash//tasks/boot"] } });
    resetConfigCache();
    fs.writeFileSync(crontabFile, `${refRow("a", "0 4 * * *")}\n`);
    const before = crontab();
    const configBefore = fs.readFileSync(configPath(), "utf8");

    const applied = await runMigration({ apply: true });
    expect(applied.status).toBe("blocked");
    expect(applied.failedSteps).toBeUndefined();
    expect(applied.blockers.join("\n")).toContain("@reboot");
    expect(crontab()).toBe(before);
    expect(fs.readFileSync(configPath(), "utf8")).toBe(configBefore);
  });

  test("another installation's rows are left alone, and a host with no akm row, or no crontab at all, is current", async () => {
    const other = path.join(storage.root, "other-stash");
    fs.writeFileSync(crontabFile, `${FOREIGN}${refRow("a", "0 4 * * *", other)}\n`);
    const before = crontab();
    expect((await runMigration({ apply: true })).scheduler).toBeUndefined();
    expect(crontab()).toBe(before);

    fs.writeFileSync(crontabFile, FOREIGN);
    expect(await inspectSchedulerMigration()).toEqual({ status: "current" });
    expect(crontab()).toBe(FOREIGN);

    const noCrontab = CRON_BACKEND({
      exec: {
        read: () => ({ status: 1, stdout: "", stderr: "", enoent: true }),
        write: () => ({ status: 1, stdout: "", stderr: "", enoent: true }),
      },
    });
    expect(await inspectSchedulerMigration({ backend: noCrontab })).toEqual({ status: "current" });
  });

  test("an old row nobody migrated still fires through the current CLI", () => {
    const context = writeDescriptor();
    fs.writeFileSync(crontabFile, `${contextRow("a", "0 4 * * *", context)}\n${refRow("b", "0 5 * * *")}\n`);
    for (const id of ["a", "b"]) {
      const fired = spawnSync("/bin/sh", ["-c", rowCommand(id)], {
        env: process.env,
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(fired.status, `${id}: ${fs.existsSync(log(id)) ? fs.readFileSync(log(id), "utf8") : fired.stderr}`).toBe(
        0,
      );
      const history = spawnSync(
        process.execPath,
        [path.join(REPO_ROOT, "src", "cli.ts"), "task", "history", `stash//tasks/${id}`, "--limit", "1"],
        { env: process.env, encoding: "utf8", timeout: 60_000 },
      );
      expect(history.status, history.stderr).toBe(0);
      const rows = (JSON.parse(history.stdout) as { rows?: { status?: string }[] }).rows ?? [];
      expect(rows[0]?.status).toBe("completed");
    }
  });
});

describe("akm migrate: the step needs no search index", () => {
  test("rows of a task that `uses:` a command move with no index built (`akm upgrade` indexes after it migrates)", async () => {
    fs.mkdirSync(path.join(storage.stashDir, "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(storage.stashDir, "commands", "release.md"),
      "---\ndescription: Cut a release\n---\n\nCut it.\n",
    );
    fs.writeFileSync(
      path.join(storage.stashDir, "tasks", "a.yml"),
      'version: 4\nname: a\nuses: commands/release\nschedule: "0 4 * * *"\n',
    );
    fs.writeFileSync(crontabFile, `${refRow("a", "0 4 * * *")}\n${refRow("b", "0 5 * * *")}\n`);
    expect(fs.existsSync(path.join(storage.cacheDir, "akm", "index.db"))).toBe(false);

    const status = await runMigration({ apply: false });
    expect(status.blockers ?? []).toEqual([]);
    expect(status.scheduler?.rows.sort()).toEqual(["a", "b"]);

    const applied = await runMigration({ apply: true });
    expect(applied.failedSteps).toBeUndefined();
    expect(blockIds()).toEqual(["dispatch"]);
    expect(readConfig().scheduler?.enabled).toEqual(["stash//tasks/a", "stash//tasks/b"]);
  });
});

describe("akm migrate: why the step never leaves both kinds of row", () => {
  test("a task started twice in the same minute, as its row and the dispatch row would, runs twice: no run lock stops it", async () => {
    // Only a steps task takes the task run lock (`acquireTaskRunLock`, `run-task.ts`), and only against a run still
    // going, so the step removes the per-task rows before it writes the dispatch row, as `--dispatch` does.
    fs.writeFileSync(
      path.join(storage.stashDir, "tasks", "a.yml"),
      'version: 4\nrun: sleep 1\nshell: sh\nschedule: "0 4 * * *"\n',
    );
    const start = () =>
      new Promise<number>((resolve) => {
        const child = spawn(
          process.execPath,
          [path.join(REPO_ROOT, "src", "cli.ts"), "run", "stash//tasks/a", "--scheduled"],
          {
            env: process.env,
            stdio: "ignore",
          },
        );
        child.on("exit", (code) => resolve(code ?? -1));
      });
    expect(await Promise.all([start(), start()])).toEqual([0, 0]);
    const history = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, "src", "cli.ts"), "task", "history", "stash//tasks/a", "--limit", "5"],
      { env: process.env, encoding: "utf8", timeout: 60_000 },
    );
    expect(history.status, history.stderr).toBe(0);
    const rows = (JSON.parse(history.stdout) as { rows?: { status?: string }[] }).rows ?? [];
    expect(rows.map((row) => row.status)).toEqual(["completed", "completed"]);
  });
});

describe("akm migrate: the dispatch row's launcher when an older release's upgrader runs the migration", () => {
  test("`dist/scripts/akm-migrate.js` names the package's `akm` launcher, which the row then runs", () => {
    const pkg = path.join(storage.root, "prefix", "lib", "node_modules", "akm-cli");
    const nodeBin = path.join(storage.root, "node-bin");
    fs.mkdirSync(path.join(pkg, "dist", "scripts"), { recursive: true });
    fs.mkdirSync(nodeBin, { recursive: true });
    fs.writeFileSync(path.join(pkg, "dist", "akm"), "#!/usr/bin/env node\n", { mode: 0o755 });
    fs.writeFileSync(path.join(pkg, "dist", "cli.js"), "");
    fs.writeFileSync(path.join(nodeBin, "node"), "#!/bin/sh\n", { mode: 0o755 });
    const entry = path.join(pkg, "dist", "scripts", "akm-migrate.js");
    const env: NodeJS.ProcessEnv = { PATH: nodeBin };

    adoptPackageLauncher(entry, env);

    const options = { env, runtime: "bun" as const, execPath: "/opt/bun/bin/bun", mainPath: entry };
    expect(resolveAkmInvocation(options)).toEqual({
      argv: [path.join(nodeBin, "node"), path.join(pkg, "dist", "akm")],
      via: "npm",
    });
    // A launcher the process already names wins.
    const named: NodeJS.ProcessEnv = { PATH: nodeBin, AKM_LAUNCHER_PATH: "/elsewhere/dist/akm" };
    adoptPackageLauncher(entry, named);
    expect(named.AKM_LAUNCHER_PATH).toBe("/elsewhere/dist/akm");
  });
});

describe("akm migrate: the order of the move (in-memory scheduler)", () => {
  let rows: Map<string, { binding: SchedulerBinding; environment?: ScheduledRowEnvironment }>;
  let events: string[];
  let fail: { install?: boolean; uninstall?: string };

  const backend: SchedulerBackend = {
    name: "cron",
    install(binding, options) {
      events.push(`install ${binding.id}`);
      if (fail.install) throw new Error("injected install failure");
      rows.set(schedulerBindingNativeId(binding), {
        binding,
        ...(options?.environment ? { environment: options.environment } : {}),
      });
    },
    uninstall(nativeId) {
      events.push(`remove ${nativeId}`);
      if (fail.uninstall === nativeId) throw new Error(`injected failure removing ${nativeId}`);
      rows.delete(nativeId);
    },
    setEnabled() {},
    list(): InstalledSchedulerBinding[] {
      return [...rows.entries()].map(([nativeId, { binding, environment }]) => ({
        id: binding.id,
        nativeId,
        binding: ["/test/akm"],
        ...(environment ? { environment } : {}),
        invocation: binding.invocation,
        signature: JSON.stringify([binding.cron, binding.invocation]),
      }));
    },
    expectedSignature: (binding) => JSON.stringify([binding.cron, binding.invocation]),
  };

  const taskRow = (id: string): SchedulerBinding => ({
    id,
    logicalSource: { kind: "task", ref: `stash//tasks/${id}` },
    cron: "0 4 * * *",
    source: "akm.schedule",
    ordinal: 0,
    enabled: true,
    invocation: ["run", `stash//tasks/${id}`, "--scheduled"],
  });

  beforeEach(() => {
    events = [];
    fail = {};
    rows = new Map();
    for (const id of ["a", "b"])
      rows.set(id, { binding: taskRow(id), environment: { AKM_BUNDLE_DIR: storage.stashDir } });
  });

  test("the old rows are removed, then the dispatch row is installed, as `--dispatch` does", async () => {
    const result = await applySchedulerMigration({ backend });
    expect(result.status).toBe("current");
    expect(events).toEqual(["remove a", "remove b", "install dispatch"]);
    expect([...rows.keys()]).toEqual(["dispatch"]);
  });

  test("an install that fails after the removals is read back and reported with what to run", async () => {
    fail.install = true;
    const failure = applySchedulerMigration({ backend });
    await expect(failure).rejects.toThrow(/Removed: a, b\. The dispatch row is NOT installed/);
    await expect(applySchedulerMigration({ backend })).resolves.toEqual({ status: "current" });
    expect([...rows.keys()]).toEqual([]);
  });

  test("a failed removal holds the install and leaves that row, and the next apply finishes the move", async () => {
    fail.uninstall = "a";
    await expect(applySchedulerMigration({ backend })).rejects.toThrow(
      /Removed: b\. The dispatch row is NOT installed/,
    );
    expect(events).toEqual(["remove a", "remove b"]);
    expect([...rows.keys()]).toEqual(["a"]);
    expect((await inspectSchedulerMigration({ backend })).scheduler?.rows).toEqual(["a"]);

    fail = {};
    events = [];
    expect((await applySchedulerMigration({ backend })).status).toBe("current");
    expect(events).toEqual(["remove a", "install dispatch"]);
    expect([...rows.keys()]).toEqual(["dispatch"]);
  });
});
