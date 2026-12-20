// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm migrate apply <workflow-file>...`: a workflow file named on the command line becomes a new version 5 task
 * file, after the check a start makes of it, and stays where it is. A workflow that cannot convert is left as it is
 * and reported with what to change. `akm doctor` lists the workflow files that remain.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { main } from "../../../scripts/akm-migrate/main";
import { collectWorkflowFilesAdvisory } from "../../../src/commands/health/workflow-files";
import { resetConfigCache } from "../../../src/core/config/config";
import { getDataDir } from "../../../src/core/paths";
import { taskFileBackupPath } from "../../../src/migrate/files";
import {
  applyTaskFilesV5Migration,
  inspectTaskFilesV5Migration,
} from "../../../src/migrate/steps/task-v5/task-v5-migrate";
import { getCachePaths, parseGitRepoUrl } from "../../../src/sources/providers/git-provider";
import type { Database } from "../../../src/storage/database";
import { withWorkflowRunsRepo } from "../../../src/storage/repositories/workflow-runs-repository";
import { openStateDatabase } from "../../../src/storage/state-db";
import { checkTaskV5 } from "../../../src/tasks/v5/check";
import { TASK_SOURCE_V5_VERSION } from "../../../src/tasks/v5/source";
import { harnessCalls, promptOf, writeFakeHarness } from "../../_helpers/engine-stubs";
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

const workflow = (name: string, text: string): string => put(`workflows/${name}.md`, text);
const read = (file: string): string => fs.readFileSync(file, "utf8");
const taskFile = (name: string): string => path.join(storage.stashDir, "tasks", `${name}.yml`);

const WEEKLY = [
  "---",
  "type: workflow",
  "description: The weekly report.",
  "when_to_use: When a weekly report is due.",
  "tags: [report, weekly]",
  "params:",
  "  week: { type: string, description: The ISO week, default: 2026-W01 }",
  "  dry_run: { type: boolean, default: false }",
  "defaults: { harness: claude, timeout: 10m }",
  "steps:",
  "  - id: collect",
  "    unit:",
  "      model: fast",
  "      timeout: 90s",
  "      retry: { max: 2, on: [timeout] }",
  "      output:",
  "        type: object",
  "        properties: { count: { type: integer } }",
  "        required: [count]",
  "  - id: write",
  "    inputs: [steps.collect.output]",
  "---",
  "",
  "# Weekly",
  "",
  "## collect",
  "",
  "Collect the numbers for {{ week }}.",
  "",
  "### gate",
  "",
  "The numbers must be complete.",
  "",
  "## write",
  "",
  "Write the report from the numbers.",
  "",
].join("\n");

const withStep = (id: string, unit: string[], body: string): string =>
  ["---", "steps:", `  - id: ${id}`, ...unit, "---", "", `## ${id}`, "", body, ""].join("\n");

async function convert(file: string) {
  const source = fs.realpathSync(file);
  const status = await applyTaskFilesV5Migration([file]);
  // The plan lists every version 4 task file too; the workflow's own entry is the one named.
  const named = status.files.find((entry) => entry.filePath === source);
  return { status, file: named as NonNullable<typeof named> };
}

describe("a prose workflow", () => {
  test("becomes a task file that passes the check a start makes, and the workflow stays", async () => {
    const file = workflow("weekly", WEEKLY);
    const before = read(file);
    const { status, file: result } = await convert(file);

    expect(result).toMatchObject({ status: "converted", reason: "workflow-converted", taskFile: taskFile("weekly") });
    expect(status.status).toBe("current");
    expect(read(file)).toBe(before);
    const document = await checkTaskV5({ ref: "tasks/weekly", bundle: { name: "stash", dir: storage.stashDir } });
    expect(document.steps.map((step) => step.name)).toEqual(["collect", "write"]);
  });

  test("`akm-migrate status <workflow>` reports the conversion and writes nothing", async () => {
    const file = workflow("weekly", WEEKLY);
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await main(["status", file]);
      const plan = JSON.parse(String(log.mock.calls[0]?.[0]));
      expect(plan.taskFilesV5).toEqual([
        expect.objectContaining({ filePath: file, status: "converted", taskFile: taskFile("weekly") }),
      ]);
    } finally {
      log.mockRestore();
    }
    expect(fs.existsSync(taskFile("weekly"))).toBe(false);
  });

  test("its steps work at the bundle root, as the workflow's did", async () => {
    await convert(workflow("weekly", WEEKLY));
    const document = await checkTaskV5({ ref: "tasks/weekly", bundle: { name: "stash", dir: storage.stashDir } });
    expect(document.options.cwd).toBe(".");
  });

  test("keeps its description, tags, lock, inputs, defaults, step options and expected keys", async () => {
    const { file } = await convert(workflow("weekly", WEEKLY));
    const task = parseYaml(read(taskFile("weekly")));

    expect(task).toMatchObject({
      version: "5-beta.1",
      description: "The weekly report.",
      when_to_use: "When a weekly report is due.",
      tags: ["report", "weekly"],
      lock: true,
      cwd: ".",
      harness: "claude",
      timeout: "10m",
      inputs: {
        week: { type: "string", description: "The ISO week", default: "2026-W01" },
        dry_run: { type: "boolean", default: false },
      },
    });
    expect(task.steps[0]).toMatchObject({
      name: "collect",
      model: "fast",
      timeout: "90s",
      "max-retries": 2,
      expect: ["count"],
    });
    expect(file.notes).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Step collect: its output schema is not checked any more beyond the required keys"),
        expect.stringContaining("Step collect: retry.on"),
        expect.stringContaining("Step collect: its `### gate` rubric"),
      ]),
    );
  });

  test("a step's prompt is its text byte for byte, then the run inputs and the earlier results it was given", async () => {
    await convert(workflow("weekly", WEEKLY));
    const task = parseYaml(read(taskFile("weekly")));
    const inputs = "## Run inputs\n- week: ${week}\n- dry_run: ${dry_run}";

    expect(task.steps[0].prompt).toBe(`Collect the numbers for {{ week }}.\n\n${inputs}`);
    expect(task.steps[1].prompt).toBe(
      `Write the report from the numbers.\n\n${inputs}\n\n## Declared inputs\n### steps.collect.output\n\${collect}`,
    );
  });

  test("the converted task runs: a command and an agent step read a file in the bundle, and the agent gets the command's output", async () => {
    const bin = writeFakeHarness(storage.root, "fake-codex", ["the report"]);
    writeSandboxConfig({ harnesses: { fake: { platform: "codex", bin } } });
    resetConfigCache();
    put("notes/in.txt", "numbers from the bundle");
    const file = workflow(
      "reader",
      [
        "---",
        "defaults: { harness: fake }",
        "steps:",
        "  - id: read",
        "    unit:",
        "      exec: { command: [cat, notes/in.txt] }",
        "  - id: ask",
        "    inputs: [steps.read.output]",
        "---",
        "",
        "## read",
        "",
        "Read the numbers.",
        "",
        "## ask",
        "",
        "Write the report from the numbers.",
        "",
      ].join("\n"),
    );
    expect((await convert(file)).file.status).toBe("converted");

    const run = spawnSync(
      "bun",
      [path.resolve(import.meta.dir, "../../../src/cli.ts"), "run", "tasks/reader", "--format", "json"],
      {
        encoding: "utf8",
        env: { ...process.env, BUN_TEST: undefined },
        timeout: 60_000,
      },
    );
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout).result;
    expect(String(result.result).trim()).toBe("the report");
    expect(result.steps.map((step: { name: string; status: string }) => [step.name, step.status])).toEqual([
      ["read", "completed"],
      ["ask", "completed"],
    ]);
    const call = harnessCalls(bin)[0];
    expect(promptOf(call)).toContain("numbers from the bundle");
    expect(fs.realpathSync(call?.cwd ?? "")).toBe(fs.realpathSync(storage.stashDir));
  });

  test("a preview converts the same file an apply does and writes nothing", async () => {
    const file = workflow("weekly", WEEKLY);
    const preview = await inspectTaskFilesV5Migration([file]);
    expect(preview.status).toBe("ready");
    expect(fs.existsSync(taskFile("weekly"))).toBe(false);
    const applied = await applyTaskFilesV5Migration([file]);
    expect(applied.files).toEqual(preview.files);
    expect(applied.applied).toBe(1);
  });

  test("an exec step of plain words becomes exec:, with cwd and inherit", async () => {
    const file = workflow(
      "run",
      withStep(
        "go",
        ["    unit:", "      exec: { command: [echo, hello-world, a=b], cwd: work, pass_env: [HOME] }"],
        "Run it.",
      ),
    );
    const { file: result } = await convert(file);
    expect(parseYaml(read(taskFile("run"))).steps[0]).toEqual({
      name: "go",
      exec: "echo hello-world a=b",
      cwd: "work",
      inherit: ["HOME"],
    });
    expect(result.notes?.join(" ")).toContain("AKM_PARAMS");
  });

  test("lists the task files that name the workflow, and leaves them as they are", async () => {
    const runner = put("tasks/nightly.yml", "version: 4\nuses: workflows/weekly\n");
    const other = put("tasks/other.yml", "version: 4\nrun: echo workflows/weekly-extra\n");
    const { file } = await convert(workflow("weekly", WEEKLY));
    expect(file.notes?.join(" ")).toContain(runner);
    expect(file.notes?.join(" ")).not.toContain(other);
    expect(read(runner)).toBe("version: 4\nuses: workflows/weekly\n");
  });
});

describe("a writable git bundle with no lock entry", () => {
  test("is a bundle migrate converts in, at the checkout the runtime reads", async () => {
    const url = "https://example.com/akm/team.git";
    const checkout = getCachePaths(parseGitRepoUrl(url).canonicalUrl).repoDir;
    const file = path.join(checkout, "workflows", "weekly.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, WEEKLY);
    writeSandboxConfig({
      bundles: { stash: { path: storage.stashDir }, team: { git: url, writable: true } },
      defaultBundle: "stash",
    });
    resetConfigCache();

    const status = await inspectTaskFilesV5Migration([file]);
    expect(status.files[0]).toMatchObject({
      status: "converted",
      taskFile: path.join(checkout, "tasks", "weekly.yml"),
    });
    expect(collectWorkflowFilesAdvisory()?.evidence).toMatchObject({ files: [file] });
  });
});

describe("frontmatter a task has no key for", () => {
  test("is named in the notes", async () => {
    const { file } = await convert(
      workflow(
        "retired",
        [
          "---",
          "description: Retired.",
          "status: deprecated",
          "updated: 2026-10-31",
          "xrefs:",
          "  - knowledge/x",
          "steps:",
          "  - id: a",
          "---",
          "",
          "## a",
          "",
          "Say it is retired.",
          "",
        ].join("\n"),
      ),
    );
    expect(file.status).toBe("converted");
    expect(file.notes).toContain("Frontmatter not kept (status, updated, xrefs): a task file has no such keys.");
  });
});

describe("a workflow that cannot convert", () => {
  const XDG = "Create the folder `${XDG_CACHE_HOME:-$HOME/.cache}/akm/work` if needed.";

  test("a ${...} that is not an input or an earlier step blocks the file, naming the step and the token, with guidance", async () => {
    const file = workflow("curate", withStep("fetch", [], XDG));
    const { status, file: result } = await convert(file);

    expect(result).toMatchObject({ status: "blocked", reason: "unknown-reference" });
    expect(result.detail).toContain("step fetch");
    expect(result.detail).toContain("${XDG_CACHE_HOME:-$HOME/.cache}");
    expect(result.guidance).toContain("every ${...} in it names an input or an earlier step");
    expect(result.guidance).toContain("write it without braces");
    expect(result.guidance).toContain("needs no new step or script");
    expect(result.guidance).toContain("akm migrate apply workflows/curate.md");
    expect(status.status).toBe("blocked");
    expect(fs.existsSync(taskFile("curate"))).toBe(false);
    expect(read(file)).toContain("XDG_CACHE_HOME");
  });

  test("a ${name} that names a param converts", async () => {
    const file = workflow(
      "ok",
      [
        "---",
        "params:",
        "  x: { type: string }",
        "steps:",
        "  - id: a",
        "---",
        "",
        "## a",
        "",
        "Use ${x} here.",
        "",
      ].join("\n"),
    );
    expect((await convert(file)).file.status).toBe("converted");
  });

  test.each([
    ["fan-out", withStep("each", ["    map: { over: params.items }"], "Do one."), "step each: a fan-out"],
    [
      "child-workflow",
      withStep("sub", ["    unit:", "      workflow: workflows/other"], "Run it."),
      "step sub: a child workflow",
    ],
    ["engine", withStep("old", ["    unit:", "      engine: claude"], "Do it."), "step old: the retired engine: key"],
    [
      "exec-argv",
      withStep("go", ["    unit:", "      exec: { command: [sh, -c, echo hi | wc] }"], "Run it."),
      "step go: argument",
    ],
  ])("a %s blocks the file with guidance", async (reason, text, detail) => {
    const { file } = await convert(workflow("blocked", text));
    expect(file).toMatchObject({ status: "blocked", reason });
    expect(file.detail).toContain(detail);
    expect(file.guidance).toContain("akm migrate apply workflows/blocked.md");
    expect(fs.existsSync(taskFile("blocked"))).toBe(false);
  });

  test("an existing task file is never overwritten", async () => {
    const mine = `version: ${TASK_SOURCE_V5_VERSION}\nexec: echo mine\n`;
    const existing = put("tasks/weekly.yml", mine);
    const { file } = await convert(workflow("weekly", WEEKLY));
    expect(file).toMatchObject({ status: "blocked", reason: "task-file-exists" });
    expect(file.guidance).toContain("tasks/weekly.yml");
    expect(read(existing)).toBe(mine);
  });

  test("a workflow the compiler refuses is reported with its errors", async () => {
    const { file } = await convert(workflow("bad", "---\nsteps: []\n---\n# Empty steps\n"));
    expect(file).toMatchObject({ status: "blocked", reason: "invalid-workflow" });
    expect(file.detail).toBeTruthy();
  });

  test("a task the check refuses is blocked with the check's own message and guidance", async () => {
    const { file } = await convert(
      workflow(
        "bad-input",
        ["---", "params:", "  env: { type: string }", "steps:", "  - id: a", "---", "", "## a", "", "Go.", ""].join(
          "\n",
        ),
      ),
    );
    expect(file).toMatchObject({ status: "blocked", reason: "version-5-check-failed" });
    expect(file.detail).toContain("--env");
    expect(file.detail).not.toContain("akm-migrate-v5-");
    expect(file.detail).toContain(taskFile("bad-input"));
    expect(file.guidance).toContain("akm doctor explain tasks/bad-input");
    expect(fs.existsSync(taskFile("bad-input"))).toBe(false);
  });
});

describe("a prose playbook in workflows", () => {
  const body = "\r\n# Release playbook\r\n\r\n## Before publishing\r\n\r\nReview the release notes.  ";
  const playbook =
    "---\r\ntype: workflow\r\n# Keep the author’s notes\r\ndescription: 'Release checklist'\r\nupdated: 2026-12-10\r\n---\r\n" +
    body;

  test("status previews the move and apply preserves the nested path, prose, metadata, and original backup", async () => {
    const source = fs.realpathSync(workflow("team/release", playbook));
    const target = path.join(fs.realpathSync(storage.stashDir), "commands", "team", "release.md");
    const unnamed = workflow("untouched", "# Another unnamed playbook\n\nReview the backlog.\n");
    const backupRoot = path.join(getDataDir(), "backups", "tasks");
    const preview = await inspectTaskFilesV5Migration([source]);
    expect(preview.status).toBe("ready");
    expect(preview.files).toEqual([
      expect.objectContaining({ filePath: source, status: "converted", commandFile: target }),
    ]);
    expect(read(source)).toBe(playbook);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.existsSync(backupRoot)).toBe(false);

    const applied = await applyTaskFilesV5Migration([source]);
    expect(applied.files).toEqual(preview.files);
    expect(applied.applied).toBe(1);
    expect(applied.backupPath).toBeDefined();
    expect(read(taskFileBackupPath(applied.backupPath!, source))).toBe(playbook);
    expect(read(target)).toBe(playbook.replace("type: workflow", "type: command"));
    expect(fs.statSync(target).mode & 0o777).toBe(0o640);
    expect(fs.existsSync(source)).toBe(false);
    expect(collectWorkflowFilesAdvisory()?.evidence).toMatchObject({ files: [unnamed] });
  });

  test("an unnamed playbook stays in place and a named playbook without frontmatter gets command metadata", async () => {
    const source = workflow("release", "# Release\n\nReview the release notes.");
    const target = path.join(storage.stashDir, "commands", "release.md");
    expect((await applyTaskFilesV5Migration([])).status).toBe("current");
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.existsSync(source)).toBe(true);
    await convert(source);
    expect(read(target)).toMatch(
      /^---\ntype: command\nupdated: \d{4}-\d{2}-\d{2}\n---\n# Release\n\nReview the release notes\.$/,
    );
  });

  test.each([
    "---\nsteps: [\n---\n# Broken\n",
    "---\nparams: {week: {type: string}}\n---\n## Step without a declaration\n",
    "---\nsteps:\n  - id: gather\n## gather\n",
  ])("malformed workflow source stays blocked without moving to commands", async (text) => {
    const source = workflow("broken", text);
    const { file } = await convert(source);
    expect(file).toMatchObject({ status: "blocked", reason: "invalid-workflow" });
    expect(read(source)).toBe(text);
    expect(fs.existsSync(path.join(storage.stashDir, "commands", "broken.md"))).toBe(false);
  });

  test("a command conflict leaves both files as they are", async () => {
    const source = workflow("release", playbook);
    const existing = put("commands/release.md", "# A different command\n");
    const { file, status } = await convert(source);
    expect(file).toMatchObject({ status: "blocked", reason: "command-file-exists" });
    expect(status.backupPath).toBeUndefined();
    expect(read(source)).toBe(playbook);
    expect(read(existing)).toBe("# A different command\n");
  });

  test("source changes after command creation preserve the edit, the command, and the backup", async () => {
    const source = workflow("release", playbook);
    const target = path.join(fs.realpathSync(storage.stashDir), "commands", "release.md");
    const edited = `${playbook}\r\nA concurrent edit.`;
    const linkSync = fs.linkSync;
    const link = spyOn(fs, "linkSync").mockImplementation((from, to) => {
      linkSync(from, to);
      if (to === target) fs.writeFileSync(source, edited);
    });
    try {
      const { file, status } = await convert(source);
      expect(file).toMatchObject({ status: "blocked", reason: "changed-since-planned", commandFile: target });
      expect(status.applied).toBe(0);
      expect(read(taskFileBackupPath(status.backupPath!, fs.realpathSync(source)))).toBe(playbook);
    } finally {
      link.mockRestore();
    }
    expect(read(source)).toBe(edited);
    expect(read(target)).toBe(playbook.replace("type: workflow", "type: command"));
    expect((await convert(source)).file.reason).toBe("command-file-exists");
  });

  test("a concurrent command replacement leaves the original playbook in place", async () => {
    const source = workflow("release", playbook);
    const target = path.join(fs.realpathSync(storage.stashDir), "commands", "release.md");
    const linkSync = fs.linkSync;
    const link = spyOn(fs, "linkSync").mockImplementation((from, to) => {
      linkSync(from, to);
      if (to === target) {
        fs.unlinkSync(target);
        fs.writeFileSync(target, "# Concurrent command");
      }
    });
    try {
      const { file, status } = await convert(source);
      expect(file).toMatchObject({ status: "blocked", reason: "changed-since-planned", commandFile: target });
      expect(status.applied).toBe(0);
      expect(read(source)).toBe(playbook);
      expect(read(target)).toBe("# Concurrent command");
      expect(read(taskFileBackupPath(status.backupPath!, fs.realpathSync(source)))).toBe(playbook);
    } finally {
      link.mockRestore();
    }
  });

  test("migrate reports the command destination before and after moving it", async () => {
    writeSandboxConfig({ defaultBundle: "stash", bundles: { stash: { path: storage.stashDir, writable: true } } });
    const source = workflow("release", playbook);
    const target = path.join(fs.realpathSync(storage.stashDir), "commands", "release.md");
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await main(["status", source]);
      const preview = JSON.parse(String(log.mock.calls[0]?.[0]));
      expect(preview.taskFilesV5[0]).toMatchObject({ status: "converted", commandFile: target });
      expect(fs.existsSync(target)).toBe(false);
      log.mockClear();

      await main(["apply", source]);
      const applied = JSON.parse(String(log.mock.calls[0]?.[0]));
      expect(applied.taskFilesV5).toEqual(preview.taskFilesV5);
      expect(applied.workflowFiles).toBeUndefined();
      expect(applied.taskFilesV5BackupPath).toBeDefined();
      expect(read(target)).toBe(playbook.replace("type: workflow", "type: command"));
    } finally {
      log.mockRestore();
    }
  });

  test("a symlinked command directory cannot redirect the move outside the bundle", async () => {
    const source = workflow("release", playbook);
    const outside = path.join(storage.root, "unrelated");
    fs.mkdirSync(outside);
    fs.rmdirSync(path.join(storage.stashDir, "commands"));
    fs.symlinkSync(outside, path.join(storage.stashDir, "commands"), "dir");
    const { file } = await convert(source);
    expect(file).toMatchObject({ status: "blocked", reason: "unsafe-command-path" });
    expect(read(source)).toBe(playbook);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

describe("akm doctor", () => {
  test("counts the workflow files left by bundle, says they are removed in 0.11 and what to do with each", () => {
    const file = workflow("weekly", WEEKLY);
    const advisory = collectWorkflowFilesAdvisory();
    expect(advisory).toMatchObject({ name: "workflow-files", status: "warn" });
    expect(advisory?.message).toContain(`1 workflow file(s) remain, in ${storage.stashDir} (1)`);
    expect(advisory?.message).toContain("removed in 0.11");
    expect(advisory?.message).toContain("akm migrate apply <path>");
    expect(advisory?.message).toContain("delete it once the task works");
    expect(advisory?.evidence).toEqual({
      bundles: [{ bundle: storage.stashDir, files: [file] }],
      files: [file],
      blockedRuns: [],
    });
  });

  test("`akm-migrate status` reports the same files and stays current, since apply converts only a named file", async () => {
    const file = workflow("weekly", WEEKLY);
    // The sandbox's AKM_BUNDLE_DIR as the default bundle, so the config step has nothing to carry and only the workflow is left.
    writeSandboxConfig({ defaultBundle: "stash", bundles: { stash: { path: storage.stashDir, writable: true } } });
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await main(["status"]);
      const plan = JSON.parse(String(log.mock.calls[0]?.[0]));
      expect(plan.status).toBe("current");
      expect(plan.workflowFiles.bundles).toEqual([{ bundle: storage.stashDir, files: [file] }]);
      expect(plan.workflowFiles.message).toBe(collectWorkflowFilesAdvisory()?.message);
    } finally {
      log.mockRestore();
    }
  });

  test("a workflow whose file is deleted after its task is made is no longer counted", async () => {
    const file = workflow("weekly", WEEKLY);
    await convert(file);
    expect(collectWorkflowFilesAdvisory()?.evidence).toMatchObject({ files: [file] });
    fs.rmSync(file);
    expect(collectWorkflowFilesAdvisory()).toBeUndefined();
  });

  test("says nothing when no workflow file is left", () => {
    put("workflows/README.md", "About workflows.\n");
    expect(collectWorkflowFilesAdvisory()).toBeUndefined();
  });

  async function run(id: string, status: "active" | "blocked"): Promise<void> {
    await withWorkflowRunsRepo((repo) => {
      const at = "2026-11-25T00:00:00.000Z";
      repo.insertRun({
        id,
        workflowRef: `workflows/${id}`,
        workflowTitle: id,
        paramsJson: "{}",
        currentStepId: "collect",
        createdAt: at,
        updatedAt: at,
        agentHarness: null,
        agentSessionId: null,
      });
      repo.updateRunState({ status, currentStepId: "collect", updatedAt: at, completedAt: null, runId: id });
    });
  }

  function withStateDb<T>(fn: (db: Database) => T): T {
    const db = openStateDatabase();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  test("a blocked workflow run warns, names the run and says how to finish or abandon it before 0.11", async () => {
    await run("run-stuck", "blocked");
    const advisory = withStateDb((db) => collectWorkflowFilesAdvisory(db));
    expect(advisory).toMatchObject({ name: "workflow-files", status: "warn" });
    expect(advisory?.message).toContain("run-stuck (workflows/run-stuck)");
    expect(advisory?.message).toContain("akm workflow resume <id>");
    expect(advisory?.message).toContain("akm workflow abandon <id>");
    expect(advisory?.evidence).toMatchObject({
      blockedRuns: [{ id: "run-stuck", workflowRef: "workflows/run-stuck" }],
    });
  });

  test("an active workflow run is not a warning", async () => {
    await run("run-going", "active");
    expect(withStateDb((db) => collectWorkflowFilesAdvisory(db))).toBeUndefined();
  });

  test("a bundle that cannot be read is unknown, not empty", () => {
    fs.writeFileSync(path.join(storage.configDir, "akm", "config.json"), "{ not json");
    resetConfigCache();
    expect(collectWorkflowFilesAdvisory()).toMatchObject({ status: "unknown", reason: "blocked" });
  });
});
