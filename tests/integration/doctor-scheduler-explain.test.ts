// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm doctor scheduler sync`, `akm doctor explain` and the scheduler checks of
 * bare `akm doctor` give the same result as the commands they replace
 * (`task sync`/`task prune`, `task explain`/`workflow plan`, `task doctor`), and
 * the old commands keep their output and print one deprecation notice.
 *
 * The CLI runs as a subprocess with a fake `crontab` first on PATH, so no real
 * scheduler is read or written.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withoutBundleDirNotice } from "../_helpers/bundle-dir-notice";
import {
  type IsolatedAkmStorage,
  withIsolatedAkmStorage,
  writeSandboxConfig,
  writeWorkflowTestConfig,
} from "../_helpers/sandbox";

const CLI = path.resolve(import.meta.dir, "../../src/cli.ts");
let storage: IsolatedAkmStorage;
let fakeBin = "";

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  writeWorkflowTestConfig();
  fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "akm-fake-crontab-"));
  const store = path.join(fakeBin, "crontab.store");
  fs.writeFileSync(
    path.join(fakeBin, "crontab"),
    `#!/bin/sh\nif [ "$1" = "-l" ]; then [ -f "${store}" ] && cat "${store}" && exit 0; echo "no crontab" >&2; exit 1; fi\ncat > "${store}"\n`,
    { mode: 0o755 },
  );
});

afterEach(() => {
  storage.cleanup();
  fs.rmSync(fakeBin, { recursive: true, force: true });
});

function run(args: string[]) {
  const result = spawnSync("bun", [CLI, ...args, "--format", "json"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
      NO_COLOR: "1",
      FORCE_COLOR: undefined,
      BUN_TEST: undefined,
      AKM_EVENT_SOURCE: undefined,
    },
    timeout: 60000,
  });
  return { ...result, stderr: withoutBundleDirNotice(result.stderr) };
}
const notices = (stderr: string) => stderr.split("\n").filter((line) => line.includes("[deprecated]"));

function write(relative: string, content: string): void {
  const file = path.join(storage.stashDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

describe.skipIf(process.platform !== "linux")("doctor scheduler and explain", () => {
  test("doctor scheduler sync is task sync; task sync prints the notice", () => {
    for (const flags of [["--dry-run"], []]) {
      const old = run(["task", "sync", ...flags]);
      const replacement = run(["doctor", "scheduler", "sync", ...flags]);
      expect(replacement.stdout).toBe(old.stdout);
      expect(replacement.status).toBe(old.status);
      expect(notices(replacement.stderr)).toHaveLength(0);
      const lines = notices(old.stderr);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("akm doctor scheduler sync");
    }
    // --rebind is the same handler too.
    expect(run(["doctor", "scheduler", "sync", "--rebind", "--dry-run"]).stdout).toBe(
      run(["task", "sync", "--rebind", "--dry-run"]).stdout,
    );
  });

  test("doctor scheduler sync --prune is task prune; task prune prints the notice", () => {
    const old = run(["task", "prune"]);
    const replacement = run(["doctor", "scheduler", "sync", "--prune"]);
    expect(replacement.stdout).toBe(old.stdout);
    expect(replacement.status).toBe(old.status);
    expect(notices(replacement.stderr)).toHaveLength(0);
    expect(notices(old.stderr)).toHaveLength(1);
    expect(notices(old.stderr)[0]).toContain("akm doctor scheduler sync --prune");
  });

  test("bare doctor carries the task doctor report; task doctor prints the notice", () => {
    const old = run(["task", "doctor"]);
    const replacement = run(["doctor", "--read-only", "--no-probe"]);
    expect(old.status).toBe(0);
    expect(notices(replacement.stderr)).toHaveLength(0);
    expect(notices(old.stderr)).toHaveLength(1);
    expect(notices(old.stderr)[0]).toContain("`akm doctor`");
    const { scheduler } = JSON.parse(replacement.stdout);
    expect(scheduler).toBeDefined();
    const doctor = JSON.parse(old.stdout);
    for (const key of ["backend", "akm", "caller", "bindings", "logDir", "scheduleSubset"]) {
      expect(scheduler[key]).toEqual(doctor[key]);
    }
    // `akm health` keeps its output: no scheduler field.
    expect(JSON.parse(run(["health", "--read-only", "--no-probe"]).stdout).scheduler).toBeUndefined();
  });

  test("doctor explain <task> is task explain, with input flags", () => {
    write(
      "tasks/demo.yml",
      [
        "version: 4",
        "name: Demo",
        "inputs:",
        "  scope:",
        "    type: string",
        "    default: a",
        "uses: commands/note",
        "",
      ].join("\n"),
    );
    write("commands/note.md", "Say hi.\n");
    const old = run(["task", "explain", "demo", "--scope", "b"]);
    const replacement = run(["doctor", "explain", "demo", "--scope", "b"]);
    expect(old.status).toBe(0);
    expect(replacement.stdout).toBe(old.stdout);
    expect(notices(replacement.stderr)).toHaveLength(0);
    expect(notices(old.stderr)).toHaveLength(1);
    expect(notices(old.stderr)[0]).toContain("akm doctor explain");
    const inline = run(["doctor", "explain", "demo", "--scope=--scheduled"]);
    expect(inline.status).toBe(0);
    expect(inline.stdout).toContain("--scheduled");
    for (const command of ["doctor", "task"]) {
      const separate = run([command, "explain", "demo", "--scope", "--scheduled"]);
      expect(separate.status).toBe(0);
      expect(separate.stdout).toBe(inline.stdout);
      const reserved = run([command, "explain", "demo", "--scheduled"]);
      expect(reserved.status).toBe(2);
      expect(reserved.stderr).toContain("UNKNOWN_FLAG");
    }
    // A ref nothing owns fails the same way.
    expect(run(["doctor", "explain", "missing"]).status).toBe(run(["task", "explain", "missing"]).status);
  });

  test("doctor explain <task> passes --config to a task input named config, as task explain does", () => {
    write(
      "tasks/demo.yml",
      [
        "version: 4",
        "name: Demo",
        "inputs:",
        "  config:",
        "    type: string",
        "    default: a",
        "uses: commands/note",
        "",
      ].join("\n"),
    );
    write("commands/note.md", "Say hi.\n");
    const old = run(["task", "explain", "demo", "--config", "x"]);
    const replacement = run(["doctor", "explain", "demo", "--config", "x"]);
    expect(old.status).toBe(0);
    expect(replacement.status).toBe(0);
    expect(replacement.stdout).toBe(old.stdout);
  });

  test("doctor explain <version 5 task> runs the check a start makes with the flags given, and lists the steps", () => {
    write("env/lab.env", "REGION=eu\n");
    write("scripts/look.sh", "#!/bin/sh\necho hi\n");
    write(
      "tasks/demo.yml",
      [
        "version: 5-beta.1",
        "inputs:",
        "  scope: { type: string, default: a }",
        "steps:",
        "  - name: look",
        "    run: scripts/look.sh",
        "",
      ].join("\n"),
    );
    const ok = run(["doctor", "explain", "demo", "--scope", "b", "--env", "env/lab"]);
    expect(ok.status).toBe(0);
    const explained = JSON.parse(ok.stdout);
    expect(explained.sourceVersion).toBe("5-beta.1");
    expect(explained.steps).toEqual([{ name: "look", kind: "run", ref: "scripts/look.sh" }]);
    expect(Object.keys(explained.inputDeclarations)).toEqual(["scope"]);
    const taskExplain = run(["task", "explain", "demo", "--scope", "b", "--env", "env/lab"]);
    expect(taskExplain.stdout).toBe(ok.stdout);
    // The flag a start would be refused for is refused here.
    const bad = run(["doctor", "explain", "demo", "--env", "env/missing"]);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr + bad.stdout).toContain("env/missing");
    const unknown = run(["doctor", "explain", "demo", "--nope", "1"]);
    expect(unknown.status).not.toBe(0);
  });

  test("standalone workflow refs round-trip from search through show and doctor explain", () => {
    const dir = path.join(fakeBin, "workflows");
    fs.mkdirSync(dir);
    fs.copyFileSync(
      path.join(import.meta.dir, "../fixtures/bundles/akm-workflow/release.md"),
      path.join(dir, "release.md"),
    );
    writeSandboxConfig({
      semanticSearchMode: "off",
      defaultBundle: "local",
      bundles: {
        local: { path: storage.stashDir, adapter: "akm", writable: true },
        standalone: { path: dir, adapter: "akm-workflow", writable: true },
      },
    });

    write("tasks/release.yml", "version: 4\nuses: commands/note\n");
    write("commands/note.md", "Say hi.\n");

    const indexed = run(["index", "--full"]);
    expect(indexed.status, indexed.stderr).toBe(0);
    const search = run(["search", "minimal linear release workflow", "--type", "workflow", "--from", "standalone"]);
    expect(search.status, search.stderr).toBe(0);
    const [{ ref }] = JSON.parse(search.stdout).hits;
    expect(ref).toBe("standalone//release");
    const shown = run(["show", ref]);
    expect(shown.status, shown.stderr).toBe(0);
    const shownRef = JSON.parse(shown.stdout).ref;
    expect(shownRef).toBe(ref);
    const old = run(["workflow", "plan", shownRef]);
    expect(old.status, old.stderr).toBe(0);
    const replacement = run(["doctor", "explain", shownRef]);
    expect(replacement.status, replacement.stderr).toBe(0);
    expect(replacement.stdout).toBe(old.stdout);
    const bare = run(["doctor", "explain", "release"]);
    expect(bare.status, bare.stderr).toBe(0);
    expect(JSON.parse(bare.stdout).taskId).toBe("release");
  });

  test("doctor explain <workflow> is workflow plan, and writes nothing", () => {
    write(
      "workflows/flow.md",
      [
        "---",
        "type: workflow",
        "description: Flow",
        "steps:",
        "  - id: only",
        "---",
        "",
        "## only",
        "",
        "Do it.",
        "",
      ].join("\n"),
    );
    const old = run(["workflow", "plan", "workflows/flow"]);
    const replacement = run(["doctor", "explain", "workflows/flow"]);
    expect(old.status).toBe(0);
    expect(JSON.parse(replacement.stdout).published).toBe(false);
    expect(replacement.stdout).toBe(old.stdout);
    expect(notices(replacement.stderr)).toHaveLength(0);
    expect(notices(old.stderr)).toHaveLength(1);
    expect(notices(old.stderr)[0]).toContain("workflows go in 0.11");

    for (const flags of [["--scope", "ignored"], ["--bundle", "missing"], ["extra"]]) {
      expect(run(["doctor", "explain", "workflows/flow", ...flags]).status, flags.join(" ")).toBe(2);
    }
    for (const args of [
      ["--quiet", "doctor", "explain", "workflows/flow"],
      ["doctor", "--quiet", "explain", "workflows/flow"],
      ["doctor", "explain", "--quiet", "workflows/flow"],
      ["doctor", "explain", "workflows/flow", "--quiet"],
    ]) {
      const result = run(args);
      expect(result.status, args.join(" ")).toBe(0);
      expect(result.stdout).toBe(replacement.stdout);
    }
  });
});
