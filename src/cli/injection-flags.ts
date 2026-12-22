// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ArgsDef } from "citty";
import { getParsedInvocation, type ParsedInvocation, withoutFlags } from "../core/invocation";
import { type ResolvedInjections, resolveInjectionRefs } from "../execution/env/injection";

export const INJECTION_ARGS = {
  env: {
    type: "string",
    description: "Inject every variable of this env asset (`[bundle//]env/<name>`); repeatable",
  },
  secret: {
    type: "string",
    description: "Inject a secret's value as a variable: `<secret-ref>:<VAR>`; repeatable",
  },
} as const satisfies ArgsDef;

const INJECTION_FLAGS = ["--env", "--secret"];

/** Resolve the `--env` and `--secret` flags of `invocation` (this process's own by default). */
export function resolveInjections(invocation: ParsedInvocation = getParsedInvocation()): ResolvedInjections {
  return resolveInjectionRefs({
    env: invocation.getAllFlagValues("--env"),
    secret: invocation.getAllFlagValues("--secret"),
  });
}

/** `rawArgs` without the injection flags and their values; a `--` tail is kept as it is. */
export function withoutInjectionFlags(rawArgs: readonly string[]): string[] {
  return withoutFlags(rawArgs, INJECTION_FLAGS);
}
