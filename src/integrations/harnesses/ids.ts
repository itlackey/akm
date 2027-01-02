// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What reading the config needs of the harnesses akm knows, which every command does: their ids and their models. The
 * registry (`./index.ts`) is the rest, and loads what runs and reads each harness.
 */

/** In the order of the committed JSON-schema enum. The registry compiles only if it holds exactly these, in this order. */
export const VALID_HARNESS_IDS = Object.freeze([
  "opencode",
  "claude",
  "codex",
  "copilot",
  "pi",
  "gemini",
  "aider",
  "amazonq",
  "openhands",
] as const);

/** Union of valid harness ids. */
export type HarnessId = (typeof VALID_HARNESS_IDS)[number];

/** The aliases each harness's own models answer to, which a `harnesses.<name>.models` entry overrides. */
export const SHIPPED_HARNESS_MODELS: Readonly<Partial<Record<HarnessId, Readonly<Record<string, string>>>>> = {
  // Claude Code's own names for its current models: `claude --model` and its subagent tool both take them, and the
  // tool takes no dated ID.
  claude: {
    fast: "haiku",
    balanced: "sonnet",
    reasoning: "opus",
  },
  // The catalog `codex debug models --bundled` prints (codex-cli 0.159.3): luna is its "fast and affordable" model,
  // 6.1-sol its "latest workhorse", astra its "frontier" one.
  codex: {
    fast: "gpt-6-luna",
    balanced: "gpt-6.1-sol",
    reasoning: "gpt-6-astra",
  },
};
