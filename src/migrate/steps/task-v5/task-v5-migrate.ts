// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Convert v4 tasks and named executable workflows to task source v5. Move named prose playbooks to commands.
 * A version 4 file that was not named and cannot convert stays at version 4 and is listed as skipped with why.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type WorkflowFilesOfBundle, workflowFilesIn } from "../../../commands/health/workflow-files";
import { detectAdapterId } from "../../../core/adapter/detect-adapter";
import { type AkmConfig, loadConfig, resetConfigCache } from "../../../core/config/config";
import { withConfigLock } from "../../../core/config/config-io";
import { ConfigError } from "../../../core/errors";
import { getDataDir } from "../../../core/paths";
import { parseTaskSourceV4 } from "../../../tasks/source/task-source-v4";
import { type BundleRoot, bundleRoots, commitRewrittenFiles } from "../../bundle-roots";
import { createFiles, migrationError, replaceFilesWithBackups, type TaskFileRoot, walkRootFiles } from "../../files";
// task-v5 depends on engine-keys: a retired `engine:` key is resolved as that step resolves it.
import type { ResolveEngineKey } from "../engine-keys/engine-key-planner";
import { checkConvertedTaskFiles, rootOfTaskFile, taskRefOf } from "./check-converted";
import { planTaskToV5File, type TaskFileInput, type TaskToV5Converted, type TaskToV5Outcome } from "./task-to-v5";
import { applyWorkflowPlaybooks, planWorkflowPlaybook, type WorkflowPlaybookMove } from "./workflow-playbook";
import {
  checkFailureGuidance,
  planWorkflowToV5File,
  type WorkflowToV5Converted,
  type WorkflowToV5Input,
  type WorkflowToV5Outcome,
  workflowBlocked,
} from "./workflow-to-v5";

type NamedWorkflowOutcome = WorkflowToV5Outcome | WorkflowPlaybookMove;
type FileOutcome = TaskToV5Outcome | NamedWorkflowOutcome;

/** One task or workflow file to convert to version 5, and what became of it. */
export interface TaskFileV5Summary {
  filePath: string;
  status: "converted" | "skipped" | "blocked";
  reason: string;
  detail?: string;
  /** What version 4 or the workflow did that version 5 does not, to change by hand. */
  notes?: readonly string[];
  /** The task file a converted workflow was written to. */
  taskFile?: string;
  /** The command file a prose playbook was moved to. */
  commandFile?: string;
  /** What to change, and how, for a workflow that is blocked. */
  guidance?: string;
}

export interface TaskFilesV5MigrationStatus {
  schemaVersion: 1;
  status: "current" | "ready" | "blocked";
  blockers: string[];
  files: TaskFileV5Summary[];
  backupPath?: string;
  applied?: number;
  /** Files that changed after they were planned and were left as they are. */
  conflicts?: string[];
}

/** Every enabled bundle's task directory, and the working stash's: the roots whose adapter holds task sources. */
export function taskRoots(config: AkmConfig): TaskFileRoot[] {
  return bundleRoots(config).flatMap((root) => {
    const tasks = taskRoot(root);
    return tasks ? [tasks] : [];
  });
}

/** One task root, or none when its adapter holds no tasks. */
function taskRoot(candidate: BundleRoot): TaskFileRoot | undefined {
  const { bundleId, bundleRoot, root, writable } = candidate;
  const adapter = candidate.adapter ?? detectAdapterId(root, "");
  if (!candidate.adapter && adapter === "") {
    const flatTasks = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".yml"))
      .map((entry) => entry.name)
      .sort();
    if (flatTasks.length > 0) {
      throw new ConfigError(
        `Task migration cannot classify top-level task file(s) ${flatTasks.join(", ")} in bundle ${bundleId}; configure adapter "akm-task" or move them under tasks/.`,
        "INVALID_CONFIG_FILE",
      );
    }
  }
  if (adapter !== "akm" && adapter !== "akm-task") return undefined;
  return { bundleId, root, bundleRoot, writable, layout: adapter === "akm-task" ? "akm-task" : "akm-stash" };
}

function isWritable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Every `.yml` under each root's task directory. Read-only. */
export function inspectTaskFiles(roots: readonly TaskFileRoot[]): TaskFileInput[] {
  const files: TaskFileInput[] = [];
  for (const root of [...roots].sort((a, b) => a.bundleId.localeCompare(b.bundleId))) {
    const tasksDir = root.layout === "akm-task" ? root.root : path.join(root.root, "tasks");
    try {
      const stat = fs.lstatSync(tasksDir);
      if (stat.isSymbolicLink()) throw migrationError(`task migration does not follow symbolic link ${tasksDir}.`);
      if (!stat.isDirectory()) throw migrationError(`${tasksDir} must be a directory.`);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw cause;
    }
    walkRootFiles(
      root,
      tasksDir,
      ".yml",
      (link) => {
        throw migrationError(`task migration does not follow symbolic link ${link}.`);
      },
      (candidate, directory) => {
        const mode = fs.lstatSync(candidate).mode & 0o777;
        files.push({
          filePath: candidate,
          bytes: fs.readFileSync(candidate),
          mode,
          writable: root.writable,
          onDiskWritable: isWritable(candidate) && isWritable(directory) && (mode & 0o222) !== 0,
        });
      },
    );
  }
  return files.sort((a, b) => a.filePath.localeCompare(b.filePath));
}

function realPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function blockedV5(filePath: string, reason: string, detail: string): TaskToV5Outcome {
  return { status: "blocked", filePath, before: Buffer.alloc(0), beforeHash: "", mode: 0, reason, detail };
}

/** The root whose workflows folder holds `file`, with the workflow's name (`<name>` of `workflows/<name>.md`). */
function workflowOf(roots: readonly TaskFileRoot[], file: string): { root: TaskFileRoot; name: string } | undefined {
  if (!file.endsWith(".md")) return undefined;
  for (const root of roots) {
    if (root.layout === "akm-task") continue;
    const relative = path.relative(realPath(path.join(root.root, "workflows")), file);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    return { root, name: relative.split(path.sep).join("/").replace(/\.md$/, "") };
  }
  return undefined;
}

function planWorkflow(
  root: TaskFileRoot,
  name: string,
  file: string,
  namedFile: string,
  taskFiles: readonly TaskFileInput[],
): NamedWorkflowOutcome {
  const stat = fs.lstatSync(file);
  const taskPath = path.join(root.root, "tasks", `${name}.yml`);
  const named = new RegExp(`workflows/${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_/-])`);
  const input: WorkflowToV5Input = {
    filePath: file,
    bytes: fs.readFileSync(file),
    mode: stat.mode & 0o777,
    writable: root.writable,
    name,
    taskPath,
    taskExists: fs.existsSync(taskPath),
    namedBy: taskFiles.filter((task) => named.test(task.bytes.toString("utf8"))).map((task) => task.filePath),
  };
  return planWorkflowPlaybook(input, root, namedFile) ?? planWorkflowToV5File(input);
}

/** The tasks a version 4 file's `task:` steps run, as `[bundle//]tasks/<name>`; none for any other file. */
function v4StepTasks(input: TaskFileInput): string[] {
  try {
    const { target } = parseTaskSourceV4({ yaml: input.bytes.toString("utf8"), filePath: input.filePath });
    return target.kind === "steps" ? target.steps.flatMap((step) => (step.kind === "task" ? [step.ref] : [])) : [];
  } catch {
    return [];
  }
}

/** Whether `ref` may name the task file `filePath`. A ref with no bundle may name a task of that name in any bundle. */
function mayName(roots: readonly TaskFileRoot[], ref: string, filePath: string): boolean {
  const root = rootOfTaskFile(roots, filePath);
  const [bundle, name] = ref.includes("//") ? ref.split("//", 2) : [undefined, ref];
  return root !== undefined && name === taskRefOf(root, filePath) && (bundle === undefined || bundle === root.bundleId);
}

/**
 * Plan version 5 for every version 4 task file and for the named files, and check each conversion as a start checks
 * it. A named workflow file becomes a task file that does not exist yet. A file that was not named and is not converted
 * is in `unnamed`: it stays at version 4, so a file a version 4 task runs stays with it, since a version 4 task does
 * not run a version 5 one.
 */
async function planFiles(
  named: readonly string[],
  resolveEngine?: ResolveEngineKey,
): Promise<{
  outcomes: FileOutcome[];
  converted: TaskToV5Converted[];
  created: WorkflowToV5Converted[];
  playbooks: WorkflowPlaybookMove[];
  unnamed: ReadonlySet<string>;
}> {
  resetConfigCache();
  const roots = taskRoots(loadConfig());
  const inputs: TaskFileInput[] = inspectTaskFiles(roots);
  const outcomes: FileOutcome[] = [];
  const planned = new Map<string, TaskToV5Outcome>();
  const workflows = new Map<string, NamedWorkflowOutcome>();
  for (const [name, namedFile] of new Map(named.map((file) => [realPath(file), file]))) {
    const input = inputs.find((candidate) => realPath(candidate.filePath) === name);
    const workflow = input ? undefined : workflowOf(roots, name);
    if (workflow && fs.statSync(name, { throwIfNoEntry: false })?.isFile()) {
      workflows.set(name, planWorkflow(workflow.root, workflow.name, name, namedFile, inputs));
      continue;
    }
    if (!input) {
      outcomes.push(
        blockedV5(
          name,
          "not-a-task-file",
          "it is not a .yml file under the tasks folder, or a .md file under the workflows folder, of an enabled bundle",
        ),
      );
      continue;
    }
    planned.set(input.filePath, planTaskToV5File(input, resolveEngine));
  }
  const found = new Map<string, TaskToV5Outcome>();
  for (const input of inputs) {
    if (planned.has(input.filePath)) continue;
    const outcome = planTaskToV5File(input, resolveEngine);
    if (outcome.status !== "skipped" && outcome.reason !== "unsupported-task-version")
      found.set(input.filePath, outcome);
  }
  const convertedWorkflows = [...workflows.values()].filter(
    (outcome): outcome is WorkflowToV5Converted => outcome.reason === "workflow-converted",
  );
  const playbooks = [...workflows.values()].filter(
    (outcome): outcome is WorkflowPlaybookMove => outcome.reason === "playbook-converted",
  );
  /** Each found file kept at version 4 because a version 4 file runs it, with that file. */
  const held = new Map<string, string>();
  const runs = new Map(inputs.map((input) => [input.filePath, v4StepTasks(input)]));
  let converted: TaskToV5Converted[];
  let failures: Map<string, string>;
  for (;;) {
    converted = [...planned.values(), ...found.values()].filter(
      (outcome): outcome is TaskToV5Converted => outcome.status === "converted" && !held.has(outcome.filePath),
    );
    failures = await checkConvertedTaskFiles(roots, [
      ...converted,
      ...convertedWorkflows.map((outcome) => ({ filePath: outcome.taskPath, after: outcome.after })),
    ]);
    const written = new Set(converted.map((file) => file.filePath).filter((file) => !failures.has(file)));
    const before = held.size;
    for (const [caller, refs] of runs) {
      if (written.has(caller)) continue;
      for (const callee of written) {
        if (found.has(callee) && !held.has(callee) && refs.some((ref) => mayName(roots, ref, callee))) {
          held.set(callee, caller);
        }
      }
    }
    if (held.size === before) break;
  }
  for (const [filePath, outcome] of [...planned, ...found]) {
    const failure = failures.get(filePath);
    const caller = held.get(filePath);
    outcomes.push(
      caller !== undefined
        ? blockedV5(
            filePath,
            "run-by-version-4-task",
            `${caller} stays at version 4 and runs it, and a version 4 task does not run a version 5 task`,
          )
        : failure === undefined
          ? outcome
          : blockedV5(filePath, "version-5-check-failed", failure),
    );
  }
  for (const outcome of workflows.values()) {
    const failure = "taskPath" in outcome ? failures.get(outcome.taskPath) : undefined;
    outcomes.push(
      "taskPath" in outcome && failure !== undefined
        ? workflowBlocked(outcome.filePath, "version-5-check-failed", failure, checkFailureGuidance(outcome.name))
        : outcome,
    );
  }
  const accepted = converted.filter((file) => !failures.has(file.filePath));
  const written = new Set(accepted.map((file) => file.filePath));
  return {
    outcomes,
    converted: accepted,
    created: convertedWorkflows.filter((file) => !failures.has(file.taskPath)),
    playbooks,
    unnamed: new Set([...found.keys()].filter((file) => !written.has(file))),
  };
}

/** The plan's files: a file in `unnamed` that is not converted is `skipped`, with why, and blocks nothing. */
function v5Status(
  outcomes: readonly FileOutcome[],
  pending: boolean,
  unnamed: ReadonlySet<string>,
  conflicts: readonly string[] = [],
): TaskFilesV5MigrationStatus {
  const files = outcomes
    .map((outcome): TaskFileV5Summary => {
      const destination =
        "taskPath" in outcome ? outcome.taskPath : "targetPath" in outcome ? outcome.targetPath : undefined;
      if (
        outcome.status === "converted" &&
        (conflicts.includes(outcome.filePath) || (destination && conflicts.includes(destination)))
      ) {
        return {
          filePath: outcome.filePath,
          status: "blocked",
          reason: "changed-since-planned",
          detail: "the source or destination changed after it was planned; inspect both paths before running again",
          ...("targetPath" in outcome ? { commandFile: outcome.targetPath } : {}),
        };
      }
      return {
        filePath: outcome.filePath,
        status: outcome.status === "blocked" && unnamed.has(outcome.filePath) ? "skipped" : outcome.status,
        reason: outcome.reason,
        ...("detail" in outcome && outcome.detail ? { detail: outcome.detail } : {}),
        ...(outcome.status === "converted" && outcome.notes.length > 0 ? { notes: outcome.notes } : {}),
        ...(outcome.status === "converted" && "taskPath" in outcome ? { taskFile: outcome.taskPath } : {}),
        ...("targetPath" in outcome ? { commandFile: outcome.targetPath } : {}),
        ...(outcome.status === "blocked" && "guidance" in outcome ? { guidance: outcome.guidance } : {}),
      };
    })
    .sort((left, right) => (left.filePath < right.filePath ? -1 : left.filePath > right.filePath ? 1 : 0));
  const blockers = files
    .filter((file) => file.status === "blocked")
    .map((file) => `${file.filePath}: ${file.reason}${file.detail ? ` (${file.detail})` : ""}`);
  return { schemaVersion: 1, status: blockers.length > 0 ? "blocked" : pending ? "ready" : "current", blockers, files };
}

/** The workflow files left in the writable roots a named workflow file is converted in (see {@link workflowOf}). */
export function remainingWorkflowFiles(): WorkflowFilesOfBundle[] {
  const config = loadConfig();
  const first = (root: TaskFileRoot): number => Number(root.bundleId === config.defaultBundle);
  return taskRoots(config)
    .filter((root) => root.writable && root.layout !== "akm-task")
    .sort((a, b) => first(b) - first(a))
    .map((root) => ({ bundle: root.root, files: workflowFilesIn(root.root) }))
    .filter((entry) => entry.files.length > 0);
}

/** Read-only: what `apply` would convert to version 5, and what it cannot. */
export async function inspectTaskFilesV5Migration(
  named: readonly string[],
  resolveEngine?: ResolveEngineKey,
): Promise<TaskFilesV5MigrationStatus> {
  const { outcomes, converted, created, playbooks, unnamed } = await planFiles(named, resolveEngine);
  return v5Status(outcomes, converted.length + created.length + playbooks.length > 0, unnamed);
}

/**
 * Convert version 4 tasks and make a task from each named executable workflow, leaving the workflow in place.
 * Move named prose playbooks to commands. Overwritten tasks and moved playbooks share one backup directory.
 */
export async function applyTaskFilesV5Migration(
  named: readonly string[],
  resolveEngine?: ResolveEngineKey,
): Promise<TaskFilesV5MigrationStatus> {
  const { outcomes, converted, created, playbooks, unnamed } = await planFiles(named, resolveEngine);
  if (converted.length + created.length + playbooks.length === 0) return v5Status(outcomes, false, unnamed);
  const backupPath = path.join(getDataDir(), "backups", "tasks", `${Date.now()}-${randomUUID()}`);
  const { replaced, made, moved, conflicts } = withConfigLock(() => {
    const replacing = replaceFilesWithBackups(converted, backupPath);
    const making = createFiles(
      created.map((file) => ({ filePath: file.taskPath, after: file.after, mode: file.mode })),
    );
    const moving = applyWorkflowPlaybooks(playbooks, backupPath);
    return {
      replaced: replacing.replaced,
      made: making.created,
      moved: moving.moved,
      conflicts: [...replacing.conflicts, ...making.conflicts, ...moving.conflicts],
    };
  });
  commitRewrittenFiles(
    [...replaced, ...made, ...moved.flatMap((file) => [file.filePath, file.targetPath])],
    "taskFilesV5",
  );
  return {
    ...v5Status(outcomes, false, unnamed, conflicts),
    ...(converted.length > 0 || fs.existsSync(backupPath) ? { backupPath } : {}),
    applied: replaced.length + made.length + moved.length,
    ...(conflicts.length > 0 ? { conflicts } : {}),
  };
}
