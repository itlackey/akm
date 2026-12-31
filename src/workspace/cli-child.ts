// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { execFileChild } from "../core/children";
import { resetConfigCache } from "../core/config/config";
import type { AkmErrorKind } from "../core/errors";
import { redactUrlsInText } from "../core/redaction";
import { resolveAkmInvocation } from "../tasks/resolve-akm-bin";
import { CommandError } from "./action";
import { redactForUi } from "./redact";

/** The error kind behind each exit code of the CLI contract (`EXIT_CODES`, `src/cli/command.ts`). */
const KIND_BY_EXIT: Record<number, AkmErrorKind> = { 1: "not-found", 2: "usage", 75: "transient", 78: "config" };

/**
 * The child exited zero without the expected result. Not an `AkmError` (akm failed, not the request), but it keeps
 * its own code: the action may already have happened, so a client must reload rather than repeat it.
 */
export class InvalidCommandResponse extends Error {
  readonly code = "INVALID_COMMAND_RESPONSE";
  constructor() {
    super(
      "AKM returned an invalid action response. State may already have changed. Reload the view before retrying; do not automatically repeat the action.",
    );
  }
}

/**
 * The result a CLI child printed, without its envelope (`shape`, `schemaVersion`). Exit zero is not sufficient evidence
 * that the expected action returned a valid result. `report` keeps a result that says `ok: false`, what it found, and
 * the `schemaVersion`, which is the report's own.
 */
export function parseCommandResponse(stdout: string, expectedShape: string, report = false): Record<string, unknown> {
  try {
    const parsed = JSON.parse(stdout);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      parsed.shape !== expectedShape ||
      !Number.isInteger(parsed.schemaVersion) ||
      (parsed.ok === false && !report)
    )
      throw new Error("Invalid command envelope");
    const { shape: _shape, schemaVersion, ...result } = parsed;
    return redactForUi(report ? { schemaVersion, ...result } : result) as Record<string, unknown>;
  } catch {
    throw new InvalidCommandResponse();
  }
}

/** The output shape of a command where it is not the command's name: the `bundle` subcommands and `doctor`. */
function shapeOf([command, subcommand]: string[]): string {
  if (command === "doctor") return "health";
  if (command !== "bundle") return command!;
  return subcommand === "create" || subcommand === "rename" ? `bundle-${subcommand}` : subcommand!;
}

/**
 * Run the bundled CLI for bundle changes, indexing and the health checks. Network, git, index and disk work would
 * block the single-threaded host in process. `report` is for a command whose exit code says what it found, not whether
 * it ran: what it printed is its result. `timeout` is for one that must not hang.
 */
export async function runCli(
  args: string[],
  { report = false, signal, timeout }: { report?: boolean; signal?: AbortSignal | undefined; timeout?: number } = {},
): Promise<Record<string, unknown>> {
  const [bin, ...prefix] = resolveAkmInvocation().argv;
  // Options go before a `--` that ends them, so a positional name may begin with a dash.
  const end = args.indexOf("--");
  const argv = end === -1 ? [...args, "--format=json"] : [...args.slice(0, end), "--format=json", ...args.slice(end)];
  return new Promise((resolve, reject) => {
    const child = execFileChild(
      bin!,
      [...prefix, ...argv],
      {
        maxBuffer: 16 * 1024 * 1024,
        signal,
        ...(timeout ? { timeout } : {}),
      },
      (error, stdout, stderr) => {
        resetConfigCache();
        if (error && !(report && !error.killed && stdout.trim())) {
          const json = stderr.slice(stderr.lastIndexOf("\n{") + 1).trim();
          let detail: { error?: string; code?: string } = {};
          try {
            detail = JSON.parse(json);
          } catch {
            /* Keep the command's readable error. */
          }
          const message =
            timeout && error.killed && !signal?.aborted
              ? `akm ${args[0]} did not finish within ${timeout / 1000} seconds.`
              : (detail.error ?? (stderr.trim() || error.message));
          const kind = typeof error.code === "number" ? KIND_BY_EXIT[error.code] : undefined;
          // Exit 70, a signal or a failed spawn is akm failing, not the request: a plain Error.
          reject(
            kind
              ? new CommandError(message, detail.code ?? "COMMAND_FAILED", kind)
              : new Error(redactUrlsInText(message)),
          );
          return;
        }
        try {
          resolve(parseCommandResponse(stdout, shapeOf(args), report));
        } catch (error) {
          reject(error);
        }
      },
    );
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin?.end();
  });
}
