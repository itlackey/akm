// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SessionLogHarness } from "../session-logs/types";
/**
 * Single registration point for every akm agent harness (#562, #1095).
 *
 * Each harness is a self-contained folder (`./<id>/index.ts`) exporting its
 * descriptor; the built-in agent profiles, command builders, setup choices and
 * the docs table all derive from the array below. The config schema's platform
 * enum needs only the names, which are in `./ids.ts`.
 *
 * Adding a harness: create `./<id>/index.ts`, add its class here and its id to
 * `./ids.ts`. Removing: delete all three. The compiler refuses one without the
 * other. This module must stay free of runtime `core/config` imports.
 */
import { AiderHarness } from "./aider";
import { AmazonqHarness } from "./amazonq";
import { ClaudeHarness } from "./claude";
import { CodexHarness } from "./codex";
import { CopilotHarness } from "./copilot";
import { GeminiHarness } from "./gemini";
import type { AkmHarness } from "./harness";
import type { VALID_HARNESS_IDS } from "./ids";
import { OpencodeHarness } from "./opencode";
import { OpenhandsHarness } from "./openhands";
import { PiHarness } from "./pi";
import type { HarnessPlugin } from "./plugin";

export type { AkmHarness } from "./harness";

type HarnessOfEach<Ids extends readonly string[]> = { readonly [I in keyof Ids]: AkmHarness & { id: Ids[I] } };

/** One harness for each id, in the order of the ids. */
const REGISTERED: HarnessOfEach<typeof VALID_HARNESS_IDS> = [
  new OpencodeHarness(),
  new ClaudeHarness(),
  new CodexHarness(),
  new CopilotHarness(),
  new PiHarness(),
  new GeminiHarness(),
  new AiderHarness(),
  new AmazonqHarness(),
  new OpenhandsHarness(),
];

/** The single registration point. */
export const HARNESS_REGISTRY: readonly AkmHarness[] = Object.freeze([...REGISTERED]);

/** Lookup by the one supported harness id. */
export const HARNESS_BY_ID: ReadonlyMap<string, AkmHarness> = new Map(HARNESS_REGISTRY.map((h) => [h.id, h]));

type SessionLogCapable = AkmHarness & { readonly sessionLogProvider: () => SessionLogHarness };

/** Harnesses that expose readable native session logs. */
export const SESSION_LOG_HARNESSES: readonly SessionLogCapable[] = HARNESS_REGISTRY.filter(
  (h): h is SessionLogCapable => h.sessionLogProvider !== undefined,
);

/** Every akm plugin a harness declares, in registry order. */
export const HARNESS_PLUGINS: readonly HarnessPlugin[] = HARNESS_REGISTRY.flatMap((h) => h.plugins ?? []);

/** A plugin's harness as a person names it, from the id `akm upgrade` reports. */
export const pluginLabel = (id: string): string => HARNESS_PLUGINS.find((plugin) => plugin.id === id)?.label ?? id;

/** Harness ids that can run a named native agent, so a harness may name a default `agent`. */
export const HARNESS_NATIVE_AGENT_IDS: ReadonlySet<string> = new Set(
  HARNESS_REGISTRY.filter((h) => h.nativeAgent).map((h) => h.id),
);

/**
 * Resolve an exact harness id to its descriptor, or `undefined` if unknown.
 */
export function getHarness(id: string): AkmHarness | undefined {
  return HARNESS_BY_ID.get(id);
}
