// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Generic `md` / `text` rendering of a shaped output envelope (D7).
 *
 * Every command gets `json`, `jsonl`, and `yaml` for free because those are
 * serializations of the envelope rather than renderings of it. `md` and
 * `text` are renderings, and before D7 only `akm health` had `md`:
 * `md` silently emitted the JSON envelope everywhere else.
 * `text` had the same silent-JSON gap for any command with no registered
 * text formatter, closed later than `md` — see `renderGenericText`
 * below for why it is its own function rather than a reuse of
 * `renderGenericMarkdown`.
 *
 * These functions close that gap structurally rather than per command. A
 * command that registers a bespoke renderer (`akm health`) still wins; every
 * other command falls back to a real rendering derived from whatever its
 * envelope happens to contain. The shape is discovered, not declared, so a new
 * command is covered the day it is added.
 *
 * Deliberately dependency-free apart from the shared detail types: this
 * module sits underneath the per-command renderer registries and must not
 * import them.
 */

/** A row of an array-of-uniform-objects table: every entry shares these keys. */
type TableRow = Record<string, unknown>;

/** An object's fields that have a value: Markdown leaves out a field set to `undefined`, as JSON and YAML do. */
function definedEntries(value: object): [string, unknown][] {
  return Object.entries(value).filter(([, nested]) => nested !== undefined);
}

/**
 * True when `value` is a non-empty array of plain objects — the shape worth
 * rendering as a table rather than as a nested list. Uniformity is judged on
 * the union of keys, not on strict equality, so one row carrying an extra
 * optional field still tabulates (its column is simply blank elsewhere).
 */
function isTabular(value: unknown): value is TableRow[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  return value.every((row) => row !== null && typeof row === "object" && !Array.isArray(row));
}

/** Column order for a table: first appearance across all rows, order-stable. */
function tableColumns(rows: readonly TableRow[]): string[] {
  const columns: string[] = [];
  for (const row of rows) {
    for (const [key] of definedEntries(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  return columns;
}

/**
 * Render a leaf value for display. Objects and arrays that reach a cell are
 * JSON-encoded rather than expanded — a table cell is not a place to nest.
 */
function displayScalar(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/**
 * Root-level envelope metadata the shape registry stamps on top of a
 * command's actual result: `shape` (the discriminator) and `schemaVersion`
 * (the envelope's own version), both added by the passthrough stamp in
 * `src/output/shapes/passthrough.ts` and equivalent per-command shapers
 * elsewhere. Transport bookkeeping, not a result anyone asked for — a `##
 * shape` / `## schemaVersion` section (`renderGenericMarkdown`) or a
 * `shape=…` line (`renderGenericText`) is noise in every command's output, so every generic
 * renderer drops both. ONLY at the root, though: some shapes reuse
 * `schemaVersion` as genuine per-entry content one level down (each event in
 * `log list`'s `events[]` carries its own `schemaVersion`, see
 * `shapeEventEntry` in `src/output/shapes/helpers.ts`), and that must
 * survive untouched — every renderer below applies this filter only to the
 * top-level `Object.entries` loop over the envelope, never recursively.
 */
export const ENVELOPE_META_KEYS = new Set(["shape", "schemaVersion"]);

// ── Markdown ─────────────────────────────────────────────────────────────────

/** Escape the one character that can break a Markdown table row. */
function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function markdownTable(rows: readonly TableRow[]): string[] {
  const columns = tableColumns(rows);
  if (columns.length === 0) return [];
  const lines = [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${columns.map((c) => escapeCell(displayScalar(row[c]))).join(" | ")} |`),
  ];
  return lines;
}

function markdownValue(value: unknown, depth: number): string[] {
  if (isTabular(value)) return markdownTable(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return ["_(none)_"];
    return value.map((item) => `- ${escapeCell(displayScalar(item))}`);
  }
  if (value !== null && typeof value === "object") {
    const lines: string[] = [];
    for (const [key, nested] of definedEntries(value)) {
      // Headings stop at h6; deeper nesting continues as bolded labels.
      const heading = "#".repeat(Math.min(depth, 6));
      lines.push(depth <= 6 ? `${heading} ${key}` : `**${key}**`, "", ...markdownValue(nested, depth + 1), "");
    }
    return lines;
  }
  return [displayScalar(value) === "" ? "_(empty)_" : displayScalar(value)];
}

/**
 * `value` with every null replaced by "unknown", for results whose null means "not known" (`akm health`: a rate with
 * nothing to measure, a metric of a state.db that could not be read), so a renderer never prints it as empty or "null".
 */
export function nullAsUnknown(value: unknown): unknown {
  if (value === null) return "unknown";
  if (Array.isArray(value)) return value.map(nullAsUnknown);
  if (typeof value === "object" && value !== undefined) {
    return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, nullAsUnknown(nested)]));
  }
  return value;
}

/** One top-level field of an envelope as a `## key` section; the lines `renderGenericMarkdown` prints for it. */
export function markdownSection(key: string, value: unknown): string[] {
  return [`## ${key}`, "", ...markdownValue(value, 3), ""];
}

/**
 * Render a shaped envelope as Markdown. `command` titles the document so a
 * rendered file identifies itself once detached from the invocation.
 */
export function renderGenericMarkdown(command: string, value: unknown): string {
  const body =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? definedEntries(value)
          .filter(([key]) => !ENVELOPE_META_KEYS.has(key)) // transport metadata, not a result
          .flatMap(([key, nested]) => markdownSection(key, nested))
      : markdownValue(value, 2);
  const lines = [`# ${command}`, "", ...body];
  const rendered = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
  return `${rendered}\n`;
}

// ── Text ─────────────────────────────────────────────────────────────────────

/**
 * Flatten `value` onto `lines` as `dotted.path=value` entries — the exact
 * algorithm `formatConfigPlain` (`src/output/text/command-format.ts`)
 * already established as this CLI's real plain-text house style for `akm
 * config list`. Arrays serialize as one compact-JSON line rather than
 * index-per-line (`items.0.name=…`), matching that same precedent instead of
 * inventing a second convention: the arrays that reach this generic
 * fallback are typically short id/tag lists, where one JSON-array line reads
 * better than N extra `path.0=`, `path.1=`, … lines.
 *
 * Exported so command-specific text formatters (e.g. `formatHealthPlain` in
 * `src/output/text/health-format.ts`) can reuse the SAME scalar-tree
 * convention for the parts of their envelope that are plain nested
 * scalars/objects, while overriding just the parts that need bespoke
 * handling (arrays of status-bearing records, where this function's
 * one-JSON-line-per-array behavior is the exact defect those formatters
 * exist to fix). Reuse beats a second flattener.
 */
export function flattenForText(value: unknown, path: string, lines: string[]): void {
  if (value === null || value === undefined) {
    lines.push(`${path}=`);
  } else if (Array.isArray(value)) {
    lines.push(`${path}=${JSON.stringify(value)}`);
  } else if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      lines.push(`${path}={}`);
      return;
    }
    for (const [key, nested] of entries) {
      flattenForText(nested, `${path}.${key}`, lines);
    }
  } else {
    lines.push(`${path}=${String(value)}`);
  }
}

/**
 * Render a shaped envelope as flat `key=value` text — no markup characters.
 *
 * This is a DISTINCT function from `renderGenericMarkdown`, not a reuse of
 * it, and that is a deliberate reversal of this fallback's first cut, which
 * called `renderGenericMarkdown` directly for `text` on the reasoning that
 * it emits no HTML and is therefore "plain-text-safe." That reasoning was
 * wrong: `#` heading markers, `_..._` emphasis, and `| ... |` table syntax
 * ARE markup — a terminal happens to print them as literal characters
 * instead of throwing, but a user piping `--format text` into `grep` or a
 * line-oriented script still sees literal `#`/`_`/`|` noise that plain JSON
 * at least didn't have. That is the exact "one format wearing another
 * format's flag" defect this whole fallback exists to close, with Markdown
 * substituted for JSON instead of JSON itself.
 *
 * `akm config list --format text` and `akm info --format text` already
 * establish this CLI's real plain-text convention — flat `dotted.path=value`
 * lines, no markup — so the generic fallback now matches its registered
 * siblings (what a command looks like once someone writes it a bespoke
 * formatter) instead of matching `md`'s.
 */
export function renderGenericText(command: string, value: unknown): string {
  const lines: string[] = [];
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (ENVELOPE_META_KEYS.has(key)) continue; // transport metadata, not a result
      flattenForText(nested, key, lines);
    }
  } else {
    flattenForText(value, command, lines);
  }
  return lines.length === 0 ? `${command}: (empty)\n` : `${lines.join("\n")}\n`;
}
