// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { stringify as yamlStringify } from "yaml";
import type { OutputFormat, OutputMode } from "./context";
import { renderGenericMarkdown, renderGenericText } from "./generic-render";
import { getMdRendererHandler } from "./render-registry";
import { shapeForCommand } from "./shapes";
import { formatPlain } from "./text";

/** An output mode with a single-document format (everything but `jsonl`, a line-streaming protocol). */
type DocumentOutputMode = Pick<OutputMode, "detail" | "shape"> & { format: Exclude<OutputFormat, "jsonl"> };

/**
 * Shape and render a command result into the document `output()` delivers.
 * Pure: reads no process-level output mode and writes nothing, so in-process
 * callers (`src/api.ts`) get text byte-identical to the CLI's stdout from an
 * explicit `mode`.
 */
export function renderOutput(command: string, result: unknown, mode: DocumentOutputMode): string {
  const shaped = shapeForCommand(command, result, mode.detail, mode.shape);
  switch (mode.format) {
    case "json":
      return JSON.stringify(shaped, null, 2);
    case "yaml":
      return yamlStringify(shaped);
    case "text":
      // D7 — registry first, generic rendering of the shaped envelope second.
      // A command with no registered text formatter gets generic text, never JSON
      // under `--format text`. `renderGenericText` renders flat
      // `key=value` text matching the house style of registered formatters
      // like `config list`; it is a DISTINCT function from
      // `renderGenericMarkdown` (see src/output/generic-render.ts).
      return formatPlain(command, shaped, mode.detail) ?? renderGenericText(command, shaped);
    case "md":
      // D7 — registry first, generic rendering second; no command emits JSON
      // under `--format md`.
      return getMdRendererHandler(command)?.(shaped, mode.detail) ?? renderGenericMarkdown(command, shaped);
  }
}
