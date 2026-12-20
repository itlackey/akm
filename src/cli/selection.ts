// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The three flags that say where one invocation runs and on which model:
 * `--connection NAME`, `--harness NAME` and `--model ALIAS|NAME`. Omitted
 * means the default; `--strategy` chooses which processes run, never where.
 *
 * `--engine NAME`, their predecessor, is still accepted (hidden from `--help`,
 * with one warning) on the commands that had it, so a scheduled command written
 * for 0.9 keeps running: it names a connection by that name, else a harness.
 */

import type { ArgsDef } from "citty";
import { warnOnce } from "../core/warn";
import { type ExecutionSelection, parseExecutionSelection } from "../execution/flag-values";
import { getStringArg } from "./parse-args";

export const SELECTION_ARGS = {
  connection: { type: "string", description: "Run on this connection, by name (default: the default connection)" },
  harness: { type: "string", description: "Run on this harness, by name or platform (default: the default harness)" },
  model: { type: "string", description: "Model alias (fast, balanced, reasoning) or exact name" },
} as const satisfies ArgsDef;

/** The retired `--engine`: parsed, left out of `--help` (`withoutHelpHiddenArgs`). Spread it where the flag existed. */
export const RETIRED_ENGINE_ARG = {
  engine: { type: "string", hidden: true, description: "Retired: use --connection or --harness." },
} as const;

export function selectionFromArgs(args: Record<string, unknown>): ExecutionSelection {
  const selection = parseExecutionSelection(args);
  const engine = getStringArg(args, "engine");
  if (engine === undefined) return selection;
  warnOnce(
    "retired-flag:--engine",
    "--engine is retired: use --connection or --harness. For now it names a connection by that name, else a harness.",
  );
  return { ...selection, engine };
}
