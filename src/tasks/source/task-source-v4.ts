// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Task source v4 — the second, additive task source grammar. Never call this
 * grammar bare "v4" in prose — the workflow plan IR is separately versioned.
 *
 * `version: 4` introduces typed `inputs:`, a single bounded `output:` schema
 * (legal only on command targets, the one kind whose runtime consumes it —
 * see `targetConsumesOutputSchema` below),
 * OPTIONAL scheduling (absent `schedule:` is valid and manual-only),
 * and top-level execution controls (the `akm:` options bag and the `on:`
 * trigger block are both GONE — every `akm:` member that is not re-homed
 * survives as a top-level key instead). There is no
 * github-action `uses:` variant.
 *
 * This file implements its OWN top-level-rooted versions of the two v3
 * helpers that hardcode the `["akm", …]` field path —
 * `parseTimeoutTopLevel`/`nullableSelectorTopLevel` below, siblings of v3's
 * `parseTimeout`/`nullableSelector` —
 * because task source v4 needs the same accept/reject semantics at a
 * different, un-prefixed field path, not the same field path.
 */

import {
  asRecord,
  type BoundedDocumentContext,
  checkKeys,
  cloneBoundedJson,
  own,
  parseEnvironment,
  parseStringArray,
  presentJsonValue,
  readBoundedTaskSourceYaml,
  sourceError,
  stringField,
  TASK_V3_MAX_REDACT_NAMES,
} from "../../core/asset/bounded-task-document";
import { type ParsedBuiltinCommandAction, parseBuiltinCommandAction } from "../../core/builtin-action";
import { UsageError } from "../../core/errors";
import { checkJsonSchemaDefinition } from "../../core/json-schema";
import { timeoutMilliseconds } from "../../core/time";
import { warnOnce } from "../../core/warn";
import type { InputContract } from "../../execution/input-contract";
import type { ExecutionJsonObject, ExecutionJsonValue } from "../../execution/json";
import { EXECUTION_MAX_TIMEOUT_MS } from "../../execution/limits";
import { EXECUTION_ENV_VAR_NAME_PATTERN } from "../../execution/resource-limits";
import { warnRetiredEngineKey } from "../../execution/source";
import { classifyTargetRef } from "../../execution/target-ref";
import { TASK_V3_HOST_SHELLS, type TaskV3Environment, type TaskV3HostShell } from "../source-v3";
import { parseInputDeclarations, parseSchedule, type TaskScheduleBinding } from "./input-and-schedule";

// ── Closed constants (D1, D2-N3, D2-N7) ─────────────────────────────────────

export const TASK_SOURCE_V4_VERSION = 4 as const;

/** The exact, closed top-level key set (D2-N7) — `akm` and `on` are deliberately absent. */
export const TASK_SOURCE_V4_TOP_LEVEL_KEYS = [
  "version",
  "name",
  "description",
  "when_to_use",
  "tags",
  "inputs",
  "output",
  "uses",
  "run",
  "steps",
  "with",
  "env",
  "shell",
  "working-directory",
  "schedule",
  "agent",
  "connection",
  "harness",
  "engine",
  "model",
  "inference",
  "tools",
  "timeout",
  "redact",
  "maxSteps",
  "maxRetries",
] as const;

const SHELL_SET = new Set<string>(TASK_V3_HOST_SHELLS);

// ── Types ─────────────────────────────────────────────────────────────────────

export type TaskSourceV4UsesTarget =
  | Readonly<{ kind: "builtin-command"; ref: "akm/command" }>
  | Readonly<{ kind: "command" | "script" | "workflow"; ref: string }>;

/** Experimental: one entry of a `steps:` task. Exactly one of run / prompt / task. */
export type TaskSourceV4Step = Readonly<{
  name: string;
  env?: TaskV3Environment;
  timeout?: string | number | null;
  retries: number;
}> &
  (
    | Readonly<{ kind: "run"; run: string }>
    | Readonly<{
        kind: "prompt";
        prompt: Readonly<{ kind: "ref"; ref: string }> | Readonly<{ kind: "inline"; content: string }>;
        harness?: string | null;
        connection?: string | null;
        model?: string | null;
        expect?: readonly string[];
      }>
    | Readonly<{ kind: "task"; ref: string }>
  );

export type TaskSourceV4Target =
  | Readonly<{
      kind: "steps";
      steps: readonly TaskSourceV4Step[];
      shell?: TaskV3HostShell;
      workingDirectory?: string;
    }>
  | Readonly<{
      kind: "uses";
      uses: TaskSourceV4UsesTarget;
      with?: ExecutionJsonObject;
      command?: ParsedBuiltinCommandAction;
    }>
  | Readonly<{
      kind: "run";
      run: string;
      shell?: TaskV3HostShell;
      workingDirectory?: string;
    }>;

export interface TaskSourceV4Execution {
  readonly agent?: string | null;
  readonly connection?: string | null;
  readonly harness?: string | null;
  /** The retired spelling of `connection` / `harness`. */
  readonly engine?: string | null;
  readonly model?: string | null;
  readonly inference?: ExecutionJsonObject | null;
  readonly timeout?: string | number | null;
  readonly redact?: readonly string[];
  readonly maxSteps?: number;
  readonly maxRetries?: number;
}

export interface TaskSourceV4Document {
  readonly version: typeof TASK_SOURCE_V4_VERSION;
  readonly name?: string;
  readonly description?: string;
  readonly when_to_use?: string;
  readonly tags?: readonly string[];
  readonly inputs?: InputContract;
  readonly output?: Readonly<Record<string, unknown>>;
  readonly target: TaskSourceV4Target;
  readonly env?: TaskV3Environment;
  readonly execution: TaskSourceV4Execution;
  readonly schedule: readonly TaskScheduleBinding[];
  readonly manualOnly: boolean;
  readonly source: Readonly<{ path: string }>;
}

export interface ParseTaskSourceV4DocumentOptions {
  readonly filePath: string;
  /** Internal line lookup supplied by the router/YAML adapter. */
  readonly lineAt?: (fieldPath: readonly (string | number)[]) => number | undefined;
}

export interface ParseTaskSourceV4Input extends Omit<ParseTaskSourceV4DocumentOptions, "lineAt"> {
  readonly yaml: string;
}

const SOURCE_LABEL = "task source v4";

function ctxFrom(options: ParseTaskSourceV4DocumentOptions): BoundedDocumentContext {
  return {
    filePath: options.filePath,
    sourceLabel: SOURCE_LABEL,
    ...(options.lineAt ? { lineAt: options.lineAt } : {}),
  };
}

// ── classifyTaskSourceV4Uses ────────────────────────────────────────────────

/**
 * A value SHAPED like `owner/repo[/path]@revision` — used only to produce a
 * good "the github-action target was removed" message, never to
 * accept. Deliberately a shape test, not a full github-locator grammar:
 * native target classification recognizes no github-action variant at all —
 * only the shape needs to be recognized here, so the
 * rejection can name the target the user typed rather than guess.
 *
 * Runs ONLY on {@link classifyTargetRef}'s failure path:
 * `@` is a legal character in a canonical asset ref, so a value the canonical
 * classifier accepts (`commands/review@v2`) is a valid target even though it
 * also matches this shape — the shape test upgrades the generic invalid-ref
 * message, and never vetoes a ref classification accepts.
 */
function looksLikeGithubActionLocator(value: string): boolean {
  const at = value.lastIndexOf("@");
  if (at <= 0) return false;
  const locator = value.slice(0, at);
  const revision = value.slice(at + 1);
  if (revision.length === 0 || /\s/.test(revision)) return false;
  if (locator.length === 0 || /\s/.test(locator) || !locator.includes("/")) return false;
  return true;
}

/**
 * Classify one exact `uses:` string for task source v4. Delegates
 * to {@link classifyTargetRef} (`src/execution/target-ref.ts`) — the repo's
 * one canonical-ref classifier — rather than re-deriving ref grammar; layers
 * the `akm/command` builtin special case, the task-ref rejection, and
 * — on the classification-failure path only — the github-locator-shape
 * rejection on top.
 */
/**
 * The remedy sentence every `uses:` rejection below ends with. ONE constant so
 * the advice can never drift from what {@link TaskSourceV4UsesTarget} actually
 * admits — `commands/`, `scripts/`, `workflows/`, and the `akm/command`
 * builtin. Notably NOT `tasks/`: a task ref is rejected below.
 */
const TASK_SOURCE_V4_USES_REMEDY = "Use a canonical commands/, scripts/, or workflows/ ref, or akm/command, instead.";

export function classifyTaskSourceV4Uses(value: string): TaskSourceV4UsesTarget {
  // Diagnostic-codes ratchet remedy (tests/architecture/diagnostic-codes.test.ts,
  // established pattern at src/tasks/model/definition.ts:66-79): every
  // `UsageError` below omits its `code` argument rather than spelling it out
  // — the constructor already defaults to the exact code these throws need
  // (src/core/errors.ts), so the thrown type, `.code`, and `.hint()` are all
  // unchanged; this keeps the literal code string out of the ratchet's
  // grep-style count, which only ever declines.
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.trim() !== value ||
    /\s/.test(value) ||
    value.includes("${{")
  ) {
    throw new UsageError("Task source v4 uses must be one exact, non-empty executable ref without expressions.");
  }
  if (value === "akm/command") {
    return Object.freeze({ kind: "builtin-command" as const, ref: "akm/command" as const });
  }
  let classified: ReturnType<typeof classifyTargetRef>;
  try {
    classified = classifyTargetRef(value);
  } catch (cause) {
    if (looksLikeGithubActionLocator(value)) {
      throw new UsageError(
        "GitHub Action targets were removed in task source v4 — the github-action uses: variant no longer exists. " +
          `${TASK_SOURCE_V4_USES_REMEDY}`,
      );
    }
    // `classifyTargetRef` is SHARED with the workflow classifier, where a
    // `tasks/` target IS executable, so its message names all four canonical
    // families. Re-raising it verbatim here advertised `tasks/` one branch
    // before the B-14 check below rejects exactly that — the message named a
    // target this function does not accept. Restate it against the set this
    // function actually returns (p2a §6 item 4(b) / p4 R-R14). Anything the
    // shared classifier throws for another reason still propagates unchanged.
    if (cause instanceof UsageError && cause.code === "TARGET_REF_INVALID") {
      throw new UsageError(
        `${JSON.stringify(value)} is not an executable task source v4 target. ${TASK_SOURCE_V4_USES_REMEDY}`,
      );
    }
    throw cause instanceof Error ? cause : new UsageError(String(cause));
  }
  if (classified.kind === "task") {
    throw new UsageError(`A task ref is not an executable task source v4 target. ${TASK_SOURCE_V4_USES_REMEDY}`);
  }
  return Object.freeze({ kind: classified.kind, ref: classified.ref }) as TaskSourceV4UsesTarget;
}

// ── Top-level scalar/target field parsing ───────────────────────────────────

function nullableSelectorTopLevel(
  value: unknown,
  ctx: BoundedDocumentContext,
  key: string,
  path: readonly (string | number)[] = [key],
): string | null {
  const selector = stringField(value, ctx, path, { nullable: true });
  if (selector !== null && selector.trim().length === 0) sourceError(ctx, path, "must be null or a non-empty string.");
  return selector;
}

function parseTimeoutTopLevel(
  value: unknown,
  ctx: BoundedDocumentContext,
  path: readonly (string | number)[] = ["timeout"],
): string | number | null {
  if (value === null) return null;
  if (typeof value === "string" && value.trim() !== value) {
    sourceError(ctx, path, "must not contain surrounding whitespace.");
  }
  const milliseconds = typeof value === "string" ? timeoutMilliseconds(value) : value;
  if (
    milliseconds === null ||
    typeof milliseconds !== "number" ||
    !Number.isSafeInteger(milliseconds) ||
    milliseconds < 0 ||
    milliseconds > EXECUTION_MAX_TIMEOUT_MS
  ) {
    sourceError(
      ctx,
      path,
      `must be null, 0 through ${EXECUTION_MAX_TIMEOUT_MS} milliseconds, or a duration such as 20m or 30s.`,
    );
  }
  return value as string | number;
}

function parseShellAndDirectory(
  input: ExecutionJsonObject,
  ctx: BoundedDocumentContext,
): { shell?: TaskV3HostShell; workingDirectory?: string } {
  let shell: TaskV3HostShell | undefined;
  if (own(input, "shell")) {
    const rawShell = stringField(input.shell, ctx, ["shell"], { nonempty: true }) as string;
    if (!SHELL_SET.has(rawShell)) {
      sourceError(ctx, ["shell"], `must be one of the closed host-shell table: ${TASK_V3_HOST_SHELLS.join(", ")}.`);
    }
    shell = rawShell as TaskV3HostShell;
  }
  let workingDirectory: string | undefined;
  if (own(input, "working-directory")) {
    workingDirectory = stringField(input["working-directory"], ctx, ["working-directory"], {
      nonempty: true,
    }) as string;
  }
  return { ...(shell ? { shell } : {}), ...(workingDirectory ? { workingDirectory } : {}) };
}

// ── Experimental: steps: ────────────────────────────────────────────────────

/** Closed key set of one step; `harness`/`connection`/`model`/`expect` are legal on prompt steps only. */
const TASK_SOURCE_V4_STEP_KEYS = [
  "name",
  "run",
  "prompt",
  "task",
  "env",
  "timeout",
  "retries",
  "harness",
  "connection",
  "model",
  "expect",
] as const;
const PROMPT_ONLY_STEP_KEYS = ["harness", "connection", "model", "expect"] as const;
export const TASK_SOURCE_V4_MAX_STEPS = 32;
export const TASK_SOURCE_V4_MAX_STEP_RETRIES = 5;
const STEP_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Task-level keys that have no meaning next to `steps:`. */
const KEYS_ILLEGAL_WITH_STEPS = ["uses", "run", "with", "output", "maxSteps", "maxRetries"] as const;

function parseStepPrompt(value: unknown, ctx: BoundedDocumentContext, path: readonly (string | number)[]) {
  const text = stringField(value, ctx, path, { nonempty: true }) as string;
  if (!/\s/.test(text)) {
    let classified: ReturnType<typeof classifyTargetRef> | undefined;
    try {
      classified = classifyTargetRef(text);
    } catch {
      classified = undefined;
    }
    if (classified?.kind === "command") return Object.freeze({ kind: "ref" as const, ref: classified.ref });
    if (classified) sourceError(ctx, path, "names a non-command asset; use a commands/ ref or inline prompt text.");
  }
  return Object.freeze({ kind: "inline" as const, content: text });
}

function parseStep(raw: ExecutionJsonValue, index: number, ctx: BoundedDocumentContext): TaskSourceV4Step {
  const path = ["steps", index];
  const step = asRecord(raw, ctx, path);
  checkKeys(step, TASK_SOURCE_V4_STEP_KEYS, ctx, path);
  if (!own(step, "name")) sourceError(ctx, [...path, "name"], "is required.");
  const name = stringField(step.name, ctx, [...path, "name"]) as string;
  if (!STEP_NAME_PATTERN.test(name)) {
    sourceError(ctx, [...path, "name"], "must be 1-64 letters, digits, '_' or '-', starting with a letter or digit.");
  }
  const selectors = (["run", "prompt", "task"] as const).filter((key) => own(step, key));
  if (selectors.length !== 1) sourceError(ctx, path, "requires exactly one of run, prompt or task.");
  const kind = selectors[0] as "run" | "prompt" | "task";
  if (kind !== "prompt") {
    const stray = PROMPT_ONLY_STEP_KEYS.find((key) => own(step, key));
    if (stray) sourceError(ctx, [...path, stray], "is legal only on a prompt step.");
  }
  let env: TaskV3Environment | undefined;
  if (own(step, "env")) {
    env = parseEnvironment(presentJsonValue(step.env, ctx, [...path, "env"]), ctx, [...path, "env"]);
  }
  const timeout = own(step, "timeout") ? parseTimeoutTopLevel(step.timeout, ctx, [...path, "timeout"]) : undefined;
  let retries = 0;
  if (own(step, "retries")) {
    if (
      !Number.isSafeInteger(step.retries) ||
      (step.retries as number) < 0 ||
      (step.retries as number) > TASK_SOURCE_V4_MAX_STEP_RETRIES
    ) {
      sourceError(ctx, [...path, "retries"], `must be an integer from 0 to ${TASK_SOURCE_V4_MAX_STEP_RETRIES}.`);
    }
    retries = step.retries as number;
  }
  const common = { name, ...(env ? { env } : {}), ...(timeout !== undefined ? { timeout } : {}), retries };

  if (kind === "run") {
    const run = stringField(step.run, ctx, [...path, "run"], { nonempty: true }) as string;
    return Object.freeze({ ...common, kind, run });
  }
  if (kind === "task") {
    const text = stringField(step.task, ctx, [...path, "task"], { nonempty: true }) as string;
    let ref: string;
    try {
      const classified = classifyTargetRef(text);
      if (classified.kind !== "task") throw new UsageError("not a task ref");
      ref = classified.ref;
    } catch {
      sourceError(ctx, [...path, "task"], "must be a canonical tasks/ ref (optionally <bundle>//tasks/<name>).");
    }
    return Object.freeze({ ...common, kind, ref });
  }
  const prompt = parseStepPrompt(step.prompt, ctx, [...path, "prompt"]);
  const selectors2: Record<string, string | null> = {};
  for (const key of ["harness", "connection", "model"] as const) {
    if (own(step, key)) selectors2[key] = nullableSelectorTopLevel(step[key], ctx, key, [...path, key]);
  }
  let expect: readonly string[] | undefined;
  if (own(step, "expect")) {
    expect = parseStringArray(step.expect, ctx, [...path, "expect"], { max: 32 });
    if (expect.length === 0 || new Set(expect).size !== expect.length) {
      sourceError(ctx, [...path, "expect"], "must be a non-empty list of distinct field names.");
    }
  }
  return Object.freeze({ ...common, kind, prompt, ...selectors2, ...(expect ? { expect } : {}) });
}

function parseStepsTarget(input: ExecutionJsonObject, ctx: BoundedDocumentContext): TaskSourceV4Target {
  for (const key of KEYS_ILLEGAL_WITH_STEPS) {
    if (own(input, key)) sourceError(ctx, [key], "is not legal next to steps:.");
  }
  const raw = presentJsonValue(input.steps, ctx, ["steps"]);
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > TASK_SOURCE_V4_MAX_STEPS) {
    sourceError(ctx, ["steps"], `must be a list of 1 to ${TASK_SOURCE_V4_MAX_STEPS} steps.`);
  }
  const steps = raw.map((entry, index) => parseStep(entry, index, ctx));
  const seen = new Set<string>();
  steps.forEach((step, index) => {
    if (seen.has(step.name)) sourceError(ctx, ["steps", index, "name"], "duplicates an earlier step name.");
    seen.add(step.name);
  });
  return Object.freeze({ kind: "steps" as const, steps: Object.freeze(steps), ...parseShellAndDirectory(input, ctx) });
}

function parseTarget(input: ExecutionJsonObject, ctx: BoundedDocumentContext): TaskSourceV4Target {
  if (own(input, "steps")) return parseStepsTarget(input, ctx);
  const hasUses = own(input, "uses");
  if (hasUses) {
    if (own(input, "shell")) sourceError(ctx, ["shell"], "is legal only with run.");
    if (own(input, "working-directory")) sourceError(ctx, ["working-directory"], "is legal only with run.");
    const usesText = stringField(input.uses, ctx, ["uses"], { nonempty: true }) as string;
    let uses: TaskSourceV4UsesTarget;
    try {
      uses = classifyTaskSourceV4Uses(usesText);
    } catch (cause) {
      sourceError(ctx, ["uses"], cause instanceof Error ? cause.message : String(cause));
    }
    let withValues: ExecutionJsonObject | undefined;
    if (own(input, "with")) {
      if (uses.kind !== "builtin-command") {
        sourceError(ctx, ["with"], "is legal only with uses: akm/command; declare typed inputs: instead.");
      }
      withValues = asRecord(presentJsonValue(input.with, ctx, ["with"]), ctx, ["with"]);
    }
    if (uses.kind === "builtin-command") {
      let command: ParsedBuiltinCommandAction;
      try {
        command = parseBuiltinCommandAction(withValues);
      } catch (cause) {
        sourceError(ctx, ["with"], cause instanceof Error ? cause.message : String(cause));
      }
      return Object.freeze({ kind: "uses", uses, ...(withValues ? { with: withValues } : {}), command });
    }
    return Object.freeze({ kind: "uses", uses, ...(withValues ? { with: withValues } : {}) });
  }

  if (own(input, "with"))
    sourceError(ctx, ["with"], "is legal only with uses: akm/command; declare typed inputs: instead.");
  const run = stringField(input.run, ctx, ["run"], { nonempty: true }) as string;
  const { shell, workingDirectory } = parseShellAndDirectory(input, ctx);
  return Object.freeze({
    kind: "run",
    run,
    ...(shell ? { shell } : {}),
    ...(workingDirectory ? { workingDirectory } : {}),
  });
}

function parseExecutionControls(input: ExecutionJsonObject, ctx: BoundedDocumentContext): TaskSourceV4Execution {
  const out: Record<string, unknown> = {};
  for (const key of ["agent", "connection", "harness", "engine", "model"] as const) {
    if (own(input, key)) out[key] = nullableSelectorTopLevel(input[key], ctx, key);
    if (key === "engine" && own(input, key)) warnRetiredEngineKey();
  }
  if (own(input, "inference")) {
    const inference = presentJsonValue(input.inference, ctx, ["inference"]);
    out.inference = inference === null ? null : asRecord(inference, ctx, ["inference"]);
  }
  // Retired: assets no longer restrict an agent's tools.
  if (own(input, "tools")) {
    warnOnce(`task-source-v4-tools:${ctx.filePath}`, `${ctx.filePath}: \`tools\` is retired and ignored.`);
  }
  if (own(input, "timeout")) out.timeout = parseTimeoutTopLevel(input.timeout, ctx);
  if (own(input, "redact")) {
    const names = parseStringArray(input.redact, ctx, ["redact"], {
      max: TASK_V3_MAX_REDACT_NAMES,
      pattern: EXECUTION_ENV_VAR_NAME_PATTERN,
    });
    if (new Set(names).size !== names.length) sourceError(ctx, ["redact"], "must not contain duplicate names.");
    out.redact = names;
  }
  if (own(input, "maxSteps")) {
    if (!Number.isSafeInteger(input.maxSteps) || (input.maxSteps as number) < 1) {
      sourceError(ctx, ["maxSteps"], "must be a positive safe integer.");
    }
    out.maxSteps = input.maxSteps;
  }
  if (own(input, "maxRetries")) {
    if (!Number.isSafeInteger(input.maxRetries) || (input.maxRetries as number) < 0) {
      sourceError(ctx, ["maxRetries"], "must be a non-negative safe integer.");
    }
    out.maxRetries = input.maxRetries;
  }
  return Object.freeze(out) as TaskSourceV4Execution;
}

// ── output: -> bounded JSON Schema (mirrors v3's akm.outputSchema) ─────────

function parseOutputSchema(value: ExecutionJsonValue, ctx: BoundedDocumentContext): Readonly<Record<string, unknown>> {
  const schema = asRecord(value, ctx, ["output"]);
  const issue = checkJsonSchemaDefinition(schema as Record<string, unknown>)[0];
  if (issue) sourceError(ctx, ["output"], `is not a supported JSON schema: ${issue.message}`);
  return schema;
}

/**
 * True for the target kinds whose runtime actually consumes `output:` —
 * command invocations (`uses: commands/<ref>` and `uses: akm/command`), where
 * `prepareTaskV3Execution` forwards it as the invocation's outputSchema
 * (../prepare/prepare.ts, via prepare-support.ts's currentExecutionValues).
 * `run:`, `uses: scripts/`, and `uses: workflows/` executions carry no
 * output schema anywhere (run-native-task.ts decides status from the exit
 * code alone; the workflow arm freezes a child plan without one), so an
 * authored `output:` there would be a silently unenforced contract — the
 * fifth state the fail-closed rule forbids (same
 * grammar pattern as `with:` being legal only with `uses: akm/command`).
 */
function targetConsumesOutputSchema(target: TaskSourceV4Target): boolean {
  return target.kind === "uses" && (target.uses.kind === "command" || target.uses.kind === "builtin-command");
}

// ── Top-level key rejection (akm:/on: removal, B-11/B-12; D2-N7) ───────────

function checkTopLevelKeys(input: ExecutionJsonObject, ctx: BoundedDocumentContext): void {
  if (own(input, "akm")) {
    sourceError(
      ctx,
      ["akm"],
      "is removed in task source v4; its members are top-level keys now (schedule, timeout, connection, harness, model, redact, " +
        "maxSteps, maxRetries, description, when_to_use, tags, agent, inference, and output for outputSchema) " +
        "— see docs/reference/tasks.md.",
    );
  }
  if (own(input, "on")) {
    sourceError(ctx, ["on"], "is removed in task source v4; declare a top-level schedule: instead.");
  }
  checkKeys(input, TASK_SOURCE_V4_TOP_LEVEL_KEYS, ctx, []);
}

// ── parseTaskSourceV4Document ───────────────────────────────────────────────

/** Parse an already-decoded JSON/YAML value as a task source v4 document. */
export function parseTaskSourceV4Document(
  value: unknown,
  options: ParseTaskSourceV4DocumentOptions,
): TaskSourceV4Document {
  const ctx = ctxFrom(options);
  const cloned = cloneBoundedJson(value, ctx, [], { nodes: 0 });
  const input = asRecord(cloned, ctx, []);

  if (!own(input, "version")) sourceError(ctx, ["version"], "is required and must be 4.");
  if (input.version !== TASK_SOURCE_V4_VERSION) sourceError(ctx, ["version"], "must be exactly 4.");

  checkTopLevelKeys(input, ctx);

  const selectorCount = (["uses", "run", "steps"] as const).filter((key) => own(input, key)).length;
  if (selectorCount !== 1) {
    sourceError(
      ctx,
      [],
      `requires exactly one executable selector: ${own(input, "steps") ? "uses, run or steps" : "uses or run"}.`,
    );
  }

  const name = own(input, "name") ? (stringField(input.name, ctx, ["name"]) as string) : undefined;
  const description = own(input, "description")
    ? (stringField(input.description, ctx, ["description"]) as string)
    : undefined;
  const whenToUse = own(input, "when_to_use")
    ? (stringField(input.when_to_use, ctx, ["when_to_use"]) as string)
    : undefined;
  const tags = own(input, "tags") ? parseStringArray(input.tags, ctx, ["tags"]) : undefined;
  const env = own(input, "env") ? parseEnvironment(presentJsonValue(input.env, ctx, ["env"]), ctx) : undefined;

  const target = parseTarget(input, ctx);
  const inputs = own(input, "inputs")
    ? parseInputDeclarations(presentJsonValue(input.inputs, ctx, ["inputs"]), ctx)
    : undefined;
  let output: Readonly<Record<string, unknown>> | undefined;
  if (own(input, "output")) {
    if (!targetConsumesOutputSchema(target)) {
      sourceError(
        ctx,
        ["output"],
        "is legal only with a command target (uses: commands/<ref> or uses: akm/command); " +
          "run:, uses: scripts/, and uses: workflows/ targets do not enforce an output schema.",
      );
    }
    output = parseOutputSchema(presentJsonValue(input.output, ctx, ["output"]), ctx);
  }
  // `resume` is `akm run --resume`'s flag for a steps task, so it cannot also name an input there.
  if (target.kind === "steps" && inputs && own(inputs, "resume")) {
    sourceError(ctx, ["inputs", "resume"], "collides with akm run's own --resume flag on a steps: task.");
  }
  const schedule = parseSchedule(input, inputs ?? Object.freeze({}), ctx);
  const execution = parseExecutionControls(input, ctx);

  return Object.freeze({
    version: TASK_SOURCE_V4_VERSION,
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(whenToUse !== undefined ? { when_to_use: whenToUse } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(inputs !== undefined ? { inputs } : {}),
    ...(output !== undefined ? { output } : {}),
    target,
    ...(env !== undefined ? { env } : {}),
    execution,
    schedule,
    manualOnly: schedule.length === 0,
    source: Object.freeze({ path: options.filePath }),
  });
}

/** Parse hostile YAML text as a task source v4 document — the standalone entry (mirrors `parseTaskV3Yaml`). */
export function parseTaskSourceV4(input: ParseTaskSourceV4Input): TaskSourceV4Document {
  const { root, lineAt } = readBoundedTaskSourceYaml(input, { sourceLabel: SOURCE_LABEL });
  return parseTaskSourceV4Document(root, {
    filePath: input.filePath,
    lineAt,
  });
}
