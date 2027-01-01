// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Shared time and date utilities.
 *
 * Centralises parsing of user-facing `--since` values so that all consumers
 * interpret the same set of formats (ISO-8601, epoch ms, plain date strings)
 * consistently without private re-implementations drifting apart.
 */

import { UsageError } from "./errors";

// ── Duration-shorthand parsing ───────────────────────────────────────────────

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A month is approximated as 30 days — this shorthand is not calendar-exact. */
const MONTH_MS = 30 * DAY_MS;

/**
 * Canonical duration-shorthand unit map shared by every `--since` / `--expires`
 * / `--window-compare` consumer.
 *
 * The grammar is intentionally uniform across the whole CLI:
 *   - `m` = MINUTES, `M` = MONTHS (30-day approximation)
 *   - `h` = hours, `d` = days
 *
 * Matching is CASE-SENSITIVE (see {@link parseDuration}), which is what lets
 * `m` and `M` mean different things. Every duration flag uses the conventional
 * `m`=minutes, with `M` reserved for months.
 */
export const DURATION_UNITS: Readonly<Record<string, number>> = {
  m: MINUTE_MS,
  M: MONTH_MS,
  h: HOUR_MS,
  d: DAY_MS,
};

/**
 * Parse a compact duration shorthand (e.g. `"30d"`, `"12h"`, `"5m"`, `"3M"`)
 * into a number of milliseconds using an explicit `units` map (default
 * {@link DURATION_UNITS}), or return `null` when the input does not match
 * `<digits><letter>` or the unit is not in the map.
 *
 * Matching is CASE-SENSITIVE against the map keys, so `m` (minutes) and `M`
 * (months) are distinct — do NOT lower-case the spec before calling, or the
 * two collapse. Amount is parsed with base-10 `parseInt`; `null` is returned
 * rather than throwing so each caller keeps its own error/fallback policy.
 */
export function parseDuration(spec: string, units: Readonly<Record<string, number>> = DURATION_UNITS): number | null {
  const match = spec.trim().match(/^(\d+)([a-zA-Z])$/);
  if (!match) return null;
  const amount = Number.parseInt(match[1] ?? "", 10);
  if (!Number.isFinite(amount)) return null;
  const multiplier = units[match[2] ?? ""];
  if (multiplier === undefined) return null;
  return amount * multiplier;
}

// ── Calendar days ────────────────────────────────────────────────────────────

/**
 * The `YYYY-MM-DD` day a date value starts with (`2026-06-18`, or an ISO
 * timestamp such as `2026-06-18T10:30:00Z`), or `undefined` when it does not
 * start with a real calendar day. Search dates compare by day.
 */
export function isoDay(value: string): string | undefined {
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(value.trim())?.[1];
  if (!day) return undefined;
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : undefined;
}

// ── Since-flag parsing ───────────────────────────────────────────────────────

/** The date a `--since` value names; an invalid Date when it names none. */
function sinceDate(value: string): Date {
  // Not lower-cased: case distinguishes `m` (minutes) from `M` (months).
  const durationMs = parseDuration(value);
  if (durationMs !== null) return new Date(Date.now() - durationMs);
  // Pure-digit input → epoch milliseconds
  if (/^\d+$/.test(value)) return new Date(Number.parseInt(value, 10));
  return new Date(value);
}

/**
 * Parse a user-supplied `--since` value and return an ISO-8601 timestamp
 * string (e.g. `"2026-01-15T10:30:00.000Z"`).
 *
 * Accepted input formats:
 *   - A duration back from now ({@link DURATION_UNITS}): `"24h"`, `"7d"`
 *   - ISO-8601 timestamp (preferred): `"2026-04-01T00:00:00Z"`
 *   - Plain date: `"2026-04-01"` (interpreted as start-of-day UTC)
 *   - Epoch milliseconds (pure digit string): `"1744329600000"`
 *   - Any other value parseable by `new Date()`
 *
 * Callers that need a different wire format (e.g. SQLite `"YYYY-MM-DD HH:MM:SS"`)
 * should convert the returned ISO string themselves.
 *
 * @throws {UsageError} when `since` is empty or cannot be parsed as a date.
 */
export function parseSinceToIso(since: string): string {
  const trimmed = since.trim();
  if (!trimmed) {
    throw new UsageError("--since cannot be empty.", "INVALID_FLAG_VALUE");
  }
  const parsed = sinceDate(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new UsageError(
      `Invalid --since value: ${since}. Expected ISO timestamp (e.g. 2026-04-01T00:00:00Z), a date (YYYY-MM-DD), epoch ms, or a duration such as 24h or 7d.`,
      "INVALID_FLAG_VALUE",
    );
  }
  return parsed.toISOString();
}

/**
 * The one timeout grammar, for `--timeout` flags and asset `timeout:` fields: bare N
 * is milliseconds, or N with `ms`, `s`, `m`, `h` or `d`. `--since`/`--expires` use the
 * shared duration grammar, {@link parseDuration}.
 */
const TIMEOUT_UNITS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** A timeout in the `--timeout` grammar as milliseconds, or null when it is not in the grammar. Zero is read as zero. */
export function timeoutMilliseconds(raw: string): number | null {
  const match = /^(\d+)(ms|s|m|h|d)?$/.exec(raw.trim());
  if (!match) return null;
  const milliseconds = Number(match[1]) * (TIMEOUT_UNITS[match[2] ?? "ms"] as number);
  return Number.isSafeInteger(milliseconds) ? milliseconds : null;
}
