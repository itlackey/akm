// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Asset } from "../core/assets/read";
import { AkmError } from "../core/errors";

/** What `akm run <ref>` resolved to. `refIndex` is the ref's position in the tokens after `run`. */
export type RunTarget =
  | { kind: "script"; refIndex: number; ref: string; file: string; asset: Asset }
  | { kind: "asset"; refIndex: number; ref: string; type: string; target: string; file: string; asset: Asset }
  | { kind: "run-id"; refIndex: number; ref: string; target: string }
  | { kind: "scheduled"; refIndex: number; ref: string }
  | { kind: "error"; refIndex: number; error: unknown };

let runTarget: RunTarget | undefined;

/** Keep the target resolved at startup for the `run` command to read; `undefined` for any other command. */
export function setRunTarget(target: RunTarget | undefined): void {
  runTarget = target;
}

export function getRunTarget(): RunTarget | undefined {
  return runTarget;
}

/**
 * Whether the target resolved at startup is a scheduler row's start (`<ref> --scheduled`) whose ref could not be
 * resolved. The scheduler starts only tasks, and `task run` records such a start's failure (an unreadable config, a
 * task that is gone), so the start goes to it, and startup does not read the config first.
 */
export function isUnresolvedScheduledRun(): boolean {
  return runTarget?.kind === "scheduled";
}

/**
 * Where the script's own tokens start in the tokens after `run`, or `undefined` when every token is akm's. A
 * script's tail is never akm's. A ref that is malformed or matches nothing is no script, so its tail stays akm's
 * (`--help` prints help); any other failure (an unreadable config, say) leaves it unknown whether the tail is a
 * script's, so akm leaves it alone and reports the failure.
 */
export function runPassthroughFrom(target: RunTarget): number | undefined {
  if (target.kind === "script") return target.refIndex + 1;
  if (target.kind !== "error" || target.refIndex < 0) return undefined;
  const refIsNotRunnable = target.error instanceof AkmError && ["usage", "not-found"].includes(target.error.kind);
  return refIsNotRunnable ? undefined : target.refIndex + 1;
}
