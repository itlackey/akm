// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Dotted-path getter/setter/unsetter for AKM config objects, driven by the
 * Zod schema in `./config-schema.ts`.
 *
 * Adding a new config field is zero lines
 * of CLI code — the schema describes how to get/set/unset, and this walker
 * does the rest.
 *
 * Coercion rules for `configSet`:
 *   - z.string()           → use raw value
 *   - z.number()           → Number(value), must be finite
 *   - z.boolean()          → "true" | "false" (case-sensitive)
 *   - z.enum([...])        → must match one of the literal values
 *   - z.array(...)         → JSON-parse value, expect array, validate items
 *   - z.object({...})      → JSON-parse value, expect object, schema-validate
 *   - z.union([a,b,...])   → try each branch in order
 *   - z.record(...)        → JSON-parse value, validate
 */
import { z } from "zod";
import { isRecord } from "../common";
import { UsageError } from "../errors";
import { hasRegistryUrlCredentials, REGISTRY_CREDENTIALS_UNSUPPORTED } from "../registry-url";
import { AkmConfigBaseSchema, type AkmConfigShape, listTopLevelConfigKeys } from "./config-schema";
import { deepMergeConfig, UNSAFE_KEYS } from "./deep-merge";
import { isEnvReference, OpaqueFieldSchema } from "./schema/primitives";

type Path = string[];

/**
 * Parse a dotted path into segments. Empty segments are rejected. Bracket
 * notation (e.g. `sources[0]`) is NOT supported — arrays are set as JSON.
 */
function parsePath(dotted: string): Path {
  if (!dotted) {
    throw new UsageError("Config key is required.", "INVALID_FLAG_VALUE", unknownKeyHint());
  }
  const segments = dotted.split(".");
  if (segments.some((s) => !s)) {
    throw new UsageError(
      `Invalid config key "${dotted}": empty segment between dots.`,
      "INVALID_FLAG_VALUE",
      unknownKeyHint(),
    );
  }
  // A name every object has (`toString`, `constructor`) would be found by a lookup as if it were a key, and the
  // reader refuses a file that has one of UNSAFE_KEYS as a key.
  if (segments.some((s) => s in Object.prototype || UNSAFE_KEYS.has(s))) {
    throw new UsageError(`Unknown config key: ${dotted}`, "INVALID_FLAG_VALUE", unknownKeyHint());
  }
  return segments;
}

/** The schema a Zod wrapper holds; `undefined` when `schema` is not one. */
export function wrapped(schema: z.ZodTypeAny): z.ZodTypeAny | undefined {
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodNullable ||
    // `.catch(...)` wraps an inner schema with a fallback value.
    schema instanceof z.ZodCatch ||
    schema instanceof z.ZodReadonly
  )
    return schema.def.innerType as z.ZodTypeAny;
  if (schema instanceof z.ZodPipe) {
    // `.transform()` pipes the schema into a transform and `z.preprocess()` pipes a transform into it:
    // descend into the side that is a schema. (`.refine()` and `.superRefine()` wrap nothing.)
    const { in: input, out } = schema.def;
    return (input instanceof z.ZodTransform ? out : input) as z.ZodTypeAny;
  }
  return undefined;
}

/** Strip Zod wrappers down to the inner schema. */
export function unwrap(schema: z.ZodTypeAny): z.ZodTypeAny {
  const inner = wrapped(schema);
  return inner ? unwrap(inner) : schema;
}

/**
 * The schema of the keys an object takes without naming them (a connection's
 * request fields), or `undefined` when its extra keys are not
 * ones akm defines. `.passthrough()` gives an object an `unknown` catchall, so
 * only `OpaqueFieldSchema` itself says "any key, contents left to the endpoint".
 */
function namedCatchall(object: z.ZodObject): z.ZodTypeAny | undefined {
  const catchall = object.def.catchall as z.ZodTypeAny | undefined;
  if (catchall === undefined || catchall instanceof z.ZodNever) return undefined;
  if (catchall instanceof z.ZodUnknown && catchall !== OpaqueFieldSchema) return undefined;
  return catchall;
}

/**
 * Resolve the Zod schema for a given dotted path, walking from the top-level
 * AkmConfig schema. Returns `undefined` if any path segment doesn't match a
 * known schema field.
 */
export function resolveSchemaAt(path: Path, config?: Record<string, unknown>, raw?: string): z.ZodTypeAny | undefined {
  let schema: z.ZodTypeAny = AkmConfigBaseSchema;
  let existing: unknown = config;
  for (const [index, segment] of path.entries()) {
    schema = unwrap(schema);
    if (schema instanceof z.ZodObject) {
      const next = (schema.shape as Record<string, z.ZodTypeAny>)[segment];
      if (!next) {
        // Catchall (e.g. a connection's request fields) — descend into the catchall schema.
        const catchall = namedCatchall(schema);
        if (!catchall) return undefined;
        schema = catchall;
      } else {
        schema = next;
      }
    } else if (schema instanceof z.ZodRecord) {
      // Named records (connections, harnesses, improve.strategies, sources, etc.)
      // accept any string key — descend into the value schema.
      schema = schema.def.valueType as z.ZodTypeAny;
    } else if (schema instanceof z.ZodUnion) {
      const option = selectUnionObjectOption(
        schema.options as z.ZodTypeAny[],
        segment,
        existing,
        index === path.length - 1 ? raw : undefined,
      );
      if (!option) return undefined;
      schema = (option.shape[segment] ?? namedCatchall(option)) as z.ZodTypeAny;
    } else if (!(schema instanceof z.ZodUnknown) || Array.isArray(existing)) {
      // Cannot descend into a value akm defines, or into a list (a list is set whole). A value akm does not define
      // (`z.unknown()`: a plugin setting, an endpoint's request field) keeps its own keys, at any depth.
      return undefined;
    }
    existing = isRecord(existing) ? existing[segment] : undefined;
  }
  // Preserve leaf refinements/transforms for validation. Traversal unwraps at
  // the start of each loop iteration, while coercion unwraps independently.
  return schema;
}

function selectUnionObjectOption(
  candidates: z.ZodTypeAny[],
  segment: string,
  existing: unknown,
  raw?: string,
): z.ZodObject<Record<string, z.ZodTypeAny>> | undefined {
  const options = candidates
    .map((candidate) => unwrap(candidate))
    .filter((candidate): candidate is z.ZodObject<Record<string, z.ZodTypeAny>> => candidate instanceof z.ZodObject);

  if (raw !== undefined) {
    const requested = options.find((option) => {
      const leaf = option.shape[segment];
      if (!leaf || !(unwrap(leaf) instanceof z.ZodLiteral)) return false;
      return leaf.safeParse(coerceForSchema(leaf, raw, segment)).success;
    });
    if (requested) return requested;
  }

  if (isRecord(existing)) {
    const selected = options.find((option) =>
      Object.entries(option.shape).some(
        ([key, field]) =>
          key in existing && unwrap(field) instanceof z.ZodLiteral && field.safeParse(existing[key]).success,
      ),
    );
    if (selected) return segment in selected.shape ? selected : undefined;
  }

  return (
    options.find((option) => segment in option.shape) ??
    // A model entry such as `{ model, reasoning_effort }` holds request fields the object does not name.
    options.find((option) => namedCatchall(option) !== undefined)
  );
}

/**
 * Get the value at the dotted path from a config-shaped object. Returns
 * `undefined` when the path is unset, `null` for paths that are explicitly
 * set to `null`.
 */
export function configGet(config: Record<string, unknown>, dotted: string): unknown {
  const path = parsePath(dotted);
  const schema = resolveSchemaAt(path, config);
  if (!schema) {
    throw new UsageError(`Unknown config key: ${dotted}`, "INVALID_FLAG_VALUE", unknownKeyHint());
  }
  let cursor: unknown = config;
  for (const segment of path) {
    if (cursor === null || cursor === undefined) return null;
    if (typeof cursor !== "object") return null;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor ?? null;
}

/**
 * Set the value at the dotted path. Coerces `raw` according to the schema at
 * that path. Returns a new config object — the input is not mutated.
 *
 * Throws {@link UsageError} on:
 *   - unknown path
 *   - invalid apiKey paths
 *   - coercion failure
 */
export function configSet(config: Record<string, unknown>, dotted: string, raw: string): Record<string, unknown> {
  const path = parsePath(dotted);
  if (path.length === 1 && path[0] === "configVersion") {
    throw new UsageError("configVersion cannot be changed through config set.", "INVALID_FLAG_VALUE");
  }

  // #454: a literal apiKey is not persistable. Throw at set time.
  rejectApiKeyPath(path, raw, dotted);
  rejectLiteralApiKeyInWholeObjectSet(path, raw, dotted);

  const schema = resolveSchemaAt(path, config, raw);
  if (!schema) {
    throw new UsageError(`Unknown config key: ${dotted}`, "INVALID_FLAG_VALUE", unknownKeyHint());
  }

  const judgmentObjectPath = isTriageJudgmentPath(path);
  const value = judgmentObjectPath && raw === "null" ? undefined : coerceForSchema(schema, raw, dotted);

  if (path[0] === "registries") rejectRegistryCredentialValue(value, dotted);

  const existing = path.reduce<unknown>((value, key) => {
    if (value && typeof value === "object") return (value as Record<string, unknown>)[key];
    return undefined;
  }, config);
  // The judgment leaf supplies `enabled: true` when the field is omitted.
  // Merge a JSON object patch with the existing value before that current
  // schema transform,
  // otherwise the synthesized default can overwrite an explicit false.
  const candidate =
    judgmentObjectPath && isRecord(value) ? deepMergeConfig(isRecord(existing) ? existing : {}, value) : value;

  // Validate the coerced value against the leaf schema. This catches enum
  // mismatches, out-of-range numbers, schema-level shape errors (writable
  // npm/website sources via .superRefine, strict-mode unknown keys in nested
  // objects, etc.) BEFORE we apply the patch.
  const parsed = schema.safeParse(candidate);
  if (!parsed.success) throw refusedValue(dotted, parsed.error);

  const next = setPath(
    config,
    path,
    isRecord(existing) && isRecord(parsed.data) ? deepMergeConfig(existing, parsed.data) : parsed.data,
  );

  // Targeted invariant: defaultWriteTarget must point at a configured bundle
  // (#464.a). Whole-config validation happens at save time; this check fires
  // at set time so the user sees the typo immediately.
  if (dotted === "defaultWriteTarget" && typeof value === "string") {
    const bundles = next.bundles && typeof next.bundles === "object" ? next.bundles : {};
    const knownNames = Object.keys(bundles);
    if (!knownNames.includes(value)) {
      throw new UsageError(
        `Unknown bundle "${value}" for defaultWriteTarget; configured bundles: ${knownNames.map((n) => `"${n}"`).join(", ") || "none"}.`,
        "INVALID_FLAG_VALUE",
      );
    }
  }

  return next;
}

function isTriageJudgmentPath(path: Path): boolean {
  return (
    path.length === 6 &&
    path[0] === "improve" &&
    path[1] === "strategies" &&
    path[3] === "processes" &&
    path[4] === "triage" &&
    path[5] === "judgment"
  );
}

/**
 * Unset the value at the dotted path. Removes the leaf key and leaves its
 * parent objects in place, even when they become empty: `{}` is a value here
 * (`harnesses.opencode: {}` is how a harness is enabled). Returns a new config
 * object.
 */
export function configUnset(config: Record<string, unknown>, dotted: string): Record<string, unknown> {
  const path = parsePath(dotted);
  if (path.length === 1 && path[0] === "configVersion") {
    throw new UsageError("configVersion cannot be removed through config unset.", "INVALID_FLAG_VALUE");
  }
  // A path the schema does not know is removable only when the file holds it (a key an older akm wrote); otherwise a
  // typo would no-op.
  if (!resolveSchemaAt(path, config) && !holdsPath(config, path)) {
    throw new UsageError(`Unknown config key: ${dotted}`, "INVALID_FLAG_VALUE", unknownKeyHint());
  }
  return unsetPath(config, path);
}

// ── apiKey rejection (#454) ─────────────────────────────────────────────────

const LITERAL_API_KEY_RECIPE =
  "use a $VAR reference (and set that variable), or put the key in credentials.json under the block's name";
const LITERAL_API_KEY_HINT =
  "Storing API keys in config.json leaks them through backups, logs, and version control. " +
  "akm keeps keys in the environment or in credentials.json.";

/** The two config blocks that carry an `apiKey` akm resolves at request time. */
function isCredentialPath(path: Path): boolean {
  return (path[0] === "connections" && path.length === 3) || (path[0] === "embedding" && path.length === 2);
}

/**
 * A literal `apiKey` is never persisted: on the two credential blocks only a
 * `$VAR` reference is accepted, and an `apiKey` anywhere else is not a key akm
 * defines.
 */
function rejectApiKeyPath(path: Path, raw: string, dotted: string): void {
  if (path[path.length - 1] !== "apiKey") return;
  if (isCredentialPath(path) && isEnvReference(raw)) return;
  throw new UsageError(
    `apiKey cannot be a literal in config; ${LITERAL_API_KEY_RECIPE}. (key: ${dotted})`,
    "INVALID_FLAG_VALUE",
    LITERAL_API_KEY_HINT,
  );
}

/** Whether `value` holds a string `apiKey` that is not a `$VAR` reference, at any depth. */
function holdsLiteralApiKey(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, child]) =>
    key === "apiKey" ? typeof child === "string" && !isEnvReference(child) : holdsLiteralApiKey(child),
  );
}

function rejectLiteralApiKeyInWholeObjectSet(path: Path, raw: string, dotted: string): void {
  const wholeObject = ["connections", "embedding"].includes(path[0] as string) && !isCredentialPath(path);
  if (!wholeObject) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return; // Malformed JSON — the caller's own parse/coercion reports this.
  }
  if (!holdsLiteralApiKey(parsed)) return;
  throw new UsageError(
    `apiKey cannot be a literal in config; ${LITERAL_API_KEY_RECIPE}. (key: ${dotted})`,
    "INVALID_FLAG_VALUE",
    LITERAL_API_KEY_HINT,
  );
}

function rejectRegistryCredentialValue(value: unknown, dotted: string): void {
  const entries = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    const url = isRecord(entry) && typeof entry.url === "string" ? entry.url : undefined;
    if (url && hasRegistryUrlCredentials(url)) {
      throw new UsageError(
        `${REGISTRY_CREDENTIALS_UNSUPPORTED} (key: ${dotted})`,
        "INVALID_FLAG_VALUE",
        REGISTRY_CREDENTIALS_UNSUPPORTED,
      );
    }
  }
}

// ── Coercion ────────────────────────────────────────────────────────────────

/** The schema's reasons for refusing a value, each under the key it is about. */
function refusedValue(dotted: string, error: z.ZodError): UsageError {
  const lines = error.issues.map((i) => `  - ${[dotted, ...i.path].join(".")}: ${i.message}`);
  return new UsageError(`Invalid value for ${dotted}:\n${lines.join("\n")}`);
}

/** Coerce a CLI string into the value expected by the given schema. */
function coerceForSchema(schema: z.ZodTypeAny, raw: string, key: string): unknown {
  const target = unwrap(schema);

  if (target instanceof z.ZodString) {
    return raw;
  }
  if (target instanceof z.ZodNumber) {
    const n = Number(raw);
    // `Number("")` is 0.
    if (raw.trim() === "" || !Number.isFinite(n)) {
      throw new UsageError(`Invalid value for ${key}: expected a number, got "${raw}".`);
    }
    return n;
  }
  if (target instanceof z.ZodBoolean) {
    if (raw === "true") return true;
    if (raw === "false") return false;
    throw new UsageError(`Invalid value for ${key}: expected true or false, got "${raw}".`);
  }
  if (target instanceof z.ZodEnum) {
    return raw;
  }
  if (target instanceof z.ZodLiteral) {
    return typeof target.value === "string" ? raw : target.value;
  }
  if (target instanceof z.ZodArray || target instanceof z.ZodObject || target instanceof z.ZodRecord) {
    try {
      return JSON.parse(raw);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new UsageError(`Invalid JSON for ${key}: ${detail}`, "INVALID_JSON_CONFIG_VALUE");
    }
  }
  if (target instanceof z.ZodUnion) {
    // Try each option in order. Use the first that the schema accepts after
    // coercion. Falls through to JSON parsing if all fail.
    const options = target.options as z.ZodTypeAny[];
    // A value that starts like JSON (`["x"]`, `{...}`) is JSON when an option takes an array or object,
    // even though a string option would also accept the text.
    const trimmed = raw.trim();
    const takesJson = options.some((opt) => {
      const inner = unwrap(opt);
      return inner instanceof z.ZodArray || inner instanceof z.ZodObject || inner instanceof z.ZodRecord;
    });
    if (takesJson && (trimmed.startsWith("[") || trimmed.startsWith("{"))) {
      let json: unknown;
      try {
        json = JSON.parse(trimmed);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new UsageError(`Invalid JSON for ${key}: ${detail}`, "INVALID_JSON_CONFIG_VALUE");
      }
      if (options.some((opt) => opt.safeParse(json).success)) return json;
    }
    // Reported: why the first option that could read the value refused it (an object, for a key that takes true,
    // false or an object); if none could read it, why the first could not (a nullable number says "expected a
    // number", not "expected null").
    let refused: z.ZodError | undefined;
    let unreadable: unknown;
    for (const opt of options) {
      try {
        const parsed = opt.safeParse(coerceForSchema(opt, raw, key));
        if (parsed.success) return parsed.data;
        refused ??= parsed.error;
      } catch (err) {
        unreadable ??= err;
      }
    }
    throw refused ? refusedValue(key, refused) : unreadable;
  }
  if (target instanceof z.ZodNull) {
    if (raw === "null") return null;
    throw new UsageError(`Invalid value for ${key}: expected null.`);
  }
  // Fallback: try JSON parse, then raw string.
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

// ── Path mutators ───────────────────────────────────────────────────────────

function setPath(config: Record<string, unknown>, path: Path, value: unknown): Record<string, unknown> {
  if (path.length === 0) return config;
  const head = path[0]!; // non-empty: guarded by the `path.length === 0` check above
  const rest = path.slice(1);
  const next = { ...config };
  if (rest.length === 0) {
    if (value === undefined) {
      delete next[head];
    } else {
      next[head] = value;
    }
    return next;
  }
  const existing = next[head];
  const child =
    typeof existing === "object" && existing !== null && !Array.isArray(existing)
      ? (existing as Record<string, unknown>)
      : {};
  next[head] = setPath(child, rest, value);
  return next;
}

function holdsPath(config: Record<string, unknown>, path: Path): boolean {
  let cursor: unknown = config;
  for (const segment of path) {
    if (!isRecord(cursor) || !(segment in cursor)) return false;
    cursor = cursor[segment];
  }
  return true;
}

function unsetPath(config: Record<string, unknown>, path: Path): Record<string, unknown> {
  if (path.length === 0) return config;
  const head = path[0]!; // non-empty: guarded by the `path.length === 0` check above
  const rest = path.slice(1);
  const next = { ...config };
  if (rest.length === 0) {
    delete next[head];
    return next;
  }
  const existing = next[head];
  if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
    return next; // nothing to unset
  }
  next[head] = unsetPath(existing as Record<string, unknown>, rest);
  return next;
}

// ── Hint generation (#460) ──────────────────────────────────────────────────

export function unknownKeyHint(): string {
  const keys = listTopLevelConfigKeys();
  return `Valid top-level keys: ${keys.join(", ")}. Use dotted paths for nested values (e.g. embedding.endpoint, connections.<name>.endpoint).`;
}

// ── Re-exports for the CLI ──────────────────────────────────────────────────

// Marker type — useful to document the contract at call sites without re-deriving.
export type { AkmConfigShape };
