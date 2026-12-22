// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  asRecord,
  type BoundedDocumentContext,
  checkKeys,
  noGithubExpression,
  own,
  presentJsonValue,
  sourceError,
  stringField,
  TASK_V3_MAX_SCHEDULES,
  utf8Bytes,
} from "../../core/asset/bounded-task-document";
import {
  checkJsonSchemaDefinition,
  JSON_SCHEMA_SUBSET_SUPPORTED_KEYWORDS,
  validateJsonSchemaSubset,
} from "../../core/json-schema";
import { warn } from "../../core/warn";
import {
  applyInputDefaults,
  INPUT_NAME_PATTERN,
  type InputContract,
  type InputDeclaration,
  validateInputs,
} from "../../execution/input-contract";
import type { ExecutionJsonObject, ExecutionJsonValue } from "../../execution/json";
import { EXECUTION_MAX_SCHEMA_BYTES } from "../../execution/resource-limits";
import { detectSecretShapedParams } from "../../workflows/exec/param-secrets";
import { TASK_RUN_RESERVED_FLAG_NAMES } from "../task-run-reserved-flags";

/** Closes one `schedule:` list entry (D2-N5). */
export const TASK_SCHEDULE_KEYS = ["cron", "inputs"] as const;

/**
 * The closed key set for one `inputs.<name>` declaration root (D2-N3). The
 * JSON-Schema-subset portion is DERIVED from
 * `JSON_SCHEMA_SUBSET_SUPPORTED_KEYWORDS` (`src/core/json-schema.ts`) rather
 * than restated, so the two lists cannot silently drift; `title`,
 * `description`, and `default` are task input keys layered on top (`required` is already one of the derived subset keywords — at the
 * declaration ROOT it is re-interpreted as the boolean flag, D2-N3).
 */
const SUBSET_KEYWORD_NAMES = JSON_SCHEMA_SUBSET_SUPPORTED_KEYWORDS.split(",")
  .map((entry) => entry.split(":")[0]?.trim() ?? "")
  .filter((entry) => entry.length > 0);
export const TASK_INPUT_DECLARATION_KEYS = Object.freeze([...SUBSET_KEYWORD_NAMES, "title", "description", "default"]);

export interface TaskScheduleBinding {
  readonly cron: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly source: string;
  readonly ordinal: number;
}

// ── inputs: -> InputContract (D2-N3) ────────────────────────────────────────

function stripDeclarationAnnotations(declInput: ExecutionJsonObject): {
  readonly schema: Record<string, unknown>;
  readonly hasDefault: boolean;
  readonly defaultValue: unknown;
  readonly required: boolean;
} {
  const schema: Record<string, unknown> = {};
  let hasDefault = false;
  let defaultValue: unknown;
  let required = false;
  for (const [key, value] of Object.entries(declInput)) {
    if (key === "default") {
      hasDefault = true;
      defaultValue = value;
      continue;
    }
    if (key === "required") {
      required = value as boolean;
      continue;
    }
    schema[key] = value;
  }
  return { schema, hasDefault, defaultValue, required };
}

function parseInputDeclaration(name: string, raw: ExecutionJsonValue, ctx: BoundedDocumentContext): InputDeclaration {
  const declPath = ["inputs", name];
  const declInput = asRecord(raw, ctx, declPath);
  checkKeys(declInput, TASK_INPUT_DECLARATION_KEYS, ctx, declPath);

  if (own(declInput, "required") && typeof declInput.required !== "boolean") {
    sourceError(
      ctx,
      [...declPath, "required"],
      "must be a boolean at the declaration root (nested objects' own required: […] keeps ordinary JSON Schema array semantics).",
    );
  }

  const { schema, hasDefault, defaultValue, required } = stripDeclarationAnnotations(declInput);
  if (hasDefault && required) {
    sourceError(ctx, declPath, "must not declare both default and required: true.");
  }

  const definitionIssue = checkJsonSchemaDefinition(schema)[0];
  if (definitionIssue) sourceError(ctx, declPath, `is not a supported JSON schema: ${definitionIssue.message}`);

  if (utf8Bytes(JSON.stringify(schema)) > EXECUTION_MAX_SCHEMA_BYTES) {
    sourceError(ctx, declPath, `serialized schema exceeds the ${EXECUTION_MAX_SCHEMA_BYTES}-byte limit.`);
  }

  if (hasDefault) {
    const violations = validateJsonSchemaSubset(defaultValue, schema);
    if (violations.length > 0) {
      sourceError(ctx, [...declPath, "default"], `does not satisfy its own declaration: ${violations.join("; ")}`);
    }
    const secretWarnings = detectSecretShapedParams({ [name]: defaultValue });
    for (const message of secretWarnings) warn(message);
  }

  return Object.freeze({
    schema: Object.freeze(schema),
    ...(hasDefault ? { default: defaultValue } : {}),
    required,
  });
}

export function parseInputDeclarations(value: ExecutionJsonValue, ctx: BoundedDocumentContext): InputContract {
  const input = asRecord(value, ctx, ["inputs"]);
  const names = Object.keys(input);
  const result: Record<string, InputDeclaration> = {};
  for (const name of names) {
    if (!INPUT_NAME_PATTERN.test(name)) {
      sourceError(
        ctx,
        ["inputs", name],
        "must match the input name pattern (a letter/underscore, then letters, digits, or underscores).",
      );
    }
    // A declared input name that
    // collides with a flag `akm task run` already binds to itself (--bundle,
    // --scheduled, …) can never be supplied through that CLI — parseTaskInputFlags
    // (../../cli/run/task.ts) always treats the name as its OWN
    // flag, so the value is either silently misrouted (a second --bundle
    // re-targets which bundle the task loads from) or left as an orphaned
    // positional token that throws. Rejecting it HERE, at declaration time,
    // closes every caller at once: a bare `akm task run --<name>`, `akm task
    // explain --<name>`, and a `schedule[i].inputs` entry (whose keys are
    // checked against this same contract below, so a banned name can never
    // reach compileTaskSchedulerBindings's invocation tail either) — see
    // ../task-run-reserved-flags.ts's own header.
    if (TASK_RUN_RESERVED_FLAG_NAMES.has(name)) {
      sourceError(
        ctx,
        ["inputs", name],
        `collides with akm run's own --${name} flag; declare the input under a different name.`,
      );
    }
    result[name] = parseInputDeclaration(name, input[name] as ExecutionJsonValue, ctx);
  }
  return Object.freeze(result);
}

// ── schedule: -> TaskScheduleBinding[] (D2-N5, D2-N6, B-06..B-10, B-38) ──

/**
 * Every schedule binding must be independently runnable.
 *
 * A scheduled firing supplies NO input flags — `compileTaskSchedulerBindings`
 * (../scheduler-binding.ts) appends only the entry's own
 * `schedule[i].inputs` to the `["run", ref, "--scheduled"]`
 * tail — so that literal PLUS the declared defaults is the complete value set
 * the scheduled run will see, and it is checked there by the very
 * same `applyInputDefaults` + `validateInputs` pair (../run/load-task.ts).
 * A `required: true` declaration may not also carry a `default`
 * (`parseInputDeclaration` above), so an entry that names no value for one can
 * never satisfy the contract, at any hour, ever.
 *
 * The source document alone knows both halves of that contradiction, so it is
 * a grammar error: TASK_SOURCE_INVALID at the entry's own field path, naming
 * the unsatisfied input(s). `akm task sync`'s projectability proof
 * (../scheduler-sync.ts) keeps its own independent copy of this check over
 * the DEFAULTED view — that gate is what makes such a schedule unreachable
 * rather than merely ill-advised, and it still guards a task source reaching
 * sync through any other path — but an author should not have to run `akm
 * task sync` to learn that a document contradicts itself, so it is rejected at
 * parse time. Manual `akm task
 * run` is deliberately unaffected: a manual run takes the value from the
 * input's own `--<name>` flag, so a required, default-less input plus NO
 * `schedule:` stays valid and manual-only.
 *
 * Runs for every entry, AFTER the raw `schedule[i].inputs` check below, so an
 * entry that authors an `inputs:` mapping keeps that check's exact
 * message/field path; defaults can only add values already validated against
 * their own declaration, so this pass can add nothing but missing-required.
 */
function checkScheduleEntryRunnable(
  inputs: Readonly<Record<string, unknown>>,
  contract: InputContract,
  ctx: BoundedDocumentContext,
  entryPath: readonly (string | number)[],
): void {
  const errors = validateInputs(contract, applyInputDefaults(contract, { ...inputs }), { pathRoot: "inputs" });
  if (errors.length === 0) return;
  sourceError(
    ctx,
    entryPath,
    `does not satisfy the task's declared inputs once defaults are applied: ${errors.join("; ")}. ` +
      "A scheduled run supplies no input flags — give this schedule entry an inputs: value for each input " +
      "named above, or declare a default: on the input instead (a required: true input may not carry one).",
  );
}

function parseScheduleEntry(
  entryRaw: ExecutionJsonValue,
  index: number,
  contract: InputContract,
  ctx: BoundedDocumentContext,
  entryKeys: readonly string[],
): TaskScheduleBinding {
  const entryPath = ["schedule", index];
  const entry = asRecord(entryRaw, ctx, entryPath);
  checkKeys(entry, entryKeys, ctx, entryPath);
  if (!own(entry, "cron")) sourceError(ctx, [...entryPath, "cron"], "is required.");
  const cron = stringField(entry.cron, ctx, [...entryPath, "cron"], { nonempty: true }) as string;
  noGithubExpression(cron, ctx, [...entryPath, "cron"]);

  let inputsLiteral: Readonly<Record<string, unknown>> = Object.freeze({});
  if (own(entry, "inputs")) {
    const inputsValue = asRecord(presentJsonValue(entry.inputs, ctx, [...entryPath, "inputs"]), ctx, [
      ...entryPath,
      "inputs",
    ]);
    // Fail-closed exact-name check:
    // `validateInputs`'s synthetic `{type:"object", properties}` schema
    // deliberately carries no `additionalProperties:false` — that is the
    // right default for a general-purpose contract validator with other
    // callers (materializeInputFlags already does its own exact-name check
    // before ever calling validateInputs) — so relying on
    // validateInputs alone here would silently accept a typo'd or wholly
    // undeclared schedule[i].inputs key forever, exactly the fifth state the
    // fail-closed rule forbids. checkKeys mirrors materializeInputFlags' own
    // exact-name rule at the grammar layer: closed against the declared
    // contract, TASK_SOURCE_INVALID at schedule[<i>].inputs.<name>.
    checkKeys(inputsValue, Object.keys(contract), ctx, [...entryPath, "inputs"]);
    // pathRoot "inputs" (matching checkScheduleEntryRunnable below) and the
    // sourceError call rooted at entryPath, not [...entryPath, "inputs"]: the
    // per-error detail already carries "inputs.<name>" (validateInputs), so
    // adding a SECOND ".inputs" segment to the field path here would render
    // two path roots in one message (the bare "$" default would otherwise
    // leak through).
    const errors = validateInputs(contract, inputsValue as Record<string, unknown>, { pathRoot: "inputs" });
    if (errors.length > 0) sourceError(ctx, entryPath, errors.join("; "));
    inputsLiteral = Object.freeze({ ...inputsValue });
  }
  checkScheduleEntryRunnable(inputsLiteral, contract, ctx, entryPath);

  return Object.freeze({ cron, inputs: inputsLiteral, source: `schedule[${index}].cron`, ordinal: index });
}

/** `entryKeys` is the closed key set of one list entry: task source v4's, or a later grammar's superset of it. */
export function parseSchedule(
  input: ExecutionJsonObject,
  contract: InputContract,
  ctx: BoundedDocumentContext,
  entryKeys: readonly string[] = TASK_SCHEDULE_KEYS,
): readonly TaskScheduleBinding[] {
  if (!own(input, "schedule")) return Object.freeze([]);
  const raw = presentJsonValue(input.schedule, ctx, ["schedule"]);

  if (typeof raw === "string") {
    const cron = stringField(raw, ctx, ["schedule"], { nonempty: true }) as string;
    noGithubExpression(cron, ctx, ["schedule"]);
    // B-08's SHAPE is unchanged — one enabled binding, no inputs — but the
    // shorthand is a schedule entry like any other, so it is held to the same
    // runnability contract, at the `schedule` key's own field path (it has
    // neither an ordinal nor an `inputs:` sub-path to point at).
    checkScheduleEntryRunnable(Object.freeze({}), contract, ctx, ["schedule"]);
    return Object.freeze([Object.freeze({ cron, inputs: Object.freeze({}), source: "schedule", ordinal: 0 })]);
  }

  if (!Array.isArray(raw) || raw.length === 0) {
    sourceError(ctx, ["schedule"], "must be a non-empty string or a non-empty list of {cron, inputs?} records.");
  }
  if (raw.length > TASK_V3_MAX_SCHEDULES) {
    sourceError(ctx, ["schedule"], `accepts at most ${TASK_V3_MAX_SCHEDULES} entries.`);
  }
  const bindings = raw.map((entryRaw, index) => parseScheduleEntry(entryRaw, index, contract, ctx, entryKeys));
  return Object.freeze(bindings);
}
