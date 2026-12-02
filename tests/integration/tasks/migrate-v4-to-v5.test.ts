// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm migrate apply`: every version 4 task file becomes version 5 by the design's "Names" table, after the check a
 * start makes of it, and so does a file named on the command line. A named file that cannot convert blocks the plan;
 * one that was not named is left as it is, which 0.10 still runs, and listed as skipped with why. The pure planner is
 * `src/migrate/steps/task-v5/task-to-v5.ts`; the step is `task-v5-migrate.ts`.
 */

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { main } from "../../../scripts/akm-migrate";
import { resetConfigCache } from "../../../src/core/config/config";
import { getDataDir } from "../../../src/core/paths";
import { runMigration } from "../../../src/migrate/run";
import { planTaskToV5File } from "../../../src/migrate/steps/task-v5/task-to-v5";
import {
  applyTaskFilesV5Migration,
  inspectTaskFilesV5Migration,
} from "../../../src/migrate/steps/task-v5/task-v5-migrate";
import { formatMigratePlain } from "../../../src/output/text/migrate";
import { parseTaskSource } from "../../../src/tasks/source/parse-task-source";
import { checkTaskV5 } from "../../../src/tasks/v5/check";
import { TASK_SOURCE_V5_VERSION } from "../../../src/tasks/v5/source";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  writeSandboxConfig({});
  resetConfigCache();
});

afterEach(() => {
  resetConfigCache();
  storage.cleanup();
});

function put(relative: string, text: string): string {
  const file = path.join(storage.stashDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o640 });
  return file;
}

const task = (name: string, text: string): string => put(`tasks/${name}.yml`, text);
const read = (file: string): string => fs.readFileSync(file, "utf8");
/** The version a v5 file's document holds, read the way every reader reads it. */
function versionOf(file: string): string | undefined {
  const parsed = parseTaskSource({ yaml: read(file), filePath: file });
  return parsed.version === 4 ? undefined : parsed.v5.version;
}

const ENVIRONMENT_NOTE = /clean one.*`inherit:`/;

/** The planner's output for a v4 task text, parsed. */
function convert(text: string): {
  out: Record<string, unknown> & { steps?: Record<string, unknown>[] };
  notes: readonly string[];
} {
  const outcome = planTaskToV5File({
    filePath: path.join(storage.stashDir, "tasks", "t.yml"),
    bytes: Buffer.from(text),
    mode: 0o640,
    writable: true,
  });
  if (outcome.status !== "converted") throw new Error(`not converted: ${outcome.reason} ${outcome.detail ?? ""}`);
  return { out: parseYaml(outcome.after.toString("utf8")), notes: outcome.notes };
}

function blockedReason(text: string): string {
  const outcome = planTaskToV5File({
    filePath: path.join(storage.stashDir, "tasks", "t.yml"),
    bytes: Buffer.from(text),
    mode: 0o640,
    writable: true,
  });
  expect(outcome.status).toBe("blocked");
  return `${outcome.reason}: ${outcome.detail ?? ""}`;
}

describe("the Names table", () => {
  test("version: 4 becomes the one beta this build reads", () => {
    expect(convert("version: 4\nrun: echo hi\n").out.version).toBe(TASK_SOURCE_V5_VERSION);
  });

  test("a task's uses: <ref> becomes run: <ref>", () => {
    expect(convert("version: 4\nuses: commands/report\n").out).toMatchObject({ run: "commands/report" });
    expect(convert("version: 4\nuses: scripts/report.sh\n").out).toMatchObject({ run: "scripts/report.sh" });
  });

  test("uses: akm/command with a ref becomes run: plus arguments:", () => {
    const { out } = convert(
      "version: 4\nuses: akm/command\nwith:\n  ref: commands/report\n  arguments: the weekly one\n",
    );
    expect(out).toMatchObject({ run: "commands/report", arguments: "the weekly one" });
    expect(out.uses).toBeUndefined();
    expect(out.with).toBeUndefined();
  });

  test("uses: akm/command with content becomes prompt:", () => {
    const { out } = convert("version: 4\nuses: akm/command\nwith:\n  content: |\n    Write the plan.\n    Be brief.\n");
    expect(out.prompt).toBe("Write the plan.\nBe brief.\n");
    expect(out.run).toBeUndefined();
  });

  test("a task's run: <shell line> becomes exec:, as written, and working-directory: becomes cwd:", () => {
    const line = "wc -l < plan.md | tee out.txt && echo 'done: ok'";
    const { out } = convert(`version: 4\nshell: sh\nworking-directory: work\nrun: ${JSON.stringify(line)}\n`);
    expect(out).toMatchObject({ exec: line, cwd: "work" });
    expect(out.run).toBeUndefined();
    expect(out.shell).toBeUndefined();
    expect(out["working-directory"]).toBeUndefined();
  });

  test("a task's maxRetries becomes max-retries; harness, connection, model, timeout, inputs and schedule are as written", () => {
    const { out } = convert(
      [
        "version: 4",
        "name: weekly",
        "description: d",
        "tags: [a]",
        "inputs:",
        "  date: { type: string, required: true }",
        "uses: commands/report",
        "harness: claude",
        "connection: lab",
        "model: m1",
        "timeout: 20m",
        "maxRetries: 2",
        "schedule:",
        "  - cron: '@daily'",
        "    inputs: { date: x }",
        "",
      ].join("\n"),
    );
    expect(out).toMatchObject({
      name: "weekly",
      description: "d",
      tags: ["a"],
      inputs: { date: { type: "string", required: true } },
      harness: "claude",
      connection: "lab",
      model: "m1",
      timeout: "20m",
      "max-retries": 2,
      schedule: [{ cron: "@daily", inputs: { date: "x" } }],
    });
    expect(out.maxRetries).toBeUndefined();
  });

  test("a steps: task: run -> exec, prompt ref -> run, prompt text -> prompt, task -> run, retries -> max-retries", () => {
    const { out } = convert(
      [
        "version: 4",
        "steps:",
        "  - name: a",
        "    run: ./fetch.sh --all",
        "    retries: 2",
        "    timeout: 5m",
        "  - name: b",
        "    prompt: commands/summarize",
        "    harness: claude",
        "    expect: [title]",
        "  - name: c",
        "    prompt: Write the plan for me.",
        "  - name: d",
        "    task: tasks/child",
        "",
      ].join("\n"),
    );
    expect(out.steps).toEqual([
      { name: "a", exec: "./fetch.sh --all", "max-retries": 2, timeout: "5m" },
      { name: "b", run: "commands/summarize", harness: "claude", expect: ["title"] },
      { name: "c", prompt: "Write the plan for me." },
      { name: "d", run: "tasks/child" },
    ]);
  });

  test("working-directory on a steps: task becomes the task's cwd:", () => {
    expect(convert("version: 4\nworking-directory: w\nsteps:\n  - name: a\n    run: ls\n").out.cwd).toBe("w");
  });

  test("an env: map becomes a list with one NAME: value entry per variable, on a task and on a step", () => {
    const { out } = convert(
      "version: 4\nenv:\n  LEVEL: info\n  N: 3\nsteps:\n  - name: a\n    run: ls\n    env:\n      FLAG: true\n",
    );
    expect(out.env).toEqual([{ LEVEL: "info" }, { N: 3 }]);
    expect(out.steps?.[0]?.env).toEqual([{ FLAG: true }]);
  });

  test("a shell line that is exactly `akm exec --env <ref>... -- <rest>` becomes env: refs and exec: <rest>", () => {
    const { out } = convert(
      "version: 4\nenv:\n  X: 1\nrun: akm exec --env env/lab --env team//env/deploy -- ./go.sh --now\n",
    );
    expect(out.exec).toBe("./go.sh --now");
    expect(out.env).toEqual(["env/lab", "team//env/deploy", { X: 1 }]);
  });

  test("any other shell line that mentions akm exec stays exec:, unchanged", () => {
    for (const line of [
      "akm exec --env env/lab --secret secrets/k:K -- ./go.sh",
      "echo hi && akm exec --env env/lab -- ./go.sh",
      "akm exec --env env/lab ./go.sh",
    ]) {
      const { out } = convert(`version: 4\nrun: ${JSON.stringify(line)}\n`);
      expect(out.exec).toBe(line);
      expect(out.env).toBeUndefined();
    }
  });
});

describe("lock", () => {
  test("a steps: task is written with lock: true", () => {
    expect(convert("version: 4\nsteps:\n  - name: a\n    run: ls\n").out.lock).toBe(true);
  });

  test("a task that is one command is written without a lock", () => {
    for (const text of ["version: 4\nrun: ls\n", "version: 4\nuses: commands/x\n"]) {
      expect(convert(text).out.lock).toBeUndefined();
    }
  });
});

describe("comments", () => {
  function convertedText(text: string): string {
    const outcome = planTaskToV5File({
      filePath: path.join(storage.stashDir, "tasks", "t.yml"),
      bytes: Buffer.from(text),
      mode: 0o640,
      writable: true,
    });
    if (outcome.status !== "converted") throw new Error(`not converted: ${outcome.reason}`);
    return outcome.after.toString("utf8");
  }

  test("a comment stays on the key it was on, under that key's version 5 name, and inside values kept as written", () => {
    const text = convertedText(
      [
        "# Nightly fetch.",
        "",
        "version: 4",
        "description: Fetch it # why",
        "inputs:",
        "  # the day to fetch",
        "  day: { type: string }",
        "# where it runs",
        "working-directory: w",
        "maxRetries: 2 # twice is enough",
        "run: ./fetch.sh",
        "# end of file",
        "",
      ].join("\n"),
    );
    expect(text).toBe(
      [
        "# Nightly fetch.",
        "",
        `version: ${TASK_SOURCE_V5_VERSION}`,
        "description: Fetch it # why",
        "inputs:",
        "  # the day to fetch",
        "  day: { type: string }",
        "# where it runs",
        "cwd: w",
        "max-retries: 2 # twice is enough",
        "exec: ./fetch.sh",
        "",
        "# end of file",
        "",
      ].join("\n"),
    );
  });

  test("a step's comments stay on that step, under its keys' version 5 names", () => {
    const text = convertedText(
      [
        "version: 4",
        "# the steps",
        "steps:",
        "  # first, fetch",
        "  - name: a",
        "    run: ./fetch.sh # the fetcher",
        "    retries: 1 # once more",
        "  - name: b",
        "    # the child does the rest",
        "    task: tasks/child",
        "",
      ].join("\n"),
    );
    expect(text).toBe(
      [
        `version: ${TASK_SOURCE_V5_VERSION}`,
        "lock: true",
        "cwd: .",
        "# the steps",
        "steps:",
        "  # first, fetch",
        "  - name: a",
        "    exec: ./fetch.sh # the fetcher",
        "    max-retries: 1 # once more",
        "  - name: b",
        "    # the child does the rest",
        "    run: tasks/child",
        "",
      ].join("\n"),
    );
  });

  test("a comment on a key version 5 drops goes with it", () => {
    expect(convertedText("version: 4\nshell: bash # needs bash\nrun: ls\n")).not.toContain("needs bash");
  });
});

describe("what to change by hand", () => {
  test("a steps: task's shell steps are reported as having received AKM_PARAMS and AKM_STEPS", () => {
    const { notes } = convert(
      "version: 4\nsteps:\n  - name: a\n    run: ls\n  - name: b\n    run: pwd\n  - name: c\n    prompt: Hello there.\n",
    );
    expect(notes[0]).toMatch(/Steps a, b .*AKM_PARAMS.*AKM_STEPS.*\$AKM_TASK_STATE/);
    expect(notes.filter((note) => note.includes("AKM_PARAMS"))).toHaveLength(1);
  });

  test("a prompt step is reported with what v4 appended to it: the values when there are inputs, earlier results after the first step", () => {
    const { notes } = convert(
      [
        "version: 4",
        "inputs:",
        "  date: { type: string, required: true }",
        "steps:",
        "  - name: a",
        "    prompt: First.",
        "  - name: b",
        "    prompt: commands/second",
        "",
      ].join("\n"),
    );
    expect(notes).toEqual([
      expect.stringMatching(/^Step a: .*the task's values appended/),
      expect.stringMatching(/^Step b: .*the task's values and the earlier steps' results appended/),
      expect.stringMatching(ENVIRONMENT_NOTE),
    ]);
  });

  test("a first prompt step of a task with no inputs had nothing appended and is not reported", () => {
    expect(convert("version: 4\nsteps:\n  - name: a\n    prompt: First.\n").notes).toEqual([
      expect.stringMatching(ENVIRONMENT_NOTE),
    ]);
  });

  test("shell: bash is dropped and reported; shell: sh is not", () => {
    expect(convert("version: 4\nshell: bash\nrun: ls\n").notes).toEqual([
      expect.stringMatching(/shell: bash/),
      expect.stringMatching(ENVIRONMENT_NOTE),
    ]);
    expect(convert("version: 4\nshell: sh\nrun: ls\n").notes).toEqual([expect.stringMatching(ENVIRONMENT_NOTE)]);
  });

  test("a task that is one command has only the environment to change by hand", () => {
    expect(convert("version: 4\nrun: ls\n").notes).toEqual([expect.stringMatching(ENVIRONMENT_NOTE)]);
  });

  test("a task with no working-directory keeps the bundle root and is told steps no longer inherit akm's environment", () => {
    const { out, notes } = convert("version: 4\nsteps:\n  - name: a\n    run: ls\n");
    expect(out.cwd).toBe(".");
    expect(notes).toContainEqual(expect.stringMatching(ENVIRONMENT_NOTE));
    expect(convert("version: 4\nuses: commands/report\n").out.cwd).toBe(".");
  });
});

describe("a file that cannot convert", () => {
  test.each([
    ["uses: workflows/...", "version: 4\nuses: workflows/x\n"],
    ["output", "version: 4\nuses: commands/x\noutput: { type: object }\n"],
    ["agent", "version: 4\nuses: commands/x\nagent: agents/a\n"],
    ["engine", "version: 4\nuses: commands/x\nengine: lab\n"],
    ["inference", "version: 4\nuses: commands/x\ninference: { temperature: 0 }\n"],
    ["tools", "version: 4\nuses: commands/x\ntools: [a]\n"],
    ["redact", "version: 4\nuses: commands/x\nredact: [TOKEN]\n"],
    ["maxSteps", "version: 4\nuses: commands/x\nmaxSteps: 3\n"],
    ["shell: zsh", "version: 4\nshell: zsh\nrun: ls\n"],
  ])("%s has no version 5 form", (key, text) => {
    expect(blockedReason(text)).toContain(`no-version-5-form: version 5 has no form for ${key}`);
  });

  test("it is left untouched on disk and reported with the reason", async () => {
    const text = "version: 4\nuses: commands/x\noutput: { type: object }\n";
    const file = task("blocked", text);
    const status = await applyTaskFilesV5Migration([file]);
    expect(read(file)).toBe(text);
    expect(status.status).toBe("blocked");
    expect(status.files).toEqual([
      expect.objectContaining({ filePath: file, status: "blocked", reason: "no-version-5-form" }),
    ]);
    expect(status.blockers[0]).toContain("output");
  });

  test("a file that is not under a bundle's tasks folder is reported, not read", async () => {
    const outside = path.join(storage.root, "outside.yml");
    fs.writeFileSync(outside, "version: 4\nrun: ls\n");
    const status = await applyTaskFilesV5Migration([outside]);
    expect(status.files).toEqual([expect.objectContaining({ status: "blocked", reason: "not-a-task-file" })]);
    expect(read(outside)).toBe("version: 4\nrun: ls\n");
  });

  test("a file already at version 5 is skipped and unchanged", async () => {
    const text = `version: ${TASK_SOURCE_V5_VERSION}\nexec: ls\n`;
    const file = task("done", text);
    const status = await applyTaskFilesV5Migration([file]);
    expect(status.files).toEqual([expect.objectContaining({ status: "skipped", reason: "already-v5" })]);
    expect(status.status).toBe("current");
    expect(read(file)).toBe(text);
  });
});

describe("the check a start makes", () => {
  test("a converted file is written only after it passes, and passes checkTaskV5 as written", async () => {
    put("commands/report.md", "Write the report.\n");
    put("scripts/fetch.sh", "#!/bin/sh\necho hi\n");
    put("env/lab.env", "A=1\n");
    const file = task(
      "weekly",
      [
        "version: 4",
        "inputs:",
        "  date: { type: string, default: today }",
        "env:",
        "  LEVEL: info",
        "steps:",
        "  - name: a",
        "    run: akm exec --env env/lab -- echo ok",
        "  - name: b",
        "    prompt: commands/report",
        "  - name: c",
        "    prompt: Say it again.",
        "",
      ].join("\n"),
    );
    const status = await applyTaskFilesV5Migration([file]);
    expect(status.files).toEqual([expect.objectContaining({ filePath: file, status: "converted" })]);
    expect(versionOf(file)).toBe(TASK_SOURCE_V5_VERSION);
    expect(parseYaml(read(file)).cwd).toBe(".");
    expect(status.files[0]?.notes).toContainEqual(expect.stringMatching(ENVIRONMENT_NOTE));
    await checkTaskV5({ ref: "tasks/weekly", bundle: { name: "stash", dir: storage.stashDir } });
    const converted = read(file);
    const again = await applyTaskFilesV5Migration([file]);
    expect(again.files).toEqual([expect.objectContaining({ status: "skipped", reason: "already-v5" })]);
    expect(read(file)).toBe(converted);
  });

  test("a file the checker refuses is not written, and the reason is the checker's", async () => {
    const text = "version: 4\nuses: commands/missing\n";
    const file = task("nothing", text);
    const status = await applyTaskFilesV5Migration([file]);
    expect(read(file)).toBe(text);
    expect(status.files).toEqual([
      expect.objectContaining({
        status: "blocked",
        reason: "version-5-check-failed",
        detail: expect.stringContaining("commands/missing"),
      }),
    ]);
    expect(status.applied).toBeUndefined();
  });

  test("a prompt that holds ${name} that is no input or step is refused, not rewritten", async () => {
    const text = "version: 4\nsteps:\n  - name: a\n    prompt: Use ${HOME} here.\n";
    const file = task("literal", text);
    const status = await applyTaskFilesV5Migration([file]);
    expect(read(file)).toBe(text);
    expect(status.files[0]).toMatchObject({ status: "blocked", reason: "version-5-check-failed" });
  });

  test("a task that runs a version 4 task converts with it, named or not", async () => {
    const parent = task("parent", "version: 4\nsteps:\n  - name: a\n    task: tasks/child\n");
    const child = task("child", "version: 4\nrun: ls\n");
    const status = await applyTaskFilesV5Migration([parent]);
    expect(status.files.map((file) => [file.filePath, file.status])).toEqual([
      [child, "converted"],
      [parent, "converted"],
    ]);
    await checkTaskV5({ ref: "tasks/parent", bundle: { name: "stash", dir: storage.stashDir } });
  });

  test("a parent is refused when the version 4 task it runs cannot convert", async () => {
    const parent = task("parent", "version: 4\nsteps:\n  - name: a\n    task: tasks/child\n");
    const child = task("child", "version: 4\nuses: commands/x\noutput: { type: object }\n");
    const status = await applyTaskFilesV5Migration([parent, child]);
    expect(status.files.map((file) => file.status)).toEqual(["blocked", "blocked"]);
    expect(read(parent)).toContain("version: 4");
  });
});

/** Every file under the stash, with its bytes. */
function snapshot(): Record<string, string> {
  return Object.fromEntries(
    (fs.readdirSync(storage.stashDir, { recursive: true }) as string[])
      .map((relative) => path.join(storage.stashDir, relative))
      .filter((file) => fs.lstatSync(file).isFile())
      .map((file) => [file, read(file)]),
  );
}

describe("every version 4 file converts", () => {
  test("`apply` with no files converts every version 4 file in every bundle, each backed up", async () => {
    const team = path.join(storage.root, "team");
    writeSandboxConfig({ bundles: { team: { path: team, writable: true, adapter: "akm" } } });
    resetConfigCache();
    const texts = ["version: 4\nrun: ls\n", "version: 4\nuses: commands/report\n", "version: 4\nrun: pwd\n"];
    put("commands/report.md", "Report.\n");
    const files = [task("a", texts[0] as string), task("nested/b", texts[1] as string)];
    fs.mkdirSync(path.join(team, "tasks"), { recursive: true });
    files.push(path.join(team, "tasks", "c.yml"));
    fs.writeFileSync(files[2] as string, texts[2] as string);

    const preview = await runMigration({ apply: false });
    expect(preview.status).toBe("ready");
    expect(snapshot()[files[0] as string]).toBe(texts[0] as string);

    const plan = await runMigration({ apply: true });
    expect(plan.status).toBe("current");
    expect(plan.taskFilesV5?.map((file) => [file.filePath, file.status]).sort()).toEqual(
      files.map((file) => [file, "converted"]).sort(),
    );
    for (const file of files) expect(versionOf(file)).toBe(TASK_SOURCE_V5_VERSION);
    const backups = path.join(plan.taskFilesV5BackupPath as string, "files");
    expect(
      fs
        .readdirSync(backups)
        .map((name) => read(path.join(backups, name)))
        .sort(),
    ).toEqual([...texts].sort());
  });

  test("a file with no version 5 form is left as it is and listed, and the others convert", async () => {
    const stuck = "version: 4\nuses: commands/x\noutput: { type: object }\n";
    const left = task("left", stuck);
    const first = task("first", "version: 4\nrun: ls\n");
    const second = task("second", "version: 4\nrun: pwd\n");

    const preview = await runMigration({ apply: false });
    expect(preview.status).toBe("ready");
    expect(preview.blockers).toEqual([]);
    const plan = await runMigration({ apply: true });
    expect(plan.status).toBe("current");
    expect(plan.blockers).toEqual([]);
    expect(versionOf(first)).toBe(TASK_SOURCE_V5_VERSION);
    expect(versionOf(second)).toBe(TASK_SOURCE_V5_VERSION);
    expect(read(left)).toBe(stuck);
    expect(formatMigratePlain(plan)).toContain(
      `left at version 4 (0.10 still runs these; 0.11 does not):\n  - ${left}: no-version-5-form (version 5 has no form for output`,
    );
    const entry = plan.taskFilesV5?.find((file) => file.filePath === left);
    expect(entry).toMatchObject({ status: "skipped", reason: "no-version-5-form" });
    expect(entry?.detail).toContain("output");
    // The runtime still reads it.
    expect(parseTaskSource({ yaml: read(left), filePath: left }).version).toBe(4);
  });

  test("a second apply changes nothing, and still lists the file it cannot convert", async () => {
    task("left", "version: 4\nuses: commands/x\nagent: agents/a\n");
    task("done", "version: 4\nrun: ls\n");
    await runMigration({ apply: true });
    const before = snapshot();

    const again = await runMigration({ apply: true });
    expect(snapshot()).toEqual(before);
    expect(again.status).toBe("current");
    expect(again.taskFilesV5BackupPath).toBeUndefined();
    expect(again.taskFilesV5).toEqual([expect.objectContaining({ status: "skipped", reason: "no-version-5-form" })]);
  });

  test("a home with nothing at version 4 has no version 5 section", async () => {
    task("done", `version: ${TASK_SOURCE_V5_VERSION}\nexec: ls\n`);
    const plan = await runMigration({ apply: true });
    expect(plan.taskFilesV5).toBeUndefined();
    expect(plan.status).toBe("current");
  });

  test("a task a version 4 task runs stays at version 4 with it, since a version 4 task does not run a version 5 one", async () => {
    const caller = task("caller", "version: 4\nagent: agents/a\nsteps:\n  - name: a\n    task: tasks/callee\n");
    const calleeText = "version: 4\nrun: ls\n";
    const callee = task("callee", calleeText);
    const free = task("free", "version: 4\nrun: pwd\n");

    const plan = await runMigration({ apply: true });
    expect(plan.status).toBe("current");
    expect(read(callee)).toBe(calleeText);
    expect(versionOf(free)).toBe(TASK_SOURCE_V5_VERSION);
    expect(plan.taskFilesV5?.find((file) => file.filePath === callee)).toMatchObject({
      status: "skipped",
      reason: "run-by-version-4-task",
      detail: expect.stringContaining(caller),
    });
  });

  test("a retired engine: key becomes the connection or harness it names, in the same run", async () => {
    writeSandboxConfig({ connections: { lab: { endpoint: "http://lab:8080/v1", models: { fast: "m" } } } });
    resetConfigCache();
    const file = task("engine", "version: 4\nuses: commands/report\n# the lab box\nengine: lab\n");
    put("commands/report.md", "Report.\n");

    const plan = await runMigration({ apply: true });
    expect(plan.status).toBe("current");
    expect(versionOf(file)).toBe(TASK_SOURCE_V5_VERSION);
    expect(parseYaml(read(file))).toMatchObject({ connection: "lab", run: "commands/report" });
    expect(read(file)).toContain("# the lab box\nconnection: lab");
    expect(read(file)).not.toContain("engine:");
    const before = snapshot();
    await runMigration({ apply: true });
    expect(snapshot()).toEqual(before);
  });

  test("a failed write leaves every file as it was", async () => {
    const texts = { a: "version: 4\nrun: ls\n", b: "version: 4\nrun: pwd\n" };
    const a = task("a", texts.a);
    const b = task("b", texts.b);
    const rename = fs.renameSync.bind(fs);
    spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === b) throw new Error("disk full");
      return rename(from, to);
    }) as typeof fs.renameSync);
    let plan: Awaited<ReturnType<typeof runMigration>>;
    try {
      plan = await runMigration({ apply: true });
    } finally {
      mock.restore();
    }
    expect(plan.failedSteps?.map((step) => step.step)).toEqual(["taskFilesV5"]);
    expect(read(a)).toBe(texts.a);
    expect(read(b)).toBe(texts.b);
  });

  test("a named file converts and an unnamed one beside it does too", async () => {
    const named = task("named", "version: 4\nrun: ls\n");
    const unnamed = task("unnamed", "version: 4\nrun: pwd\n");
    const plan = await runMigration({ apply: true, taskFiles: [named] });
    expect(versionOf(named)).toBe(TASK_SOURCE_V5_VERSION);
    expect(versionOf(unnamed)).toBe(TASK_SOURCE_V5_VERSION);
    expect(plan.taskFilesV5).toEqual([
      expect.objectContaining({ filePath: named, status: "converted" }),
      expect.objectContaining({ filePath: unnamed, status: "converted" }),
    ]);
    expect(plan.taskFilesV5BackupPath).toBeDefined();
  });

  test("a file converted in a writable git bundle is committed there; a person's other edit is left alone", async () => {
    const checkout = path.join(getDataDir(), "bundles", "team");
    const git = (...args: string[]) =>
      Bun.spawnSync(["git", "-C", checkout, ...args])
        .stdout.toString()
        .trim();
    fs.mkdirSync(path.join(checkout, "tasks"), { recursive: true });
    expect(Bun.spawnSync(["git", "init", "-q", "--initial-branch=main", checkout]).exitCode).toBe(0);
    fs.writeFileSync(path.join(checkout, "tasks", "a.yml"), "version: 4\nrun: ls\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "seed");
    fs.writeFileSync(path.join(checkout, "notes.md"), "a person's edit\n");
    writeSandboxConfig({ bundles: { team: { git: "https://example.invalid/acme/team.git", writable: true } } });
    resetConfigCache();

    const plan = await runMigration({ apply: true });

    expect(plan.taskFilesV5).toEqual([expect.objectContaining({ status: "converted" })]);
    expect(versionOf(path.join(checkout, "tasks", "a.yml"))).toBe(TASK_SOURCE_V5_VERSION);
    expect(git("log", "-1", "--format=%s")).toBe("akm migrate apply: taskFilesV5");
    expect(git("show", "--name-only", "--format=", "HEAD")).toBe("tasks/a.yml");
    expect(git("status", "--porcelain")).toBe("?? notes.md");
  });

  test("the converted file's original is backed up", async () => {
    const text = "version: 4\nrun: ls\n";
    const file = task("kept", text);
    const status = await applyTaskFilesV5Migration([file]);
    const backups = fs.readdirSync(path.join(status.backupPath as string, "files"));
    expect(backups).toHaveLength(1);
    expect(read(path.join(status.backupPath as string, "files", backups[0] as string))).toBe(text);
  });

  test("a named version 3 file, older than the migration floor, is reported and left as it is", async () => {
    const text = "version: 3\nuses: commands/report\nakm:\n  schedule: '@daily'\n";
    const file = task("old", text);
    put("commands/report.md", "Report.\n");
    const applied = await runMigration({ apply: true, taskFiles: [file] });
    expect(applied.taskFilesV5).toEqual([
      expect.objectContaining({ filePath: file, status: "blocked", reason: "unsupported-task-version" }),
    ]);
    expect(read(file)).toBe(text);
  });
});

describe("the preview is the apply", () => {
  test("a dangling link or a loop in the bundle, inside a folder or at the top, does not stop the check of a valid conversion", async () => {
    put("commands/r.md", "R.\n");
    put("scripts/ok.sh", "#!/bin/sh\ntrue\n");
    fs.symlinkSync(path.join(storage.stashDir, "nowhere"), path.join(storage.stashDir, "scripts", "z.sh"));
    fs.symlinkSync("loop-b", path.join(storage.stashDir, "scripts", "loop-a"));
    fs.symlinkSync("loop-a", path.join(storage.stashDir, "scripts", "loop-b"));
    fs.symlinkSync(path.join(storage.stashDir, "nowhere"), path.join(storage.stashDir, "dangling"));
    fs.symlinkSync("top-b", path.join(storage.stashDir, "top-a"));
    fs.symlinkSync("top-a", path.join(storage.stashDir, "top-b"));
    const file = task("links", "version: 4\nsteps:\n  - name: a\n    run: ls\n  - name: b\n    prompt: commands/r\n");
    const preview = await inspectTaskFilesV5Migration([file]);
    expect(preview.status).toBe("ready");
  });

  test("the check copies to the temporary folder only the files of the folders it reads assets from, and links nothing", async () => {
    put("commands/r.md", "R.\n");
    put("scripts/ok.sh", "#!/bin/sh\ntrue\n");
    put("tasks/other.yml", `version: ${TASK_SOURCE_V5_VERSION}\nrun: scripts/ok.sh\n`);
    put("workspaces/clips/clip.mp4", "media the check never reads\n");
    // The `cwd:` names a folder under one the check makes empty: it is checked without reading the bundle's.
    const file = task(
      "media",
      "version: 4\nworking-directory: workspaces/clips\nsteps:\n  - name: a\n    prompt: commands/r\n  - name: b\n    task: tasks/other\n",
    );
    // What each temporary folder holds when the check removes it: its files, and any link (to the bundle's folders).
    const written: string[] = [];
    const filesIn = (dir: string, under = ""): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const relative = path.posix.join(under, entry.name);
        if (entry.isSymbolicLink()) return [`link: ${relative}`];
        if (entry.isDirectory()) return [`${relative}/`, ...filesIn(path.join(dir, entry.name), relative)];
        return entry.isFile() ? [relative] : [];
      });
    const rmSync = fs.rmSync;
    const removal = spyOn(fs, "rmSync").mockImplementation((target, options) => {
      if (path.basename(String(target)).startsWith("akm-migrate-v5-")) written.push(...filesIn(String(target)));
      return rmSync(target, options);
    });
    try {
      const applied = await applyTaskFilesV5Migration([file]);
      expect(applied.files).toContainEqual(expect.objectContaining({ filePath: file, status: "converted" }));
    } finally {
      removal.mockRestore();
    }
    const folders = written.filter((entry) => entry.endsWith("/"));
    expect(written.filter((entry) => !folders.includes(entry)).sort()).toEqual([
      "commands/r.md",
      "scripts/ok.sh",
      "tasks/media.yml",
      "tasks/other.yml",
    ]);
    expect(folders).toContain("workspaces/");
    expect(folders).not.toContain("workspaces/clips/");
    expect(read(path.join(storage.stashDir, "workspaces/clips/clip.mp4"))).toBe("media the check never reads\n");
  });

  test("it reports what apply does, writes nothing, and calls the same conversion", async () => {
    put("commands/r.md", "R.\n");
    const text = "version: 4\nsteps:\n  - name: a\n    run: ls\n  - name: b\n    prompt: commands/r\n";
    const file = task("same", text);
    const preview = await inspectTaskFilesV5Migration([file]);
    expect(preview.status).toBe("ready");
    expect(read(file)).toBe(text);
    expect(preview.backupPath).toBeUndefined();

    const applied = await applyTaskFilesV5Migration([file]);
    expect(applied.files).toEqual(preview.files);
    expect(applied.files[0]?.notes?.length).toBeGreaterThan(0);
  });
});

describe("the command line", () => {
  test("`apply` takes task files and no flag", async () => {
    await expect(main(["apply", "--force", "x.yml"])).rejects.toThrow(/`apply` does not accept --force/);
    await expect(main(["apply", "--dry-run", "x.yml"])).rejects.toThrow(/`apply` does not accept --dry-run/);
  });
});
