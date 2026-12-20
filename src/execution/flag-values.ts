// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { asNonEmptyString } from "../core/common";
import { UsageError } from "../core/errors";
import { timeoutMilliseconds } from "../core/time";
import { EXECUTION_MAX_TIMEOUT_MS } from "./limits";
import type { ConfiguredExecutionSettings } from "./source";

/**
 * Parse a `--max-retries`-style flag value into a whole number, 0 or more, as `max-retries:` is read in a task file.
 * Returns `undefined` when the flag was not supplied.
 */
export function parseNonNegativeIntFlag(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
    throw new UsageError(
      `Invalid ${flagName} value: "${raw}". Must be a whole number, 0 or more.`,
      "INVALID_FLAG_VALUE",
    );
  }
  return Number(trimmed);
}

/** Parse one `--timeout` value to positive milliseconds, or throw a usage error. */
export function parseTimeoutValue(raw: string, flagName = "--timeout"): number {
  const parsed = timeoutMilliseconds(raw);
  if (parsed === null || parsed <= 0) {
    throw new UsageError(
      `Invalid ${flagName} value: "${raw}". Expected a positive number: bare N is milliseconds, or N with ms, s, m, h or d (30s, 2m, 1h, 7d).`,
      "INVALID_FLAG_VALUE",
    );
  }
  if (parsed > EXECUTION_MAX_TIMEOUT_MS) {
    throw new UsageError(
      `Invalid ${flagName} value: "${raw}". A timeout is at most ${EXECUTION_MAX_TIMEOUT_MS} milliseconds (24 days).`,
      "INVALID_FLAG_VALUE",
    );
  }
  return parsed;
}

export type ExecutionSelection = Pick<ConfiguredExecutionSettings, "connection" | "harness" | "model" | "engine">;

/** Read the execution target and model shared by task options and CLI arguments. */
export function parseExecutionSelection(raw: Record<string, unknown>): Omit<ExecutionSelection, "engine"> {
  const connection = asNonEmptyString(raw.connection);
  const harness = asNonEmptyString(raw.harness);
  if (connection !== undefined && harness !== undefined) {
    throw new UsageError("--connection and --harness are mutually exclusive. Pick one.", "INVALID_FLAG_VALUE");
  }
  const model = asNonEmptyString(raw.model);
  return {
    ...(connection !== undefined ? { connection } : {}),
    ...(harness !== undefined ? { harness } : {}),
    ...(model !== undefined ? { model } : {}),
  };
}
