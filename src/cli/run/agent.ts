// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import type { ParsedArgs } from "citty";
import { loadConfig } from "../../core/config/config";
import { agentFailureCode, UsageError } from "../../core/errors";
import { akmAgentDispatch } from "../../execution/agent-dispatch";
import { parseNonNegativeIntFlag } from "../../execution/flag-values";
import { retryDispatch } from "../../execution/retry";
import { getExactStringArg, getStringArg, parsePositiveIntFlag, parseTimeoutFlags } from "../parse-args";
import { RETIRED_ENGINE_ARG, SELECTION_ARGS, selectionFromArgs } from "../selection";
import { failResult, GLOBAL_OUTPUT_ARGS, output } from "../shared";

// asset-io: user-input stdin
export function readPromptStdin(read: () => string = () => fs.readFileSync(0, "utf8")): string {
  return read();
}

export const AGENT_RUN_ARGS = {
  ...GLOBAL_OUTPUT_ARGS,
  "agent-ref": {
    type: "positional",
    description: "Agent asset ref (e.g. agents/code-reviewer)",
    required: false,
  },
  prompt: { type: "string", description: "Task prompt to pass to the agent" },
  "prompt-stdin": {
    type: "boolean",
    description: "Read the task prompt from stdin (mutually exclusive with --prompt)",
    default: false,
  },
  ...SELECTION_ARGS,
  ...RETIRED_ENGINE_ARG,
  model: {
    ...SELECTION_ARGS.model,
    description: `${SELECTION_ARGS.model.description}. Overrides the model specified in the agent asset.`,
  },
  timeout: {
    type: "string",
    description: "Timeout as a duration (30s, 2m) or milliseconds",
  },
  "timeout-ms": {
    type: "string",
    description: "Deprecated: use `--timeout`. Override the agent CLI timeout in milliseconds",
  },
  "max-retries": { type: "string", hidden: true, description: "Run again up to N times when the agent fails" },
  cwd: {
    type: "string",
    description: "Working directory for the spawned agent (defaults to the current directory)",
  },
} as const;

export async function executeAgent(args: ParsedArgs<typeof AGENT_RUN_ARGS>): Promise<void> {
  const timeoutMs = parseTimeoutFlags(args.timeout, parsePositiveIntFlag(args["timeout-ms"], "--timeout-ms"));

  const config = loadConfig();
  const agentConfig = config;

  // Preserve the selector; the common execution-source adapter resolves it.
  const agentRef = getStringArg(args, "agent-ref");

  const promptText = getExactStringArg(args, "prompt");
  const promptStdin = args["prompt-stdin"] === true;
  if (promptStdin && promptText !== undefined) {
    throw new UsageError("--prompt-stdin cannot be combined with --prompt.", "INVALID_FLAG_VALUE");
  }
  const cwd = getStringArg(args, "cwd");

  // The common invocation resolver loads a selected agent through its
  // owning bundle adapter. This CLI never re-reads/show-projects the file.
  const selection = selectionFromArgs(args);

  const stdinPrompt = promptStdin ? readPromptStdin() : undefined;

  const result = await retryDispatch(
    parseNonNegativeIntFlag(getExactStringArg(args, "max-retries"), "--max-retries") ?? 0,
    () =>
      akmAgentDispatch({
        prompt: stdinPrompt ?? promptText,
        ...(agentRef === undefined ? {} : { agentRef }),
        agentConfig,
        ...(Object.keys(selection).length === 0 ? {} : { selection }),
        ...(cwd ? { cwd } : {}),
        ...(timeoutMs !== undefined && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
      }),
  );

  output("agent-result", result);

  if (!result.ok) {
    // Set `process.exitCode` and return rather than calling
    // `process.exit(EXIT_GENERAL)`, which would skip pending
    // `finally`/cleanup up the call stack (including the dispatched agent
    // process' own bookkeeping). `output()` has already run above, so the
    // process can exit naturally once the event loop drains.
    failResult(agentFailureCode(result.reason));
    return;
  }
}
