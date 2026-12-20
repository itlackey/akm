// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Single-parse argv normalization.
 *
 * Before this module, ~46 `process.argv` read sites were scattered across
 * `src/**` (32 outside `src/cli.ts`), each re-scanning the raw argv array for
 * repeated flags (`parseAllFlagValues`), `--`-passthrough tails (`env run`,
 * `secret run`), or first-occurrence flag values (`parseFlagValue`). This
 * module normalizes argv into one typed {@link ParsedInvocation} object,
 * minted ONCE by `src/cli.ts` at startup, so every downstream reader shares
 * one parse instead of re-scanning the raw array.
 *
 * Deliberately import-free: this module must never join an import cycle
 * (the import-cycle check), so it depends on nothing but
 * global `process` — no `output/context`, no `core/errors`. The flag-parsing
 * primitives below are intentionally small, self-contained re-implementations
 * of the same algorithms `output/context.ts`'s `parseFlagValue`/
 * `hasBooleanFlag` and (the now-retired) `cli/shared.ts` `parseAllFlagValues`
 * used, kept byte-identical so every converted call site is behavior-
 * preserving — with ONE deliberate exception: `getAllFlagValuesFrom`
 * now stops at a literal `--` separator instead of scanning past it, fixing a
 * bug where a repeatable flag's value placed after `--` (meant to end flag
 * parsing) was still read as a real flag occurrence. See that function's
 * docstring.
 *
 * Singleton + fallback semantics (the design decision this module encodes):
 *  - `setParsedInvocation(argv)` is called by `src/cli.ts` in its startup
 *    block before any command handler can run. It snapshots that argv into an
 *    immutable {@link ParsedInvocation} that every subsequent
 *    `getParsedInvocation()` call returns unchanged — "normalize argv at
 *    entry". It also says which tokens are akm's (`ownArgs`) and which belong
 *    to the child or script (`passthroughArgs()`): the first `--`, or, for
 *    `akm run <script>`, the token after the ref.
 *  - `getParsedInvocation()` is the ONLY way leaf command modules read
 *    invocation state. When the singleton was never set — the case for unit
 *    tests that call command logic directly — it falls back to parsing the
 *    CURRENT `process.argv` fresh, on every call, uncached, with the default
 *    boundary. `tests/_helpers/cli.ts`'s in-process harness mutates
 *    `process.argv` per run and mints the singleton through the same
 *    `mintInvocation` as `src/cli.ts`; caching the fallback parse would leak
 *    one run's flags into the next. Production code never touches the
 *    fallback path: the real entry point sets the singleton before any
 *    command handler can run.
 *  - `_resetParsedInvocationForTests()` clears an explicitly-set singleton
 *    (symmetry with `resetOutputMode`/`resetConfigCache` in
 *    `tests/_helpers/cli.ts`); no suite currently needs it because the
 *    startup block that calls `setParsedInvocation` never runs under
 *    `bun test`, but it exists so a test that DOES call
 *    `setParsedInvocation` directly can clean up after itself.
 *
 * Also folds three argv re-scanners that pre-dated this module:
 *  - `parseAllFlagValues` (moved from `cli/shared.ts`) — repeated-flag
 *    collection (`--tag foo --tag bar`), re-exported from `cli/shared.ts` so
 *    every existing importer (feedback-cli, observability-cli, remember-cli,
 *    search-cli, stash-cli, cli.ts) is unaffected.
 *  - `findCittyTopLevelCommand`/`findCittyTopLevelCommandIndex` (moved from
 *    `cli/parse-args.ts`, which had zero internal imports for this cluster) —
 *    re-exported from `cli/parse-args.ts` for `tests/tasks-embedded.test.ts`.
 *  - `resolveHelpMigrateVersionArg` (moved from `cli.ts`, where it was
 *    private) — the `akm help migrate <version>` positional/flag
 *    disambiguation guard.
 */

// ── Repeated-flag / `--`-passthrough primitives (shared by every command) ─────────────────────────

function getFlagValueFrom(argv: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") break;
    if (arg === flag) return argv[i + 1];
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return undefined;
}

function hasFlagIn(argv: readonly string[], flag: string): boolean {
  for (const arg of argv) {
    if (arg === "--") return false;
    if (arg === flag || arg === `${flag}=true`) return true;
  }
  return false;
}

/**
 * Collect every `--flag value` / `--flag=value` occurrence, stopping at a
 * literal `--` separator. `--` conventionally ends flag parsing —
 * everything after it is positional/passthrough, never a flag akm should
 * interpret. Before this fix, a token like `--tag leaked:yes` placed AFTER
 * `--` (e.g. `akm feedback <ref> --positive -- --tag leaked:yes`) was still
 * picked up as a real `--tag` value, letting argv content past the boundary
 * leak into structured output. This is a deliberate exception to the
 * byte-identical flag parsing described in the module docstring — every caller of
 * `parseAllFlagValues`/`getAllFlagValues` inherits the fix for free.
 */
function getAllFlagValuesFrom(argv: readonly string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") break;
    if (arg === flag && i + 1 < argv.length) {
      values.push(argv[i + 1] as string);
      // BUG-M4: skip the value index so `--tag --tag` (literal `--tag` value)
      // does not double-count the second `--tag` as a separate flag occurrence.
      i++;
    } else if (arg.startsWith(`${flag}=`)) {
      values.push(arg.slice(flag.length + 1));
    }
  }
  return values;
}

/** Where akm's own tokens end in `userArgs`: at the explicit boundary when one is given, else at the first `--`. */
function ownLength(userArgs: readonly string[], passthroughFrom: number | undefined): number {
  if (passthroughFrom !== undefined) return passthroughFrom;
  const dashIndex = userArgs.indexOf("--");
  return dashIndex < 0 ? userArgs.length : dashIndex;
}

// ── ParsedInvocation ─────────────────────────────────────────────────────────

export interface ParsedInvocation {
  /** Full argv snapshot at parse time (runtime + script path + user args). */
  readonly argv: readonly string[];
  /** `argv.slice(2)` — user-supplied tokens only, no runtime/script path. */
  readonly userArgs: readonly string[];
  /** The user tokens akm parses: everything before the boundary. */
  readonly ownArgs: readonly string[];
  /**
   * What citty parses: `ownArgs` and, behind the default boundary, its `--` and the tokens after it, which citty
   * assigns like any positional (`akm bundle remove -- <name>`). An explicit boundary's tail is never given to citty.
   */
  readonly cittyArgs: readonly string[];
  /** First occurrence of `--flag value` or `--flag=value` among `ownArgs` (undefined if absent). */
  getFlagValue(flag: string): string | undefined;
  /** True when `--flag` or `--flag=true` appears among `ownArgs`. */
  hasFlag(flag: string): boolean;
  /** Every occurrence of a repeatable `--flag value` / `--flag=value` pair in `ownArgs`, in order. */
  getAllFlagValues(flag: string): string[];
  /**
   * The part of `rawArgs` akm parses, where `rawArgs` is a tail of `cittyArgs` (what citty hands a subcommand).
   */
  ownArgsOf(rawArgs: readonly string[]): readonly string[];
  /**
   * The tokens after the boundary, verbatim and never re-parsed. With the default boundary (the first `--`, which
   * belongs to neither side) that is everything after it; with an explicit one, everything after `passthroughFrom`,
   * a `--` included. `[]` when there is no boundary or nothing follows it.
   */
  passthroughArgs(): string[];
}

export interface InvocationBoundary {
  /** Index in `userArgs` where the passthrough tokens start. Absent: the boundary is the first `--`. */
  passthroughFrom?: number;
}

/** A {@link ParsedInvocation} over `argv` as given; `src/cli.ts` mints the process-wide one. */
export function createParsedInvocation(argv: readonly string[], boundary: InvocationBoundary = {}): ParsedInvocation {
  const snapshot: readonly string[] = Object.freeze([...argv]);
  const userArgs: readonly string[] = Object.freeze(snapshot.slice(2));
  const end = ownLength(userArgs, boundary.passthroughFrom);
  const ownArgs: readonly string[] = Object.freeze(userArgs.slice(0, end));
  const own: readonly string[] = Object.freeze(snapshot.slice(0, 2 + end));
  const cittyArgs = boundary.passthroughFrom !== undefined ? ownArgs : userArgs;
  const passthrough: readonly string[] = Object.freeze(
    userArgs.slice(boundary.passthroughFrom !== undefined ? end : end + 1),
  );
  return {
    argv: snapshot,
    userArgs,
    ownArgs,
    cittyArgs,
    ownArgsOf: (rawArgs) => ownArgs.slice(Math.max(0, cittyArgs.length - rawArgs.length)),
    getFlagValue: (flag) => getFlagValueFrom(own, flag),
    hasFlag: (flag) => hasFlagIn(own, flag),
    getAllFlagValues: (flag) => getAllFlagValuesFrom(own, flag),
    passthroughArgs: () => [...passthrough],
  };
}

let _invocation: ParsedInvocation | undefined;

/**
 * Mint the process-wide {@link ParsedInvocation} singleton. `src/cli.ts` calls
 * it at startup, before any command handler runs ("normalize argv at entry"); a `run` of a script mints it twice, as the boundary is only
 * known once the ref has resolved (see `mintInvocation` there).
 */
export function setParsedInvocation(argv: readonly string[], boundary: InvocationBoundary = {}): ParsedInvocation {
  _invocation = createParsedInvocation(argv, boundary);
  return _invocation;
}

/**
 * Read the process-wide {@link ParsedInvocation}. Returns the singleton set
 * by `setParsedInvocation` when one exists; otherwise falls back to parsing
 * the CURRENT `process.argv` fresh (uncached — see the module docstring for
 * why caching the fallback would be wrong). The fallback is what every
 * leaf-command unit test exercises; production CLI runs and
 * `tests/_helpers/cli.ts` always hit the singleton.
 */
export function getParsedInvocation(): ParsedInvocation {
  if (_invocation) return _invocation;
  return createParsedInvocation(process.argv);
}

/** Test-only: clear an explicitly-set singleton. Symmetry with resetOutputMode/resetConfigCache. */
export function _resetParsedInvocationForTests(): void {
  _invocation = undefined;
}

// ── Folded re-scanner #1: parseAllFlagValues (moved from cli/shared.ts) ─────

/**
 * Collect all occurrences of a repeatable flag from the current invocation's
 * argv. Citty's StringArgDef only exposes the last value when a flag is
 * repeated, so for repeatable CLI args (like `--tag foo --tag bar`) callers
 * read argv directly via this helper. Supports both `--flag value` and
 * `--flag=value` forms.
 */
export function parseAllFlagValues(flag: string): string[] {
  return getParsedInvocation().getAllFlagValues(flag);
}

// ── Folded re-scanner #2: findCittyTopLevelCommand(Index) (moved from
// cli/parse-args.ts, which had zero internal imports for this cluster) ──────

export interface CittyArgDefinitionForScan {
  readonly type?: string;
  readonly alias?: string | readonly string[];
}

export type CittyArgsDefinitionForScan = Record<string, CittyArgDefinitionForScan>;

/** citty compares `foo-bar` and `fooBar` as the same arg name. */
export function cittyComparableName(name: string): string {
  return name.replace(/[-_]+([a-zA-Z0-9])/g, (_match, char: string) => char.toUpperCase());
}

export function toAliasArray(alias: CittyArgDefinitionForScan["alias"]): readonly string[] {
  if (Array.isArray(alias)) return alias;
  return typeof alias === "string" ? [alias] : [];
}

function isCittyValueFlag(flag: string, argsDef: CittyArgsDefinitionForScan): boolean {
  const name = flag.replace(/^-{1,2}/, "");
  const normalized = cittyComparableName(name);
  for (const [key, def] of Object.entries(argsDef)) {
    if (def.type !== "string" && def.type !== "enum") continue;
    if (normalized === cittyComparableName(key)) return true;
    if (toAliasArray(def.alias).includes(name)) return true;
  }
  return false;
}

/**
 * Match citty's top-level subcommand scan (`findSubCommandIndex`).
 *
 * Citty does not assume `rawArgs[0]` is the command: global string flags may
 * appear first and consume the following token. The CLI startup guard uses this
 * to classify the requested command before any command handler can run.
 */
export function findCittyTopLevelCommandIndex(rawArgs: readonly string[], argsDef: CittyArgsDefinitionForScan): number {
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i]!;
    if (arg === "--") return -1;
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && isCittyValueFlag(arg, argsDef)) i += 1;
      continue;
    }
    return i;
  }
  return -1;
}

export function findCittyTopLevelCommand(
  rawArgs: readonly string[],
  argsDef: CittyArgsDefinitionForScan,
): string | undefined {
  const index = findCittyTopLevelCommandIndex(rawArgs, argsDef);
  return index >= 0 ? rawArgs[index] : undefined;
}

// ── Folded re-scanner #3: resolveHelpMigrateVersionArg (moved from cli.ts,
// where it was a private, unexported function) ──────────────────────────────

/**
 * Guard against citty consuming a global flag value as the `help migrate`
 * version positional (mirrors `resolveRememberContentArg` /
 * `wasFormatValueConsumedAsName` in the read/sources leaf modules).
 *
 * When the user runs `akm help migrate --format json` without a version
 * argument, citty may assign `"json"` to the `version` positional. This
 * detects that case and returns `undefined` so the caller surfaces the
 * "missing version" UsageError instead of treating a flag value as a version.
 */
export function resolveHelpMigrateVersionArg(version: string | undefined): string | undefined {
  if (version === undefined) return undefined;

  const invocation = getParsedInvocation();

  const parsedFormat = invocation.getFlagValue("--format");
  if (
    parsedFormat !== undefined &&
    version === parsedFormat &&
    wasHelpMigrateFlagValueConsumedAsVersion(version, parsedFormat, "--format")
  ) {
    return undefined;
  }

  const parsedDetail = invocation.getFlagValue("--detail");
  if (
    parsedDetail !== undefined &&
    version === parsedDetail &&
    wasHelpMigrateFlagValueConsumedAsVersion(version, parsedDetail, "--detail")
  ) {
    return undefined;
  }

  return version;
}

function wasHelpMigrateFlagValueConsumedAsVersion(
  version: string,
  flagValue: string,
  flagName: "--format" | "--detail",
): boolean {
  const argv = getParsedInvocation().userArgs;
  const helpIndex = argv.indexOf("help");
  const tokens = helpIndex >= 0 ? argv.slice(helpIndex + 1) : argv;
  const migrateIndex = tokens.indexOf("migrate");
  const relevant = migrateIndex >= 0 ? tokens.slice(migrateIndex + 1) : tokens;

  let flagIndex = -1;
  for (let i = 0; i < relevant.length; i += 1) {
    const token = relevant[i];
    if (token === flagName || token === `${flagName}=${flagValue}`) {
      flagIndex = i;
      break;
    }
  }

  if (flagIndex === -1) return false;
  if (relevant.slice(0, flagIndex).includes(version)) return false;
  return relevant[flagIndex] === flagName ? relevant[flagIndex + 1] === version : true;
}

/** `rawArgs` without the given flags and their values (`booleanFlags` take none); a `--` tail is kept as it is. */
export function withoutFlags(
  rawArgs: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[] = [],
): string[] {
  const kept: string[] = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i] as string;
    if (arg === "--") return [...kept, ...rawArgs.slice(i)];
    if (valueFlags.includes(arg)) i++;
    else if (!booleanFlags.includes(arg) && !valueFlags.some((flag) => arg.startsWith(`${flag}=`))) kept.push(arg);
  }
  return kept;
}
