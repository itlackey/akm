// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Normalize argv once at the entry point so consumers agree on AKM's own flags
 * and the tokens passed through to a child. Programmatic callers can construct
 * a separate invocation without changing the process-wide one.
 */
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

/** Collect repeatable flags before the argument boundary. */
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
