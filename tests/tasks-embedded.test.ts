// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Embedded task registry — asserts the 5 bundled `core/` templates and the 1
 * bundled `improve/` template are present with the exact ids and default
 * schedules, and that they are read from the bundled assets dir (not any
 * user stash).
 *
 * `update-stashes` (nightly `akm update --all`) was retired in meta-review
 * 06-M2 — third-party stash pulls are on-demand only now. `backup` (which
 * only ever invoked the nonexistent `akm db backups`) was dropped in 0.9.0.
 *
 * The `improve/` set was folded in from the retired
 * `DEFAULT_IMPROVE_TASKS`/`registerDefaultTasks`/`akm tasks init` path in 0.9
 * (S6): `akm setup`'s task-review step is now the single seeding mechanism
 * for both sets (src/setup/steps/tasks.ts).
 */
import { describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { ArgsDef } from "citty";
import { main } from "../src/cli";
import { loadSubCommands } from "../src/cli/command-traits";
import { findCittyTopLevelCommand } from "../src/cli/parse-args";
import { _setWarnSinkForTests } from "../src/core/warn";
import { listEmbeddedTasks } from "../src/tasks/embedded";
import { parseTaskSourceV4 } from "../src/tasks/source/task-source-v4";

// These tests read the whole command tree, whose commands are imported on demand.
await loadSubCommands(main);

const EXPECTED = [
  { id: "improve", category: "core", schedule: "0 2 * * *", enabled: true },
  { id: "version-check", category: "core", schedule: "0 9 * * 1", enabled: true },
  { id: "index-refresh", category: "core", schedule: "0 4 * * *", enabled: true },
  { id: "extract", category: "core", schedule: "*/30 * * * *", enabled: true },
  { id: "sync", category: "core", schedule: "*/15 * * * *", enabled: true },
  { id: "akm-improve-consolidate", category: "improve", schedule: "20 */4 * * *", enabled: true },
] as const;

describe("embedded task registry", () => {
  test("enumerates all 6 templates", () => {
    const tasks = listEmbeddedTasks();
    expect(tasks.length).toBe(6);
  });

  test("reports unreadable and invalid templates while keeping healthy templates", () => {
    const readFile = fs.readFileSync;
    const read = spyOn(fs, "readFileSync").mockImplementation(((file, options) => {
      if (String(file).endsWith(path.join("assets", "tasks", "core", "extract.yml"))) throw new Error("read failed");
      if (String(file).endsWith(path.join("assets", "tasks", "core", "improve.yml")))
        return "version: 5-beta.1\nsteps: [";
      return readFile(file, options);
    }) as typeof readFile);
    const warnings: string[] = [];
    _setWarnSinkForTests((level, args) => {
      if (level === "warn") warnings.push(String(args[0]));
    });
    try {
      expect(listEmbeddedTasks().map(({ id }) => id)).toEqual([
        "index-refresh",
        "sync",
        "version-check",
        "akm-improve-consolidate",
      ]);
      expect(warnings).toEqual([
        expect.stringMatching(/extract\.yml.*read failed/s),
        expect.stringMatching(/improve\.yml.*task source/is),
      ]);
    } finally {
      read.mockRestore();
      _setWarnSinkForTests();
    }
  });

  test("each template has the exact id, default schedule, and enablement", () => {
    const tasks = listEmbeddedTasks();
    const byId = new Map(tasks.map((t) => [t.id, t]));
    for (const exp of EXPECTED) {
      const got = byId.get(exp.id);
      expect(got, `missing embedded task ${exp.id}`).toBeDefined();
      expect(got?.schedule).toBe(exp.schedule);
      expect(got?.enabled).toBe(exp.enabled);
      expect(got?.description.length).toBeGreaterThan(0);
      expect(got?.label).toBe(`${exp.category}/${exp.id}`);
    }
  });

  test("every improve/ template guards against overlapping runs", () => {
    const improveTasks = listEmbeddedTasks().filter((t) => t.label.startsWith("improve/"));
    expect(improveTasks.length).toBe(1);
    for (const task of improveTasks) expect(task.command).toContain("--skip-if-locked");
  });

  // The nightly (02:00, no --skip-if-locked, must not be skipped) shares improve.lock with the
  // consolidate task. Every consolidate run must end before the nightly starts, or the
  // nightly throws IMPROVE_LOCK_HELD and the whole night is lost.
  test("the consolidate improve task always finishes before the 02:00 nightly starts", () => {
    const nightlyMinute = 2 * 60;
    const consolidate = listEmbeddedTasks().find((t) => t.id === "akm-improve-consolidate");
    expect(consolidate?.schedule).toBe("20 */4 * * *");
    const timeoutMs = Number(/--timeout[ =](\d+)/.exec(consolidate?.command ?? "")?.[1] ?? 2 * 60 * 60 * 1000);
    for (let hour = 0; hour < 24; hour += 4) {
      const start = hour * 60 + 20;
      const end = start + timeoutMs / 60_000;
      const overlaps = start < nightlyMinute && end > nightlyMinute;
      expect(overlaps, `consolidate run at ${hour}:20 ends ${end} min, past the nightly at ${nightlyMinute}`).toBe(
        false,
      );
    }
  });

  // A scheduled improve run stops at planning (exit 78) when nothing it needs is configured, with no flag
  // asking for it (tests/integration/commands/improve/improve-planning-stops.test.ts), so the templates carry none.
  test("no scheduled improve template carries the retired preflight flags", () => {
    const scheduledImproveTasks = listEmbeddedTasks().filter(
      (t) => t.label === "core/improve" || t.label.startsWith("improve/"),
    );
    expect(scheduledImproveTasks.length).toBe(2);
    for (const task of scheduledImproveTasks)
      expect(task.command).not.toMatch(/--require-(targets|engines)|--preflight/);
  });

  test("every enabled embedded command resolves to a real top-level CLI command", () => {
    const topLevelArgs = main.args as ArgsDef;
    const topLevelCommands = main.subCommands ?? {};

    for (const embedded of listEmbeddedTasks()) {
      const task = parseTaskSourceV4({
        filePath: `embedded:${embedded.id}`,
        yaml: embedded.yaml,
      });
      if (!embedded.enabled || task.target.kind !== "run") continue;

      const [executable, ...args] = task.target.run.split(" ");
      expect(executable, `${embedded.id} must invoke akm`).toBe("akm");
      const command = findCittyTopLevelCommand(args, topLevelArgs);
      expect(command, `${embedded.id} must name a top-level command`).toBeDefined();
      expect(topLevelCommands, `${embedded.id} invokes unknown command: ${command}`).toHaveProperty(command as string);
    }
  });

  test("version-check uses the non-mutating upgrade check", () => {
    expect(listEmbeddedTasks().find((task) => task.id === "version-check")?.command).toBe("akm upgrade --check");
    const commands = main.subCommands as unknown as Record<string, { args?: ArgsDef }>;
    expect(commands.upgrade?.args).toHaveProperty("check");
  });
});
