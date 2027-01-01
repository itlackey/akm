// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The models the user's OpenCode resolves, as OpenCode itself reports them: `opencode debug config` prints the
 * resolved config as JSON, so akm never repeats OpenCode's own merge of its config files and variables. `small_model`
 * ("Small model to use for tasks like title generation") answers `fast`; `model`, the one OpenCode runs by default,
 * answers `balanced` and `reasoning`, so agent work stays on it.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { toErrorMessage } from "../../../core/common";
import { READ_TIMEOUT_MS, runCommand } from "../plugin";
import { resolveOpencodeBin } from "./version";

/** The aliases OpenCode's config answers, and why any is missing. */
export function readOpenCodeModels(): { models: Record<string, string>; missing?: string } {
  // From a temp dir, so no project's opencode.json is read: setup's choice is for every project.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "akm-opencode-config-"));
  try {
    const result = runCommand(resolveOpencodeBin(), ["debug", "config"], READ_TIMEOUT_MS, { cwd: workDir });
    // OpenCode colours its errors and prints the config it could not parse under the first line.
    if (!result.ok) return { models: {}, missing: stripVTControlCharacters(result.error).split("\n")[0]?.trim() ?? "" };
    let config: { small_model?: unknown; model?: unknown } | null;
    try {
      config = JSON.parse(result.stdout);
    } catch (error) {
      return { models: {}, missing: `\`opencode debug config\` printed no JSON: ${toErrorMessage(error)}` };
    }
    const named = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    const small = named(config?.small_model);
    const main = named(config?.model);
    const models: Record<string, string> = {
      ...(small ? { fast: small } : {}),
      ...(main ? { balanced: main, reasoning: main } : {}),
    };
    const unset = [
      small
        ? undefined
        : "no small_model, so akm's model calls run on OpenCode's default model (set `small_model` to choose one)",
      main ? undefined : "no model, so akm's agent work runs on OpenCode's default (set `model` to choose one)",
    ].filter(Boolean);
    return unset.length ? { models, missing: `OpenCode's config sets ${unset.join("; and ")}` } : { models };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
