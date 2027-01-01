// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm task sync` schedule-drift detection (0.8.4 hotfix).
 *
 * Before the fix, sync classified any task already present in the scheduler as
 * "unchanged" without comparing its cron line, so a changed `schedule:` in the
 * .yml never reached the crontab. These tests drive the real `akmTasksSync`
 * with an injected cron backend (in-memory crontab) and assert that a changed
 * schedule is detected and reinstalled.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  akmTasksAdd,
  akmTasksDisable,
  akmTasksEnable,
  akmTasksSync,
  akmTasksSyncPlan,
} from "../../src/commands/tasks/tasks";
import { loadConfig, resetConfigCache, saveConfig } from "../../src/core/config/config";
import { akmIndex } from "../../src/indexer/indexer";
import { isSchedulerRefEnabled, schedulerEnabledRefs, setSchedulerRefEnabled } from "../../src/tasks/activation-config";
import { CRON_BACKEND, type CronExec, type CronExecResult, listBlocks } from "../../src/tasks/backends/cron";
import type { SchedulerBackend } from "../../src/tasks/backends/types";
import { sandboxRowEnvironmentInline } from "../_helpers/row-environment";
import type { Cleanup } from "../_helpers/sandbox";
import { sandboxStashDir, sandboxXdgConfigHome, sandboxXdgStateHome, writeSandboxConfig } from "../_helpers/sandbox";

let cleanup: Cleanup = () => {};
let stashDir = "";
let tasksDir = "";

function memoryExec(initial = ""): CronExec & { current: () => string } {
  let store = initial;
  return {
    read: (): CronExecResult => ({ status: 0, stdout: store, stderr: "" }),
    write: (content: string): CronExecResult => {
      store = content;
      return { status: 0, stdout: "", stderr: "" };
    },
    current: () => store,
  };
}

function writeTask(id: string, schedule: string, enabled = true): void {
  fs.writeFileSync(
    path.join(tasksDir, `${id}.yml`),
    `version: 4\nrun: echo ${id}\nname: ${id}\nschedule:\n  - cron: "${schedule}"\n`,
    "utf8",
  );
  setSchedulerRefEnabled(`stash//tasks/${id}`, enabled);
}

beforeEach(() => {
  let chain: Cleanup = () => {};
  chain = sandboxXdgConfigHome(chain).cleanup;
  chain = sandboxXdgStateHome(chain).cleanup;
  const stash = sandboxStashDir(chain);
  stashDir = stash.dir;
  cleanup = stash.cleanup;
  tasksDir = path.join(stashDir, "tasks");
  fs.mkdirSync(tasksDir, { recursive: true });
  writeSandboxConfig({ bundles: { stash: { path: stashDir, writable: true } }, defaultBundle: "stash" });
});

afterEach(() => {
  cleanup();
  cleanup = () => {};
  stashDir = "";
  tasksDir = "";
});

describe("akmTasksSync — schedule drift", () => {
  const backendFor = (exec: CronExec) => {
    return CRON_BACKEND({
      exec,
      fs: { ensureDir() {} },
      logDir: "/var/log/akm",
      akmArgv: ["/usr/local/bin/akm"],
      envPath: false,
    });
  };

  const backendForPath = (exec: CronExec, envPath: string) => {
    return CRON_BACKEND({
      exec,
      fs: { ensureDir() {} },
      logDir: "/var/log/akm",
      akmArgv: ["/usr/local/bin/akm"],
      envPath,
    });
  };

  test("installs missing, then reports unchanged on a no-op re-sync", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");
    writeTask("beta", "0 2 * * *");

    const first = await akmTasksSync({ backend });
    expect(first.installed.sort()).toEqual(["alpha", "beta"]);
    expect(first.updated).toEqual([]);

    const second = await akmTasksSync({ backend });
    expect(second.installed).toEqual([]);
    expect(second.updated).toEqual([]);
    expect(second.unchanged.sort()).toEqual(["alpha", "beta"]);
    expect(exec.current()).toContain("//tasks/alpha --scheduled");
    expect(exec.current()).toContain("//tasks/beta --scheduled");
  });

  test("adding one task preserves existing bindings captured under a different ambient PATH", async () => {
    const exec = memoryExec();
    writeTask("alpha", "*/15 * * * *");
    await akmTasksSync({ backend: backendForPath(exec, "/captured/bin:/usr/bin") });
    const alphaBefore = exec.current().match(/# akm:task alpha BEGIN[\s\S]*?# akm:task alpha END/)?.[0];

    writeTask("beta", "0 2 * * *");
    const result = await akmTasksSync({ backend: backendForPath(exec, "/ambient/bin:/usr/bin") });

    expect(result.installed).toEqual(["beta"]);
    expect(result.updated).toEqual([]);
    expect(result.unchanged).toEqual(["alpha"]);
    expect(exec.current().match(/# akm:task alpha BEGIN[\s\S]*?# akm:task alpha END/)?.[0]).toBe(alphaBefore);
    // The one managed PATH line follows the latest write; alpha's row does not.
    expect(exec.current()).toContain("PATH=/ambient/bin:/usr/bin");
    expect(exec.current()).not.toContain("PATH=/captured/bin:/usr/bin");
  });

  test("sync restores a locally enabled task that was manually disabled in crontab", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *", true);
    await akmTasksSync({ backend });
    exec.write(exec.current().replace(/^([^#\n].*akm run \S*\/tasks\/alpha .*)$/m, "# akm:disabled $1"));

    writeTask("beta", "0 2 * * *");
    const result = await akmTasksSync({ backend });

    expect(result.installed).toEqual(["beta"]);
    expect(result.updated).toEqual(["alpha"]);
    expect(result.unchanged).toEqual([]);
    expect(exec.current()).not.toContain("# akm:disabled */15 * * * *");
  });

  test("detects a changed schedule and reinstalls it (the bug fix)", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");
    writeTask("beta", "0 2 * * *");
    await akmTasksSync({ backend });

    // Edit beta's schedule on disk, as `akm task` never rewrites it.
    writeTask("beta", "45 */6 * * *");

    const result = await akmTasksSync({ backend });
    expect(result.updated).toEqual(["beta"]);
    expect(result.unchanged).toEqual(["alpha"]);
    expect(result.installed).toEqual([]);
    // The crontab now carries the new schedule, not the stale one.
    expect(exec.current()).toContain(
      `45 */6 * * * ${sandboxRowEnvironmentInline(stashDir)} /usr/local/bin/akm run stash//tasks/beta --scheduled`,
    );
    expect(exec.current()).not.toContain("0 2 * * * ");
  });

  test("removing local activation unschedules the task without editing source", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *", true);
    await akmTasksSync({ backend });
    expect(exec.current()).not.toContain("# akm:disabled");

    writeTask("alpha", "*/15 * * * *", false);
    const result = await akmTasksSync({ backend });
    expect(result.removed).toEqual(["alpha"]);
    expect(exec.current()).not.toContain("//tasks/alpha --scheduled");
  });

  test("`akm task disable` also removes a granted, installed binding", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *", true);
    await akmTasksSync({ backend });
    expect(exec.current()).not.toContain("# akm:disabled");

    const disabled = await akmTasksDisable("alpha", {}, { backend });
    expect(disabled.sync.removed).toEqual(["alpha"]);
    expect(exec.current()).not.toContain("//tasks/alpha --scheduled");
  });

  test("`akm task add --disabled` does not re-grant or reinstall the task it just disabled", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *", true);
    await akmTasksSync({ backend });
    expect(exec.current()).toContain("//tasks/alpha --scheduled");

    const result = await akmTasksAdd(
      { id: "alpha", schedule: "0 3 * * *", command: "echo replacement", disabled: true, force: true },
      { backend, commitBoundary: () => ({ committed: false, reason: "not-git" }) },
    );

    expect(result.enabled).toBe(false);
    expect(isSchedulerRefEnabled(loadConfig(), "stash//tasks/alpha")).toBe(false);
    expect(exec.current()).not.toContain("//tasks/alpha --scheduled");
  });

  test("`akm task add --force` over a task kept in `tt.YML` rewrites that file, schedules it, and names it", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    fs.writeFileSync(path.join(tasksDir, "tt.YML"), "version: 4\nrun: echo old\nname: tt\n", "utf8");

    const result = await akmTasksAdd(
      { id: "tt", schedule: "0 3 * * *", command: "echo new", force: true },
      { backend, commitBoundary: () => ({ committed: false, reason: "not-git" }) },
    );

    expect(result.path).toBe(path.join(tasksDir, "tt.YML"));
    expect(fs.readFileSync(path.join(tasksDir, "tt.YML"), "utf8")).toContain("echo new");
    expect(fs.existsSync(path.join(tasksDir, "tt.yml"))).toBe(false);
    expect(isSchedulerRefEnabled(loadConfig(), "stash//tasks/tt")).toBe(true);
    expect(exec.current()).toContain("//tasks/tt --scheduled");
  });

  test("`b.yml` and `B.YML` both enabled: `b` is scheduled and `B` is not found, as before the facade", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    const task = (id: string) => `version: 4\nrun: echo ${id}\nname: ${id}\nschedule:\n  - cron: "0 3 * * *"\n`;
    fs.writeFileSync(path.join(tasksDir, "b.yml"), task("b"), "utf8");
    fs.writeFileSync(path.join(tasksDir, "B.YML"), task("B"), "utf8");
    // Both spellings of one task: the `.yml` file is the task, whichever order the directory lists them in.
    fs.writeFileSync(path.join(tasksDir, "c.yml"), task("c"), "utf8");
    fs.writeFileSync(path.join(tasksDir, "c.YML"), task("c"), "utf8");
    for (const ref of ["b", "B", "c"]) setSchedulerRefEnabled(`stash//tasks/${ref}`, true);

    const result = await akmTasksSync({ backend, commitBoundary() {} } as never);

    expect(exec.current()).toContain("//tasks/b --scheduled");
    expect(exec.current()).toContain("//tasks/c --scheduled");
    expect(exec.current()).not.toContain("//tasks/B --scheduled");
    expect(result.failures.map((failure) => failure.ref)).toEqual(["stash//tasks/B"]);
    expect(result.failures[0]?.reason).not.toContain("claimed by");
  });

  test("`task enable` accepts a task held in an off-case file with no `.yml` of its id, and not a `.yml`'s other spelling (F5)", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    const task = (id: string) => `version: 4\nrun: echo ${id}\nname: ${id}\nschedule:\n  - cron: "0 3 * * *"\n`;
    fs.writeFileSync(path.join(tasksDir, "Up.YML"), task("Up"), "utf8");
    fs.writeFileSync(path.join(tasksDir, "b.yml"), task("b"), "utf8");
    fs.writeFileSync(path.join(tasksDir, "B.YML"), task("B"), "utf8");

    for (const ref of ["tasks/Up", "Up"]) {
      const result = await akmTasksEnable(ref, {}, { backend, commitBoundary() {} } as never);
      expect(result.ref).toBe("stash//tasks/Up");
      expect(result.sync.failures).toEqual([]);
    }
    expect(exec.current()).toContain("//tasks/Up --scheduled");
    await expect(akmTasksEnable("tasks/B", {}, { backend } as never)).rejects.toThrow(/was not found/);
  });

  test("a config without scheduler.enabled takes the installed rows with a backing file as the host's choice", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("orphan", "*/5 * * * *", true);
    await akmTasksSync({ backend });
    expect(exec.current()).toContain("//tasks/orphan --scheduled");

    // A pre-0.9.17 config has no list at all: the installed row is the choice.
    const { scheduler: _dropped, ...withoutList } = loadConfig();
    saveConfig(withoutList);
    resetConfigCache();
    expect(schedulerEnabledRefs(loadConfig())).toBeUndefined();

    const result = await akmTasksSync({ backend });
    expect(result.removed).not.toContain("orphan");
    expect(exec.current()).toContain("//tasks/orphan --scheduled");
    expect(schedulerEnabledRefs(loadConfig())).toContain("stash//tasks/orphan");

    // An explicit empty list is a choice, not a missing one.
    saveConfig({ ...loadConfig(), scheduler: { enabled: [] } });
    resetConfigCache();
    const removed = await akmTasksSync({ backend });
    expect(removed.removed).toEqual(["orphan"]);
    expect(exec.current()).not.toContain("//tasks/orphan --scheduled");
    expect(schedulerEnabledRefs(loadConfig())).toEqual([]);
  });

  test("an installed row with no backing file is removed, not adopted as a choice", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("ghost", "*/5 * * * *", true);
    await akmTasksSync({ backend });
    expect(exec.current()).toContain("//tasks/ghost --scheduled");

    const { scheduler: _dropped, ...withoutList } = loadConfig();
    saveConfig(withoutList);
    resetConfigCache();
    fs.rmSync(path.join(tasksDir, "ghost.yml"));

    const result = await akmTasksSync({ backend });
    expect(result.removed).toEqual(["ghost"]);
    expect(exec.current()).not.toContain("//tasks/ghost --scheduled");
    expect(schedulerEnabledRefs(loadConfig())).toEqual([]);
  });

  test("removes orphaned scheduler entries with no backing file", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");
    writeTask("gamma", "0 5 * * *");
    await akmTasksSync({ backend });

    fs.rmSync(path.join(tasksDir, "gamma.yml"));
    const result = await akmTasksSync({ backend });
    expect(result.removed).toEqual(["gamma"]);
    expect(exec.current()).not.toContain("//tasks/gamma --scheduled");
    expect(exec.current()).toContain("//tasks/alpha --scheduled");
  });

  // #867: degrades — the unversioned task is reported and excluded rather
  // than installed, and never poisons a sync where it's the only source.
  test("reports an unversioned task instead of installing it", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    fs.writeFileSync(
      path.join(tasksDir, "legacy.yml"),
      'schedule: "@hourly"\ncommand: akm improve --profile quick --auto-accept safe\nenabled: true\n',
      "utf8",
    );
    setSchedulerRefEnabled("stash//tasks/legacy", true);

    const result = await akmTasksSync({ backend });
    expect(result.installed).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.reason).toMatch(/version is required and must be 4/);
    expect(exec.current()).toBe("");
  });

  // A row inside akm's own markers that this akm cannot parse (a pre-rename
  // `tasks run` spelling, with or without a descriptor) is akm's to rewrite:
  // the source says what the row should be.
  test.each([
    [
      "a pre-rename `tasks run` row with no descriptor",
      "# akm:disabled */15 * * * * /usr/local/bin/akm tasks run alpha >> /var/log/akm/alpha.log 2>&1",
    ],
    [
      "a pre-rename `tasks run` row with a descriptor",
      "*/15 * * * * /usr/local/bin/akm --scheduler-context /var/lib/akm/context/one.json tasks run alpha --scheduled >> /var/log/akm/alpha.log 2>&1",
    ],
  ])("an akm-marked row it cannot parse (%s) is rewritten from its source", async (_label, row) => {
    const exec = memoryExec(["# akm:task alpha BEGIN", row, "# akm:task alpha END", ""].join("\n"));
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *", true);

    const result = await akmTasksSync({ backend });

    expect(result.installed).toEqual(["alpha"]);
    expect(result.failures).toEqual([]);
    expect(exec.current().match(/# akm:task alpha BEGIN/g)).toHaveLength(1);
    expect(exec.current()).toContain("//tasks/alpha --scheduled");
    expect(exec.current()).not.toContain("tasks run alpha");
  });

  // A pre-#867 crontab entry (written by an older akm, before `--bundle` was
  // added to the installed invocation) is still akm's own: it sits inside
  // the `# akm:task alpha BEGIN/END` markers and runs the primary stash. Sync
  // must reconcile it to the current invocation shape, not refuse the run.
  test("reconciles a pre-`--bundle` native entry instead of refusing it as an unproven owner", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");
    await akmTasksSync({ backend });
    const before = exec.current();
    const stripped = before.replace(/akm run \S+\/\/tasks\/(\S+)/, "akm task run $1");
    expect(stripped).not.toBe(before);
    exec.write(stripped);

    const result = await akmTasksSync({ backend });

    expect(result.updated).toEqual(["alpha"]);
    expect(exec.current()).toContain("//tasks/alpha --scheduled");
  });

  test("a row written before 0.11 (`task run <id> --bundle <b>`) fires as before and the next sync rewrites it to the ref form (A11, P11)", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");
    await akmTasksSync({ backend });
    const current = exec.current();
    const legacy = current.replace(/akm run (\S+)\/\/tasks\/(\S+)/, "akm task run $2 --bundle $1");
    expect(legacy).not.toBe(current);
    exec.write(legacy);

    // Read as the same row: nothing is added or removed.
    const preview = await akmTasksSyncPlan({ backend });
    expect(preview.updates.map((update) => update.id)).toEqual(["alpha"]);
    expect(preview.adds).toEqual([]);
    expect(preview.removes).toEqual([]);

    const result = await akmTasksSync({ backend });
    expect(result.updated).toEqual(["alpha"]);
    expect(result.installed).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(exec.current()).toBe(current);

    const again = await akmTasksSync({ backend });
    expect(again.updated).toEqual([]);
    expect(again.unchanged).toEqual(["alpha"]);
  });

  test("`task disable tasks/<id>` and `task enable tasks/<id>` of a task whose file is gone name `<bundle>//tasks/<id>`", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("gone", "*/5 * * * *", true);
    await akmTasksSync({ backend });
    fs.rmSync(path.join(tasksDir, "gone.yml"));
    const disabled = await akmTasksDisable("tasks/gone", {}, { backend });
    expect(disabled.ref).toBe("stash//tasks/gone");
    expect(schedulerEnabledRefs(loadConfig())).toEqual([]);
    await expect(akmTasksEnable("tasks/nosuch", {}, { backend } as never)).rejects.toThrow(
      /"stash\/\/tasks\/nosuch" was not found/,
    );
  });

  test("a task in a subfolder of tasks/ is enabled, scheduled and disabled by its ref", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    fs.mkdirSync(path.join(tasksDir, "coding"));
    writeTask("coding/nightly", "*/5 * * * *", false);
    const enabled = await akmTasksEnable("tasks/coding/nightly", {}, { backend, commitBoundary() {} } as never);
    expect(enabled.ref).toBe("stash//tasks/coding/nightly");
    expect(schedulerEnabledRefs(loadConfig())).toEqual(["stash//tasks/coding/nightly"]);
    expect(exec.current()).toContain("stash//tasks/coding/nightly --scheduled");
    const disabled = await akmTasksDisable("coding/nightly", {}, { backend });
    expect(disabled.ref).toBe("stash//tasks/coding/nightly");
    expect(schedulerEnabledRefs(loadConfig())).toEqual([]);
    expect(exec.current()).not.toContain("coding/nightly");
  });

  test("disabling a task whose file is gone leaves the task beside it enabled", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("x", "*/5 * * * *", true);
    await akmTasksSync({ backend });
    const disabled = await akmTasksDisable("tasks/tasks/x", {}, { backend });
    expect(disabled.ref).toBe("stash//tasks/tasks/x");
    expect(schedulerEnabledRefs(loadConfig())).toEqual(["stash//tasks/x"]);
    expect(exec.current()).toContain("stash//tasks/x --scheduled");
  });

  test("a stray file named after a type folder (`knowledge`) leaves the index complete and sync as it was", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *", true);
    fs.rmSync(path.join(stashDir, "knowledge"), { recursive: true, force: true });
    fs.writeFileSync(path.join(stashDir, "knowledge"), "junk\n");
    const indexed = await akmIndex({ stashDir, full: true });
    expect(indexed.scanComplete).toBe(true);
    const result = await akmTasksSync({ backend });
    expect(result.failures).toEqual([]);
    expect(result.installed).toEqual(["alpha"]);
  });

  // A directory that cannot be read: root reads every directory, so these run only for another user.
  const asRoot = process.getuid?.() === 0;

  test.skipIf(asRoot)("a task folder that is partly unreadable keeps the bundle's rows", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *", true);
    await akmTasksSync({ backend });
    fs.rmSync(path.join(tasksDir, "alpha.yml"));
    const locked = path.join(tasksDir, "locked");
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    try {
      const result = await akmTasksSync({ backend });
      expect(result.removed).toEqual([]);
      expect(exec.current()).toContain("//tasks/alpha --scheduled");
      expect(result.failures.length).toBe(1);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  test.skipIf(asRoot)("an unreadable folder of another type leaves sync as it was", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *", true);
    const locked = path.join(stashDir, "knowledge", "locked");
    fs.mkdirSync(locked, { recursive: true });
    fs.chmodSync(locked, 0o000);
    try {
      const result = await akmTasksSync({ backend });
      expect(result.failures).toEqual([]);
      expect(result.installed).toEqual(["alpha"]);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  test("a failed crontab write is reported, and the prior crontab stays active", async () => {
    let store = "";
    let failNextWrite = false;
    const exec: CronExec & { current: () => string } = {
      read: () => ({ status: 0, stdout: store, stderr: "" }),
      write(content) {
        store = content;
        if (failNextWrite) {
          failNextWrite = false;
          return { status: 1, stdout: "", stderr: "injected replacement failure" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
      current: () => store,
    };
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");
    await akmTasksSync({ backend });
    const prior = exec.current();
    writeTask("alpha", "45 */6 * * *");
    failNextWrite = true;

    const result = await akmTasksSync({ backend });

    expect(result.updated).toEqual([]);
    expect(result.failures).toEqual([
      expect.objectContaining({
        ref: "stash//tasks/alpha",
        reason: expect.stringContaining("injected replacement failure"),
      }),
    ]);
    expect(exec.current()).toBe(prior);
    expect(exec.current()).toContain("*/15 * * * *");
    expect(exec.current()).not.toContain("45 */6 * * *");
  });

  test("a row whose source stops compiling is left installed and the failure reported", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");
    writeTask("beta", "0 2 * * *");
    await akmTasksSync({ backend });
    const alphaRow = exec.current().match(/# akm:task alpha BEGIN[\s\S]*?# akm:task alpha END/)?.[0];
    fs.writeFileSync(path.join(tasksDir, "alpha.yml"), "version: 4\nrun: [unterminated\n", "utf8");
    writeTask("beta", "30 2 * * *");

    const result = await akmTasksSync({ backend });

    expect(result.removed).toEqual([]);
    expect(result.updated).toEqual(["beta"]);
    expect(result.failures).toEqual([expect.objectContaining({ ref: "stash//tasks/alpha" })]);
    expect(exec.current().match(/# akm:task alpha BEGIN[\s\S]*?# akm:task alpha END/)?.[0]).toBe(alphaRow);
  });

  test("re-adding a task with fewer schedules removes the row of the schedule it dropped", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    fs.writeFileSync(
      path.join(tasksDir, "alpha.yml"),
      'version: 4\nrun: echo alpha\nschedule:\n  - cron: "0 1 * * *"\n  - cron: "0 2 * * *"\n',
      "utf8",
    );
    setSchedulerRefEnabled("stash//tasks/alpha", true);
    expect((await akmTasksSync({ backend })).installed).toHaveLength(2);

    await akmTasksAdd(
      { id: "alpha", schedule: "0 3 * * *", command: "echo alpha", force: true },
      { backend, commitBoundary: () => ({ committed: false, reason: "not-git" }) },
    );

    expect(exec.current().match(/# akm:task \S+ BEGIN/g)).toEqual(["# akm:task alpha BEGIN"]);
    expect(exec.current()).toContain(`0 3 * * * ${sandboxRowEnvironmentInline(stashDir)} /usr/local/bin/akm`);
  });

  test("symlinks in a bundle are followed, never refused", async () => {
    // A root CLAUDE.md -> AGENTS.md pair is what adapter detection keys on, so
    // pin the adapter: this is about how sync reads the bundle.
    writeSandboxConfig({
      bundles: { stash: { path: stashDir, adapter: "akm", writable: true } },
      defaultBundle: "stash",
    });
    const exec = memoryExec();
    const backend = backendFor(exec);
    fs.writeFileSync(path.join(stashDir, "AGENTS.md"), "agents\n");
    fs.symlinkSync(path.join(stashDir, "AGENTS.md"), path.join(stashDir, "CLAUDE.md"));
    const sources = fs.mkdtempSync(path.join(os.tmpdir(), "akm-tasks-sync-linked-"));
    try {
      fs.writeFileSync(path.join(sources, "nightly.yml"), 'version: 4\nrun: echo nightly\nschedule: "0 1 * * *"\n');
      fs.symlinkSync(path.join(sources, "nightly.yml"), path.join(tasksDir, "nightly.yml"));
      fs.symlinkSync(path.join(sources, "missing.yml"), path.join(tasksDir, "dangling.yml"));
      setSchedulerRefEnabled("stash//tasks/nightly", true);

      const result = await akmTasksSync({ backend });

      expect(result.failures).toEqual([]);
      expect(result.installed).toEqual(["nightly"]);
    } finally {
      fs.rmSync(sources, { recursive: true, force: true });
    }
  });
});

// U2: writes (and therefore scheduler state) are only ever defined for
// filesystem/git sources (adaptConfiguredSource, src/core/write-source.ts).
// An enabled website/npm bundle must not crash unscoped `akm task sync`, and
// a scoped sync naming one must fail with a clear usage error rather than
// the write-target ConfigError that used to escape from resolveWriteTarget.
// Rows written by 0.9.0 – 0.9.17-alpha.6 name a `--scheduler-context`
// descriptor. The first sync after upgrading rewrites each one in place — an
// update that keeps its launcher and schedule — and never adds or removes a
// row: the task set and its times do not change.
describe("akmTasksSync — rows written before 0.9.17-alpha.7 (`--scheduler-context`)", () => {
  const LAUNCHER = "/home/u/.bun/bin/bun /home/u/.bun/lib/node_modules/akm-cli/dist/akm";
  const backendFor = (exec: CronExec) =>
    CRON_BACKEND({
      exec,
      fs: { ensureDir() {} },
      logDir: "/var/log/akm",
      akmArgv: ["/usr/local/bin/akm"],
      envPath: false,
    });

  /** A descriptor exactly as 0.9.17-alpha.6 wrote it: JSON naming the working stash. */
  function writeLegacyDescriptor(bundleDir: string): string {
    const file = path.join(stashDir, ".legacy-context", "e89838da.json");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${JSON.stringify({ version: 1, environment: { AKM_BUNDLE_DIR: bundleDir } })}\n`, {
      mode: 0o600,
    });
    return file;
  }

  function legacyBlock(id: string, cron: string, bundle: string, context: string): string {
    return [
      `# akm:task ${id} BEGIN`,
      `${cron} ${LAUNCHER} --scheduler-context ${context} task run ${id} --bundle ${bundle} --scheduled > /var/log/akm/${id}.log 2>&1`,
      `# akm:task ${id} END`,
    ].join("\n");
  }

  const byId = (rows: Array<{ id: string; body: string }>) => [...rows].sort((a, b) => a.id.localeCompare(b.id));

  test("a configured bundle's rows are updates that keep each launcher and schedule and carry AKM_BUNDLE_DIR inline", async () => {
    writeTask("alpha", "*/15 * * * *");
    writeTask("beta", "0 2 * * *");
    const context = writeLegacyDescriptor(stashDir);
    const exec = memoryExec(
      `${legacyBlock("alpha", "*/15 * * * *", "stash", context)}\n${legacyBlock("beta", "0 2 * * *", "stash", context)}\n`,
    );
    const backend = backendFor(exec);

    const preview = await akmTasksSyncPlan({ backend });
    expect(preview.adds).toEqual([]);
    expect(preview.removes).toEqual([]);
    expect(preview.failures).toEqual([]);
    expect(preview.updates.map((update) => update.id).sort()).toEqual(["alpha", "beta"]);
    expect(exec.current()).toContain("--scheduler-context");

    const result = await akmTasksSync({ backend });
    expect(result.installed).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(result.updated.sort()).toEqual(["alpha", "beta"]);
    // The descriptor's one value, the working stash, moves into the row.
    const inline = sandboxRowEnvironmentInline(stashDir);
    expect(byId(listBlocks(exec.current()))).toEqual([
      {
        id: "alpha",
        body: `*/15 * * * * ${inline} ${LAUNCHER} run stash//tasks/alpha --scheduled > /var/log/akm/alpha.log 2>&1`,
      },
      {
        id: "beta",
        body: `0 2 * * * ${inline} ${LAUNCHER} run stash//tasks/beta --scheduled > /var/log/akm/beta.log 2>&1`,
      },
    ]);
    expect((await akmTasksSync({ backend })).unchanged.sort()).toEqual(["alpha", "beta"]);
    // The descriptor it no longer references is left where it is, and no new one is written.
    expect(fs.readdirSync(path.dirname(context))).toEqual([path.basename(context)]);
  });

  test("the env-selected stash's rows carry AKM_BUNDLE_DIR inline, and its --scheduler-context rows are updates too", async () => {
    // No configured bundle: the working stash comes from AKM_BUNDLE_DIR alone.
    const configPath = path.join(process.env.XDG_CONFIG_HOME ?? "", "akm", "config.json");
    fs.writeFileSync(configPath, `${JSON.stringify({ configVersion: "0.9.0", semanticSearchMode: "off" })}\n`);
    resetConfigCache();
    const bundle = path.basename(stashDir).toLowerCase();
    for (const [id, cron] of [
      ["alpha", "*/15 * * * *"],
      ["beta", "0 2 * * *"],
    ] as const) {
      fs.writeFileSync(path.join(tasksDir, `${id}.yml`), `version: 4\nrun: echo ${id}\nschedule: "${cron}"\n`);
      setSchedulerRefEnabled(`${bundle}//tasks/${id}`, true);
    }
    const context = writeLegacyDescriptor(stashDir);
    const exec = memoryExec(`${legacyBlock("alpha", "*/15 * * * *", bundle, context)}\n`);
    const backend = backendFor(exec);

    const preview = await akmTasksSyncPlan({ backend });
    expect(preview.removes).toEqual([]);
    expect(preview.failures).toEqual([]);
    expect(preview.updates.map((update) => update.id)).toEqual(["alpha"]);
    expect(preview.adds.map((add) => add.id)).toEqual(["beta"]);

    const result = await akmTasksSync({ backend });
    expect(result.failures).toEqual([]);
    expect(result.updated).toEqual(["alpha"]);
    expect(result.installed).toEqual(["beta"]);
    const inline = sandboxRowEnvironmentInline(stashDir);
    expect(byId(listBlocks(exec.current()))).toEqual([
      {
        id: "alpha",
        body: `*/15 * * * * ${inline} ${LAUNCHER} run ${bundle}//tasks/alpha --scheduled > /var/log/akm/alpha.log 2>&1`,
      },
      {
        id: "beta",
        body: `0 2 * * * ${inline} /usr/local/bin/akm run ${bundle}//tasks/beta --scheduled > /var/log/akm/beta.log 2>&1`,
      },
    ]);
    expect((await akmTasksSync({ backend })).unchanged.sort()).toEqual(["alpha", "beta"]);
  });
});

// #1236: the working stash named only by AKM_BUNDLE_DIR is one of the active
// bundles whether or not another bundle is configured, so every sync shape
// installs the same rows for it.
describe("akmTasksSync — env-only working stash beside a configured bundle", () => {
  const backendFor = (exec: CronExec) =>
    CRON_BACKEND({
      exec,
      fs: { ensureDir() {} },
      logDir: "/var/log/akm",
      akmArgv: ["/usr/local/bin/akm"],
      envPath: false,
    });

  test("unscoped, --rebind and --bundle sync install the same rows for it", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "akm-sync-other-"));
    try {
      writeSandboxConfig({ bundles: { other: { path: other, writable: true } }, defaultBundle: "other" });
      resetConfigCache();
      const bundle = path.basename(stashDir).toLowerCase();
      for (const [id, cron] of [
        ["alpha", "*/15 * * * *"],
        ["beta", "0 2 * * *"],
      ] as const) {
        fs.writeFileSync(path.join(tasksDir, `${id}.yml`), `version: 4\nrun: echo ${id}\nschedule: "${cron}"\n`);
        setSchedulerRefEnabled(`${bundle}//tasks/${id}`, true);
      }

      const rowsAfter = async (sync: (deps: { backend: SchedulerBackend }) => Promise<unknown>) => {
        const exec = memoryExec();
        await sync({ backend: backendFor(exec) });
        return listBlocks(exec.current());
      };
      const unscoped = await rowsAfter((deps) => akmTasksSync(deps));
      const rebind = await rowsAfter((deps) => akmTasksSync(deps, undefined, { rebind: true }));
      const scoped = await rowsAfter((deps) => akmTasksSync(deps, bundle));

      expect(unscoped.map((block) => block.id).sort()).toEqual(["alpha", "beta"]);
      expect(rebind).toEqual(unscoped);
      expect(scoped).toEqual(unscoped);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});

// #1236: when AKM_BUNDLE_DIR names a configured bundle that is disabled, an
// unscoped sync does not throw: it removes that bundle's rows and still
// installs the other bundles' enabled tasks.
describe("akmTasksSync — working stash is a disabled configured bundle", () => {
  test("unscoped sync removes the disabled bundle's rows and installs the other bundles' tasks", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "akm-sync-other-"));
    const tools = fs.mkdtempSync(path.join(os.tmpdir(), "akm-sync-tools-"));
    try {
      fs.mkdirSync(path.join(other, "tasks"), { recursive: true });
      fs.mkdirSync(path.join(tools, "scripts"), { recursive: true });
      fs.writeFileSync(path.join(tools, "scripts", "ok.sh"), "#!/bin/sh\necho ok\n", { mode: 0o755 });
      // gamma names an asset in a third bundle, so syncing it reads across bundles.
      fs.writeFileSync(
        path.join(other, "tasks", "gamma.yml"),
        'version: 4\nuses: tools//scripts/ok.sh\nschedule: "0 6 * * *"\n',
      );
      const exec = memoryExec();
      const backend = CRON_BACKEND({
        exec,
        fs: { ensureDir() {} },
        logDir: "/var/log/akm",
        akmArgv: ["/usr/local/bin/akm"],
        envPath: false,
      });
      writeSandboxConfig({
        bundles: {
          mine: { path: stashDir, writable: true },
          other: { path: other, writable: true },
          tools: { path: tools, writable: false },
        },
        defaultBundle: "other",
      });
      resetConfigCache();
      fs.writeFileSync(path.join(tasksDir, "alpha.yml"), 'version: 4\nrun: echo alpha\nschedule: "*/15 * * * *"\n');
      setSchedulerRefEnabled("mine//tasks/alpha", true);
      setSchedulerRefEnabled("other//tasks/gamma", true);
      await akmTasksSync({ backend });
      expect(
        listBlocks(exec.current())
          .map((block) => block.id)
          .sort(),
      ).toEqual(["alpha", "gamma"]);

      writeSandboxConfig({
        bundles: {
          mine: { path: stashDir, enabled: false },
          other: { path: other, writable: true },
          tools: { path: tools, writable: false },
        },
        defaultBundle: "other",
      });
      resetConfigCache();
      const result = await akmTasksSync({ backend });
      expect(result.failures).toEqual([]);
      expect(listBlocks(exec.current()).map((block) => block.id)).toEqual(["gamma"]);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
      fs.rmSync(tools, { recursive: true, force: true });
    }
  });
});

// Another installation sharing this crontab (another config dir, HOME or
// XDG_CONFIG_HOME) writes rows naming a bundle of the same name. Every row
// carries its installation's working stash as AKM_BUNDLE_DIR, so they are its
// rows, not this one's (#846).
describe("akmTasksSync — rows another installation wrote", () => {
  test.each([
    ["another config dir", "AKM_BUNDLE_DIR=/opt/b/stash AKM_CONFIG_DIR=/opt/b/config"],
    ["another HOME or XDG_CONFIG_HOME", "AKM_BUNDLE_DIR=/opt/b/stash"],
  ])("a row from %s is left alone, and its id is reported as taken", async (_label, environment) => {
    writeTask("backup", "0 3 * * *");
    writeTask("nightly", "0 4 * * *", false);
    const foreignRow = `0 3 * * * ${environment} /usr/local/bin/akm task run nightly --bundle stash --scheduled > /var/log/akm/nightly.log 2>&1`;
    const exec = memoryExec(["# akm:task nightly BEGIN", foreignRow, "# akm:task nightly END", ""].join("\n"));
    const backend = CRON_BACKEND({
      exec,
      fs: { ensureDir() {} },
      logDir: "/var/log/akm",
      akmArgv: ["/usr/local/bin/akm"],
      envPath: false,
    });

    const preview = await akmTasksSyncPlan({ backend });
    expect(preview.removes).toEqual([]);
    expect(preview.adds.map((add) => add.id)).toEqual(["backup"]);
    await akmTasksSync({ backend });
    expect(exec.current()).toContain(foreignRow);

    // Enabling a task with that id here collides instead of taking the row over.
    setSchedulerRefEnabled("stash//tasks/nightly", true);
    const collision = await akmTasksSync({ backend });
    expect(collision.failures).toEqual([
      expect.objectContaining({ ref: "stash//tasks/nightly", reason: expect.stringContaining("already scheduled") }),
    ]);
    expect(exec.current()).toContain(foreignRow);
  });

  test("a flat bundle whose task files are all v2/v3 keeps its row until `akm migrate apply` converts them", async () => {
    const flat = fs.mkdtempSync(path.join(os.tmpdir(), "akm-sync-flat-"));
    try {
      fs.writeFileSync(path.join(flat, "weekly.yml"), "version: 3\nrun: echo weekly\nakm:\n  schedule: '0 5 * * 0'\n");
      writeSandboxConfig({ bundles: { flat: { path: flat, writable: true } }, defaultBundle: "flat" });
      resetConfigCache();
      setSchedulerRefEnabled("flat//weekly", true);
      const row = [
        "# akm:task weekly BEGIN",
        `0 5 * * 0 ${sandboxRowEnvironmentInline(stashDir)} /usr/local/bin/akm task run weekly --bundle flat --scheduled > /var/log/akm/weekly.log 2>&1`,
        "# akm:task weekly END",
        "",
      ].join("\n");
      const exec = memoryExec(row);
      const backend = CRON_BACKEND({
        exec,
        fs: { ensureDir() {} },
        logDir: "/var/log/akm",
        akmArgv: ["/usr/local/bin/akm"],
        envPath: false,
      });

      const result = await akmTasksSync({ backend });
      expect(result.removed).toEqual([]);
      expect(result.failures).toEqual([
        expect.objectContaining({ ref: "flat//weekly", reason: expect.stringContaining("akm migrate apply") }),
      ]);
      expect(exec.current()).toBe(row);
    } finally {
      fs.rmSync(flat, { recursive: true, force: true });
    }
  });
});

// A cron row over 1000 bytes runs a wrapper script (`sh <script>`). Sync must
// see it as the row it already has: unchanged, or an update, never an add.
describe("akmTasksSync — rows spilled into a wrapper script", () => {
  function spillingBackend(exec: CronExec, files: Map<string, string>) {
    return CRON_BACKEND({
      exec,
      fs: {
        ensureDir() {},
        writeFile(file, content) {
          files.set(file, content);
        },
        readFile(file) {
          const content = files.get(file);
          if (content === undefined) throw new Error(`ENOENT: ${file}`);
          return content;
        },
      },
      logDir: "/var/log/akm",
      akmArgv: [`/${"x".repeat(1100)}`],
      envPath: false,
    });
  }

  test("a spilled row is unchanged on the next sync and its dry-run", async () => {
    writeTask("alpha", "*/15 * * * *");
    const files = new Map<string, string>();
    const exec = memoryExec();
    const backend = spillingBackend(exec, files);

    expect((await akmTasksSync({ backend })).installed).toEqual(["alpha"]);
    expect(exec.current()).toContain("sh /var/log/akm/.akm-cron-wrapper-alpha-");

    const preview = await akmTasksSyncPlan({ backend });
    expect(preview).toMatchObject({ adds: [], updates: [], removes: [], unchanged: ["alpha"], failures: [] });
    expect((await akmTasksSync({ backend })).unchanged).toEqual(["alpha"]);
  });

  test("a spilled row 0.9.0 – 0.9.17-alpha.6 wrote is an update", async () => {
    writeTask("alpha", "*/15 * * * *");
    const context = path.join(stashDir, "legacy-context.json");
    fs.writeFileSync(context, JSON.stringify({ version: 1, environment: { AKM_BUNDLE_DIR: stashDir } }));
    const wrapper = "/var/log/akm/.akm-cron-wrapper-alpha-0123456789abcdef.sh";
    const files = new Map([
      [
        wrapper,
        `#!/bin/sh\nexec /${"x".repeat(1100)} --scheduler-context ${context} task run alpha --bundle stash --scheduled\n`,
      ],
    ]);
    const exec = memoryExec(
      `# akm:task alpha BEGIN\n*/15 * * * * sh ${wrapper} > /var/log/akm/alpha.log 2>&1\n# akm:task alpha END\n`,
    );

    const preview = await akmTasksSyncPlan({ backend: spillingBackend(exec, files) });
    expect(preview).toMatchObject({ adds: [], removes: [], failures: [] });
    expect(preview.updates.map((update) => update.id)).toEqual(["alpha"]);
  });
});

describe("akmTasksSync — website/npm bundles cannot carry scheduler state", () => {
  const backendFor = (exec: CronExec) => {
    return CRON_BACKEND({
      exec,
      fs: { ensureDir() {} },
      logDir: "/var/log/akm",
      akmArgv: ["/usr/local/bin/akm"],
      envPath: false,
    });
  };

  beforeEach(() => {
    writeSandboxConfig({
      bundles: {
        stash: { path: stashDir, writable: true },
        docs: { website: { url: "https://example.test/docs/" } },
      },
      defaultBundle: "stash",
    });
  });

  test("unscoped sync installs the filesystem bundle's task and skips the enabled website bundle", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");

    const result = await akmTasksSync({ backend });

    expect(result.installed).toEqual(["alpha"]);
    expect(exec.current()).toContain("//tasks/alpha --scheduled");
  });

  test("scoped sync against the website bundle fails with a clear usage error, not a write-target ConfigError", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    writeTask("alpha", "*/15 * * * *");

    await expect(akmTasksSync({ backend }, "docs")).rejects.toThrow(
      /Bundle "docs" has kind "website"; task scheduling is only supported for filesystem and git bundles\./,
    );
  });
});

// An unscoped (multi-bundle) sync must isolate one bundle's own anomaly: one
// bundle whose `tasks/` cannot be listed must not abort every OTHER selected
// bundle's sync. A scoped sync naming exactly that bundle is a different case:
// its one failure IS the whole operation, so it rethrows instead of reporting.
describe("akmTasksSync — one bundle's poisoned source set does not cost every OTHER bundle its sync", () => {
  const backendFor = (exec: CronExec) => {
    return CRON_BACKEND({
      exec,
      fs: { ensureDir() {} },
      logDir: "/var/log/akm",
      akmArgv: ["/usr/local/bin/akm"],
      envPath: false,
    });
  };

  function makePoisonedBundle(): { poisonedDir: string; cleanup: () => void } {
    const poisonedDir = fs.mkdtempSync(path.join(os.tmpdir(), "akm-tasks-sync-poisoned-"));
    // A `tasks` entry that is a regular file: listing it fails for the whole
    // bundle, not for a single source.
    fs.writeFileSync(path.join(poisonedDir, "tasks"), "not a directory\n");
    return { poisonedDir, cleanup: () => fs.rmSync(poisonedDir, { recursive: true, force: true }) };
  }

  test("the healthy bundle still installs its task; the poisoned bundle is reported, not thrown", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    const poisoned = makePoisonedBundle();

    try {
      writeSandboxConfig({
        bundles: {
          stash: { path: stashDir, writable: true },
          poisoned: { path: poisoned.poisonedDir, writable: true },
        },
        defaultBundle: "stash",
      });
      writeTask("alpha", "*/15 * * * *");

      const result = await akmTasksSync({ backend });

      expect(result.installed).toEqual(["alpha"]);
      expect(exec.current()).toContain("//tasks/alpha --scheduled");
      expect(
        result.failures.some(
          (failure) => failure.path === "poisoned" && /ENOTDIR|not a directory/i.test(failure.reason),
        ),
      ).toBe(true);
    } finally {
      poisoned.cleanup();
    }
  });

  test("a sync scoped to the poisoned bundle rethrows its error instead of reporting it", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    const poisoned = makePoisonedBundle();

    try {
      writeSandboxConfig({
        bundles: {
          stash: { path: stashDir, writable: true },
          poisoned: { path: poisoned.poisonedDir, writable: true },
        },
        defaultBundle: "stash",
      });

      await expect(akmTasksSync({ backend }, "poisoned")).rejects.toThrow(/ENOTDIR|not a directory/i);
    } finally {
      poisoned.cleanup();
    }
  });

  test("an unscoped sync whose only write-capable bundle is poisoned returns a plan reporting it, instead of throwing", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);
    const poisoned = makePoisonedBundle();

    try {
      writeSandboxConfig({
        bundles: {
          poisoned: { path: poisoned.poisonedDir, writable: true },
        },
        defaultBundle: "poisoned",
      });

      const result = await akmTasksSync({ backend });

      expect(result.installed).toEqual([]);
      expect(
        result.failures.some(
          (failure) => failure.path === "poisoned" && /ENOTDIR|not a directory/i.test(failure.reason),
        ),
      ).toBe(true);
    } finally {
      poisoned.cleanup();
    }
  });

  test("a scoped sync against an unconfigured bundle rethrows the original usage error, not a config error", async () => {
    const exec = memoryExec();
    const backend = backendFor(exec);

    await expect(akmTasksSync({ backend }, "nope")).rejects.toMatchObject({
      name: "UsageError",
      code: "INVALID_FLAG_VALUE",
    });
  });
});

// A disabled bundle's rows are removed one at a time: one removal that fails
// is reported and never costs the other rows their own removal.
describe("akmTasksSync — one failing removal does not stop the others", () => {
  test("the removable row goes; the failing one is reported", async () => {
    writeSandboxConfig({
      bundles: {
        stash: { path: stashDir, writable: true },
        archived: { path: path.join(stashDir, "..", "archived"), writable: true, enabled: false },
      },
      defaultBundle: "stash",
    });
    const row = (id: string) => ({
      id,
      nativeId: id,
      target: "archived",
      binding: ["/opt/akm"],
      contextPath: "/data/context.json",
      invocation: ["task", "run", id, "--bundle", "archived", "--scheduled"],
      signature: `sig-${id}`,
    });
    const removed: string[] = [];
    const backend: SchedulerBackend = {
      name: "cron",
      install() {},
      uninstall(nativeId) {
        if (nativeId === "bad") throw new Error("injected uninstall failure");
        removed.push(nativeId);
      },
      setEnabled() {},
      list: () => [row("bad"), row("good")],
    };

    const result = await akmTasksSync({ backend });

    expect(result.removed).toEqual(["good"]);
    expect(removed).toEqual(["good"]);
    expect(result.failures).toEqual([{ path: "bad", reason: "injected uninstall failure" }]);
  });
});
