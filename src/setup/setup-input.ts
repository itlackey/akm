// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What a setup input (`akm setup --config-json`, `--from`) may contain: parsed, its `index` memory inference settings
 * moved to `improve.processes.memoryInference`, and every key the schema does not know dropped.
 */

import type { AkmConfig } from "../core/config/config";
import { listTopLevelConfigKeys } from "../core/config/config-schema";
import { isPlainObject } from "../core/config/deep-merge";
import { ConfigError, UsageError } from "../core/errors";
import { warn } from "../core/warn";
import { carryIndexMemorySettings } from "../migrate/steps/config-file/convert-engine-references";

/**
 * The setup input as config: the JSON parsed (it must be an object), its `index` memory inference settings moved to
 * `improve.processes.memoryInference`, and each key the schema does not know dropped with a warning. A malformed
 * input, or one that sets `stashDir`, `sources` or `installed`, throws.
 */
export function readSetupInput(configJson: string): Partial<AkmConfig> {
  // Phase 1: Parse JSON
  let parsed: unknown;
  try {
    parsed = JSON.parse(configJson);
  } catch (e) {
    throw new UsageError(`Invalid JSON in the setup config: ${(e as Error).message}`, "INVALID_FLAG_VALUE");
  }
  if (!isPlainObject(parsed)) {
    throw new ConfigError("Setup config must contain a top-level object.", "INVALID_CONFIG_FILE");
  }
  const incoming = parsed as Partial<AkmConfig>;
  const carried: string[] = [];
  carryIndexMemorySettings(incoming as Record<string, unknown>, carried);
  for (const note of carried) warn(`[akm setup] ${note}`);

  // Phase 2: Validate — only allow safe top-level keys
  for (const key of ["stashDir", "sources", "installed"] as const) {
    if (key in incoming) {
      throw new ConfigError(
        `${key} is not supported by the current config schema; configure bundles/defaultBundle instead.`,
        "INVALID_CONFIG_FILE",
      );
    }
  }
  // Derived from AkmConfigShape (via `listTopLevelConfigKeys`) rather than a
  // hand-copied set: a hand-copied allowlist silently fell out of sync as the
  // schema grew, (`search`, `feedback`, `archiveRetentionDays`,
  // `workflow`, and `experimental` were all valid schema keys that this list
  // forgot, each dropped with only a warning while the command exited 0).
  // Every key the schema recognizes is a legitimate thing to set via
  // `--from`; there is no key a user can set here that they
  // couldn't set by hand-editing config.json and letting `akm config set`
  // validate it. Keys that remain genuinely retired (`profiles`, `llm`,
  // `agent`, `features`, `stashes`, `bindings`, `writable`) are not part of
  // the schema shape, so they still fall into the warn-and-drop branch below, as
  // does whatever `index` holds once its memory inference settings have moved to
  // `improve.processes.memoryInference`;
  // `stashDir`/`sources`/`installed` get the more specific migration error above.
  const ALLOWED_KEYS = new Set(listTopLevelConfigKeys());
  for (const key of Object.keys(incoming)) {
    if (!ALLOWED_KEYS.has(key)) {
      warn(`[akm setup] Ignoring unknown or restricted config key: "${key}"`);
      delete (incoming as Record<string, unknown>)[key];
    }
  }
  return incoming;
}
