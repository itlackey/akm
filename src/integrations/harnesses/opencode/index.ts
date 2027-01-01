// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The OpenCode harness (#564, #1244): the user's own OpenCode, enabled like the
 * Claude and Codex CLIs. One entry, one lowerer (the persona goes in the prompt;
 * inference is the user's config's to set, and says so), one transport for both
 * majors: its CLI, `opencode run` with the prompt on stdin (./agent-builder.ts).
 * The user's OpenCode owns its config, logins and sessions.
 *
 * Per-harness barrel that gathers the OpenCode integration surfaces:
 *   - session-log reader     → ./session-log.ts   (OpenCodeProvider)
 *   - agent command builder  → ./agent-builder.ts (opencodeBuilder)
 *
 * It also defines {@link OpencodeHarness}, the {@link AkmHarness} descriptor
 * that `HARNESS_REGISTRY` registers.
 *
 * id normalization: OpenCode's canonical id (`'opencode'`) is also its runtime
 * identity and session-log provider name — there is no historical split (unlike
 * Claude Code's 'claude' vs 'claude'), so no alias bridge is needed.
 */

import type { SessionLogHarness } from "../../session-logs/types";
import type { AkmHarness } from "../harness";
import { opencodeBuilder } from "./agent-builder";
import { openCodePlugins, openCodeSmallModel } from "./plugin";
import { OpenCodeProvider } from "./session-log";
import { OPENCODE_BIN } from "./version";

export { opencodeBuilder } from "./agent-builder";
export { OpenCodeProvider } from "./session-log";

/**
 * OpenCode.
 *
 * Canonical id is `'opencode'`; it has no distinct runtime identity or alias.
 */
export class OpencodeHarness implements AkmHarness {
  readonly id = "opencode" as const;
  readonly displayName = "OpenCode";
  // Home-relative config dir scanned by `akm setup` (#567). OpenCode has a
  // session-log provider, so offering it as a stash source is functional.
  readonly setupDetectionDir = ".config/opencode";
  readonly build = opencodeBuilder.build;
  readonly profile = { bin: OPENCODE_BIN, args: [] };
  /**
   * OpenCode's models depend on the provider, so akm ships none: its fast calls take the user's own `small_model`
   * when their OpenCode config sets one, read each time so a change there applies. Everything else runs on
   * OpenCode's own default model.
   */
  get models(): Readonly<Record<string, string>> | undefined {
    const small = openCodeSmallModel();
    return small ? { fast: small } : undefined;
  }
  // ── Workflow-engine descriptor ────────────
  // Session-id env marker for run attribution.
  readonly identityEnv = ["OPENCODE_SESSION_ID"] as const;
  readonly sessionLogProvider = (): SessionLogHarness => new OpenCodeProvider();
  readonly plugins = openCodePlugins;
  readonly systemPrompt = false;
  readonly nativeAgent = true;
  // Model work has its tools limited to reading and searching on both majors: the CLI takes an agent defined inline
  // for the run (./agent-builder.ts).
  readonly confinable = true;
}
