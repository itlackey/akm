// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A command that fails by reporting a failed result (exit 1) rather than throwing names why in its usage record, with
 * one of akm's own error codes: the code the daily usage report counts as `err_<code>`. Each command runs as a
 * subprocess with a fake `crontab` first on PATH, so no real scheduler is read or written.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { takeUsageOutcome } from "../../src/cli/usage-kinds";
import * as pluginUpgrade from "../../src/commands/sources/plugin-upgrade";
import { getDataDir } from "../../src/core/paths";
import { readUsage } from "../../src/storage/repositories/cli-usage-repository";
import { runCliStatus } from "../_helpers/cli";
import {
  type IsolatedAkmStorage,
  makeSandboxDir,
  withIsolatedAkmStorage,
  writeSandboxConfig,
} from "../_helpers/sandbox";

const CLI = path.resolve(import.meta.dir, "../../src/cli.ts");
let storage: IsolatedAkmStorage;
let fakeBin = "";

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  writeSandboxConfig({
    semanticSearchMode: "off",
    experimental: { exec: true },
    connections: { lab: { endpoint: "http://127.0.0.1:1/v1", models: { fast: "fixture" } } },
    // An agent CLI that always exits 1: every agent run fails, as a non-zero exit.
    harnesses: { broken: { platform: "claude", bin: "/bin/false", args: [] } },
  });
  const bin = makeSandboxDir("akm-fake-crontab-");
  fakeBin = bin.dir;
  const store = path.join(fakeBin, "crontab.store");
  fs.writeFileSync(
    path.join(fakeBin, "crontab"),
    `#!/bin/sh\nif [ "$1" = "-l" ]; then [ -f "${store}" ] && cat "${store}" && exit 0; echo "no crontab" >&2; exit 1; fi\ncat > "${store}"\n`,
    { mode: 0o755 },
  );
});

afterEach(() => storage.cleanup());

function write(relative: string, content: string, root = storage.stashDir): void {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

/** Run `args`, expect exit 1, and return the error code its usage record (the newest) kept. */
function failedCode(args: string[], input?: string): unknown {
  const before = readUsage().details.length;
  const result = spawnSync("bun", [CLI, ...args, "--format", "json"], {
    encoding: "utf8",
    input,
    env: { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` },
    timeout: 60000,
  });
  expect(result.status, result.stderr).toBe(1);
  const details = readUsage().details;
  expect(details).toHaveLength(before + 1);
  return details.at(-1)?.errorCode;
}

test("agent, proposal new, exec and command run name the agent's failure reason", () => {
  write("commands/review.md", "---\nname: review\ntype: command\n---\nReview: [$ARGUMENTS]\n");
  expect(spawnSync("bun", [CLI, "index"], { env: process.env }).status).toBe(0);
  expect(failedCode(["agent", "--harness", "broken", "--prompt", "hi"])).toBe("AGENT_NON_ZERO_EXIT");
  expect(failedCode(["proposal", "new", "skill", "demo", "--task", "do it", "--harness", "broken"])).toBe(
    "AGENT_NON_ZERO_EXIT",
  );
  expect(failedCode(["exec", "--harness", "broken", "--prompt", "hi"])).toBe("AGENT_NON_ZERO_EXIT");
  expect(failedCode(["command", "run", "commands/review", "--harness", "broken"])).toBe("AGENT_NON_ZERO_EXIT");
});

test("lint --fail-on-flagged that flags something is LINT_FLAGGED", () => {
  write("knowledge/guide.md", "---\ndescription: a: b\n---\n# Guide\n");
  expect(failedCode(["lint", "--fail-on-flagged"])).toBe("LINT_FLAGGED");
});

test("proposal accept of several ids keeps the code of the first that failed", () => {
  expect(failedCode(["proposal", "accept", "missing-one", "missing-two"])).toBe("PROPOSAL_NOT_FOUND");
});

test("judge names an outcome that is not a verdict", () => {
  expect(failedCode(["judge", "memory.tags"], JSON.stringify({ memory: "m", tags: ["a"] }))).toBe("JUDGE_FAILED");
});

test("proposal extract from a harness with no sessions is HARNESS_SESSIONS_UNAVAILABLE", () => {
  expect(failedCode(["proposal", "extract", "--sessions", "codex"])).toBe("HARNESS_SESSIONS_UNAVAILABLE");
});

test("proposal extract --auto with no available harnesses is HARNESS_SESSIONS_UNAVAILABLE", () => {
  fs.rmdirSync(storage.sessionLogsDir);
  expect(failedCode(["proposal", "extract", "--auto"])).toBe("HARNESS_SESSIONS_UNAVAILABLE");
});

test("proposal extract --auto with extraction disabled succeeds even without available harnesses", async () => {
  fs.rmdirSync(storage.sessionLogsDir);
  writeSandboxConfig({ improve: { enabled: false } });
  const result = await runCliStatus(["proposal", "extract", "--auto", "--format", "json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: true,
    harnessesProcessed: 0,
    totalProposals: 0,
    results: [],
    warnings: ["extract is disabled in your config"],
  });
});

test("doctor with a failing hard check is HEALTH_CHECK_FAILED", () => {
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.writeFileSync(path.join(getDataDir(), "state.db"), "not a database, only text that is long enough to read");
  expect(failedCode(["doctor"])).toBe("HEALTH_CHECK_FAILED");
});

test("workflow run whose step fails is WORKFLOW_RUN_FAILED", () => {
  write(
    "workflows/boom.md",
    [
      "---",
      "type: workflow",
      "description: One failing step",
      "steps:",
      "  - id: fail",
      "    unit:",
      "      exec:",
      '        command: ["sh", "-c", "exit 3"]',
      "---",
      "",
      "# Boom",
      "",
      "## fail",
      "",
      "Fail.",
      "",
    ].join("\n"),
  );
  expect(failedCode(["workflow", "run", "workflows/boom"])).toBe("WORKFLOW_RUN_FAILED");
});

test("upgrade that installed but is not done is UPGRADE_INCOMPLETE", async () => {
  takeUsageOutcome();
  spyOn(pluginUpgrade, "runUpgrade").mockResolvedValue({
    mode: "upgrade",
    result: {
      currentVersion: "1.0.0",
      newVersion: "1.0.1",
      upgraded: true,
      installMethod: "bun",
      migration: { status: "blocked" },
      plugins: [],
    },
    failed: true,
  } as never);
  expect((await runCliStatus(["upgrade", "--format", "json"])).status).toBe(1);
  expect(takeUsageOutcome(1)).toEqual({
    category: "general",
    code: "UPGRADE_INCOMPLETE",
    notes: ["install_bun", "migration_blocked", "upgraded"],
  });
});

describe.skipIf(process.platform !== "linux")("scheduler commands", () => {
  test("sync and its preview name a source that could not be reconciled; dispatch one that could not start", () => {
    write("tasks/bad.yml", 'version: 4\nrun: echo hi\nschedule:\n  - cron: "not a cron"\n');
    expect(spawnSync("bun", [CLI, "task", "enable", "bad"], { env: process.env }).status).toBe(0);
    expect(failedCode(["doctor", "scheduler", "sync"])).toBe("SCHEDULER_SYNC_FAILED");
    expect(failedCode(["doctor", "scheduler", "sync", "--dry-run"])).toBe("SCHEDULER_SYNC_FAILED");
    expect(failedCode(["task", "dispatch"])).toBe("TASK_DISPATCH_FAILED");
  });

  test("a prune preview that lists removals is SCHEDULER_REMOVALS_PENDING", () => {
    // A row installed from a bundle whose directory is then removed: only prune can reclaim it.
    const gone = makeSandboxDir("akm-gone-bundle-");
    write("tasks/ok.yml", 'version: 4\nrun: echo hi\nschedule:\n  - cron: "0 3 * * *"\n', gone.dir);
    const env = { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, AKM_BUNDLE_DIR: gone.dir };
    expect(spawnSync("bun", [CLI, "task", "enable", "ok"], { env }).status).toBe(0);
    expect(spawnSync("bun", [CLI, "doctor", "scheduler", "sync"], { env }).status).toBe(0);
    fs.rmSync(gone.dir, { recursive: true, force: true });
    expect(failedCode(["doctor", "scheduler", "sync", "--prune"])).toBe("SCHEDULER_REMOVALS_PENDING");
  });

  test("explain of a task whose schedule entry the start check refuses is TASK_SCHEDULE_REFUSED", () => {
    write("scripts/look.sh", "#!/bin/sh\necho hi\n");
    write(
      "tasks/demo.yml",
      [
        "version: 5-beta.1",
        "steps:",
        "  - name: look",
        "    run: scripts/look.sh",
        "schedule:",
        '  - cron: "0 3 * * *"',
        "    env: [env/missing]",
        "",
      ].join("\n"),
    );
    expect(failedCode(["doctor", "explain", "demo"])).toBe("TASK_SCHEDULE_REFUSED");
  });
});
