// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `scheduler` step: `akm migrate apply` moves this installation's per-task rows (a `--scheduler-context` row as
 * 0.9.15 wrote it, a 0.10 `task run <ref>` row, a disabled row) to the one `akm task dispatch` row, writing what they
 * ran as `scheduler.enabled` first. `status` writes nothing, a second apply changes nothing, a failure leaves the old
 * rows, and an old row still fires through the current CLI when nobody migrates. The OS scheduler is a fake `crontab`
 * first on PATH, or an in-memory double.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resetConfigCache } from "../../../src/core/config/config";
import { runMigration } from "../../../src/migrate/run";
import {
  applySchedulerMigration,
  inspectSchedulerMigration,
} from "../../../src/migrate/steps/scheduler/scheduler-migrate";
import { CRON_BACKEND, listBlocks } from "../../../src/tasks/backends/cron";
import type { InstalledSchedulerBinding, SchedulerBackend } from "../../../src/tasks/backends/types";
import { type SchedulerBinding, schedulerBindingNativeId } from "../../../src/tasks/scheduler-binding";
import type { ScheduledRowEnvironment } from "../../../src/tasks/scheduler-invocation";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const LAUNCHER = `${process.execPath} ${path.join(REPO_ROOT, "src", "cli.ts")}`;

let storage: IsolatedAkmStorage;
let crontabFile: string;
let savedPath: string | undefined;

const configPath = () => path.join(storage.configDir, "akm", "config.json");
const readConfig = () => JSON.parse(fs.readFileSync(configPath(), "utf8")) as { scheduler?: { enabled?: string[] } };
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

  test("a crontab write that fails leaves every old row in place, and the next apply moves them", async () => {
    const context = writeDescriptor();
    fs.writeFileSync(crontabFile, `${contextRow("a", "0 4 * * *", context)}\n${refRow("b", "0 5 * * *")}\n`);
    const before = crontab();
    fs.writeFileSync(path.join(storage.root, "fail-write"), "");

    const failed = await runMigration({ apply: true });
    expect(failed.status).toBe("blocked");
    expect(failed.failedSteps?.map((entry) => entry.step)).toEqual(["scheduler"]);
    expect(failed.scheduler?.rows.sort()).toEqual(["a", "b"]);
    expect(crontab()).toBe(before);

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

  test("the dispatch row is installed before any old row is removed", async () => {
    const result = await applySchedulerMigration({ backend });
    expect(result.status).toBe("current");
    expect(events).toEqual(["install dispatch", "remove a", "remove b"]);
    expect([...rows.keys()]).toEqual(["dispatch"]);
  });

  test("a failed install removes nothing", async () => {
    fail.install = true;
    await expect(applySchedulerMigration({ backend })).rejects.toThrow(/writing the dispatch row failed/);
    expect(events).toEqual(["install dispatch"]);
    expect([...rows.keys()].sort()).toEqual(["a", "b"]);
  });

  test("a failed removal leaves that row, and the next apply removes it", async () => {
    fail.uninstall = "a";
    await expect(applySchedulerMigration({ backend })).rejects.toThrow(/removing the per-task rows failed/);
    expect([...rows.keys()].sort()).toEqual(["a", "dispatch"]);
    expect((await inspectSchedulerMigration({ backend })).scheduler?.rows).toEqual(["a"]);

    fail = {};
    events = [];
    expect((await applySchedulerMigration({ backend })).status).toBe("current");
    expect(events).toEqual(["remove a"]);
    expect([...rows.keys()]).toEqual(["dispatch"]);
  });
});
