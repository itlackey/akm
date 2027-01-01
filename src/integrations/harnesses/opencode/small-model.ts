// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `small_model` the user's OpenCode resolves ("Small model to use for tasks like title generation in the format
 * of provider/model"), as OpenCode itself reports it: `opencode debug config` prints the resolved config as JSON, so
 * akm never repeats OpenCode's own merge of its config files and variables.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toErrorMessage } from "../../../core/common";
import { READ_TIMEOUT_MS, runCommand } from "../plugin";
import { resolveOpencodeBin } from "./version";

/** `model` when OpenCode names one; otherwise why akm has none. */
export function readOpenCodeSmallModel(): { model: string } | { reason: string } {
  // From a temp dir, so no project's opencode.json is read: setup's choice is for every project.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "akm-opencode-config-"));
  try {
    const result = runCommand(resolveOpencodeBin(), ["debug", "config"], READ_TIMEOUT_MS, { cwd: workDir });
    if (!result.ok) return { reason: result.error };
    let config: unknown;
    try {
      config = JSON.parse(result.stdout);
    } catch (error) {
      return { reason: `\`opencode debug config\` printed no JSON: ${toErrorMessage(error)}` };
    }
    const model = (config as { small_model?: unknown } | null)?.small_model;
    return typeof model === "string" && model.trim()
      ? { model: model.trim() }
      : { reason: "OpenCode's config sets no small_model" };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
