// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What a command module needs from the CLI: the definitions of `./command`, and `output()`, which renders its result.
 */

import type { NotFoundErrorCode } from "../core/errors";
import { parseAllFlagValues } from "../core/invocation";
import { getOutputMode, type OutputMode } from "../output/context";
import { renderOutput } from "../output/render-output";
import { shapeForCommand } from "../output/shapes";
import { deliverRendered } from "../output/stdout";
import { outputJsonl } from "../output/text";
import { EXIT_CODES } from "./command";
import { setUsageErrorCode } from "./usage-kinds";

export {
  defineGroupCommand,
  defineJsonCommand,
  deprecatedMount,
  EXIT_CODES,
  emitJsonError,
  failResult,
  GLOBAL_OUTPUT_ARGS,
  type JsonCommandDef,
  reportChildExit,
  runWithJsonErrors,
  withoutHelpHiddenArgs,
} from "./command";
export { parseAllFlagValues };

/**
 * Render a command result according to the active output mode
 * (json/jsonl/yaml/text/md). When `--output <path>` is set, the rendered
 * document is written to that file instead of stdout (jsonl excepted — it is
 * a line-streaming protocol and always goes to stdout).
 */
/**
 * Emit a result whose success is graded by an exit code. `ok` on the envelope
 * and `process.exitCode` are set from the same value here, so the two cannot
 * disagree (#918); `exitCode` undefined or 0 means success. A failure records
 * `code`, why it failed, for the usage report.
 */
export function outputWithExitCode(
  command: string,
  result: object,
  exitCode: number | undefined,
  code?: NotFoundErrorCode,
): void {
  const failed = exitCode !== undefined && exitCode !== EXIT_CODES.SUCCESS;
  output(command, { ...result, ok: !failed });
  if (!failed) return;
  process.exitCode = exitCode;
  setUsageErrorCode(code);
}

export function output(command: string, result: unknown): void {
  const mode: OutputMode = getOutputMode();
  const { format } = mode;
  if (format === "jsonl") {
    outputJsonl(command, shapeForCommand(command, result, mode.detail, mode.shape));
    return;
  }
  deliverRendered(renderOutput(command, result, { ...mode, format }), mode.outputPath);
}

// parseAllFlagValues moved to ./invocation (argv normalization); re-exported above so every existing importer of this module is
// unaffected.
