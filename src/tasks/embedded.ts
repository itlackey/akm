// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Embedded task templates.
 *
 * Curated sets of read-only YAML task templates ship inside the akm binary
 * under `src/assets/tasks/<category>/` — `core/` (general-purpose maintenance)
 * and `improve/` (the maintainer-oriented multi-cadence improve schedule,
 * folded in from the retired `registerDefaultTasks`/`akm tasks init` path in
 * 0.9, S6). Every category subdirectory is enumerated the same way; adding a
 * new one needs no code change here. Templates are resolved at runtime via
 * `import.meta.dir` (mirroring `SKELETON_DIR` in
 * src/commands/stash-skeleton.ts) and are NOT written to any stash at
 * install time — the `akm setup` wizard copies a template into the primary
 * stash only when the user opts in (copy-on-enable).
 *
 * Each entry exposes the first `schedule` and the task's `description`
 * alongside the raw `yaml`, so the wizard can both render a choice and write
 * the file verbatim (with an optional schedule edit applied).
 */

import fs from "node:fs";
import path from "node:path";
import { warn } from "../core/warn";
import { getDirname } from "../runtime";
import { parseTaskSource } from "./source/parse-task-source";

/** Directory holding the bundled task template categories. */
const TASKS_ASSETS_DIR = path.join(getDirname(import.meta.url), "../assets/tasks");
/** Templates setup offers but ships disabled (`category/id`). None ship disabled. */
const DEFAULT_DISABLED_TASKS = new Set<string>();

export interface EmbeddedTask {
  /**
   * Task id as written to disk and registered with the scheduler — the
   * template filename without its `.yml` suffix (e.g. `improve`). This is the
   * id matched against `akm search --type task` output.
   */
  id: string;
  /** Conceptual namespaced label shown in the wizard (e.g. `core/improve`). */
  label: string;
  /** Shell command, when the template is a single shell command. */
  command?: string;
  /** Default cron-style schedule shipped with the template. */
  schedule: string;
  /** Human-readable description shown in the wizard. */
  description: string;
  /** Whether setup may offer this template for installation. */
  enabled: boolean;
  /** Source file used to import the complete task. */
  filePath: string;
  /** Raw template YAML, written verbatim (with schedule edits) on enable. */
  yaml: string;
}

/**
 * Enumerate the embedded task templates from every category subdirectory of
 * the bundled assets directory. Sorted by category then id for deterministic
 * ordering. Report broken assets while continuing to offer the rest.
 */
export function listEmbeddedTasks(): EmbeddedTask[] {
  let categories: string[];
  try {
    categories = fs
      .readdirSync(TASKS_ASSETS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    warn(`Cannot list embedded tasks at ${TASKS_ASSETS_DIR}: ${error}`);
    return [];
  }

  const tasks: EmbeddedTask[] = [];
  for (const category of categories) {
    const categoryDir = path.join(TASKS_ASSETS_DIR, category);
    let entries: string[];
    try {
      entries = fs.readdirSync(categoryDir);
    } catch (error) {
      warn(`Cannot list embedded tasks at ${categoryDir}: ${error}`);
      continue;
    }
    for (const entry of entries.sort()) {
      if (!entry.endsWith(".yml")) continue;
      const id = entry.slice(0, -4);
      const filePath = path.join(categoryDir, entry);
      try {
        const yaml = fs.readFileSync(filePath, "utf8");
        const parsed = parseTaskSource({ yaml, filePath });
        const [firstSchedule] = parsed.schedule;
        if (!firstSchedule) throw new Error("Expected a scheduled task template.");
        const command =
          parsed.version === 4
            ? parsed.v4.target.kind === "run"
              ? parsed.v4.target.run
              : undefined
            : parsed.v5.single
              ? parsed.v5.steps[0]?.exec
              : undefined;
        // The template can describe a schedule but cannot activate it. Setup owns that choice.
        tasks.push({
          id,
          label: `${category}/${id}`,
          command,
          schedule: firstSchedule.cron,
          description: parsed.description ?? "",
          enabled: !DEFAULT_DISABLED_TASKS.has(`${category}/${id}`),
          filePath,
          yaml,
        });
      } catch (error) {
        warn(`Cannot load embedded task ${filePath}: ${error}`);
      }
    }
  }
  return tasks;
}
