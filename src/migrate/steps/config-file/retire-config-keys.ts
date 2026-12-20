// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import defaultStrategy from "../../../assets/improve-strategies/default.json" with { type: "json" };
import type { AkmConfig } from "../../../core/config/config-types";
import { isPlainObject } from "../../../core/config/deep-merge";
import { REMOVED_IMPROVE_STRATEGY_NAMES } from "../../../core/config/engine-semantics";
import { LEARNING_KEYS, readLearningAliases } from "../../../core/config/learning-aliases";
import { type Dict, objectAt } from "./convert-engines-shared";

/** Move the aliases after inheritance and engine conversion so the file keeps the reader's precedence. */
export function moveLearningAliases(config: Dict): { keys: string[]; notes: string[] } {
  const keys: string[] = [];
  const notes: string[] = [];
  const { improve, experimental } = config;
  if (!isPlainObject(improve)) return { keys, notes };
  if (experimental !== undefined && !isPlainObject(experimental)) return { keys, notes };
  if (experimental?.learning !== undefined && !isPlainObject(experimental.learning)) return { keys, notes };

  // The legacy engine reader also hoists per-process judge settings into the folded improve shape.
  // Moving the combined result here keeps that reader's inheritance semantics.
  const folded = readLearningAliases(config, undefined, (dotted) => {
    notes.push(`improve.${dotted}: experimental.learning.${dotted} takes precedence.`);
  }).improve as Dict;
  for (const key of LEARNING_KEYS) {
    if (!Object.hasOwn(improve, key)) continue;
    objectAt(objectAt(config, "experimental"), "learning")[key] = folded[key];
    delete improve[key];
    keys.push(`improve.${key}`);
    notes.push(`improve.${key}: moved to experimental.learning.${key}.`);
  }
  if (keys.length > 0 && Object.keys(improve).length === 0) delete config.improve;
  return { keys, notes };
}

/** Remove unused fields from the validated write body and report the settings that still affect 0.10. */
export function dropRetiredConfigKeys(config: AkmConfig): { keys: string[]; notes: string[] } {
  const keys: string[] = [];
  const notes: string[] = [];
  const drop = (holder: Dict, key: string, where: string, reason: string): void => {
    delete holder[key];
    keys.push(where);
    notes.push(`${where}: ${reason}`);
  };
  const review = (where: string): void => {
    notes.push(`${where}: removed in 0.11 with no replacement. Kept for 0.10. Review and remove by hand.`);
  };

  if (Object.hasOwn(config, "setup")) drop(config, "setup", "setup", "dropped the unused section.");
  for (const [index, entry] of (config.registries ?? []).entries()) {
    if (Object.hasOwn(entry, "options")) {
      drop(entry, "options", `registries.${index}.options`, "dropped the unused registry options.");
    }
  }

  const { improve } = config;
  const strategies = config.experimental?.learning?.strategies ?? {};
  // The resolver refuses graph-refresh even if an old config defines it.
  if (Object.hasOwn(strategies, "graph-refresh")) {
    drop(
      strategies,
      "graph-refresh",
      "experimental.learning.strategies.graph-refresh",
      "dropped the retired strategy.",
    );
  }
  if (improve?.strategy !== undefined) {
    const name = improve.strategy;
    if (
      name === "graph-refresh" ||
      ((REMOVED_IMPROVE_STRATEGY_NAMES as readonly string[]).includes(name) && !Object.hasOwn(strategies, name))
    ) {
      delete improve.strategy;
      notes.push(
        `improve.strategy: "${name}" was removed in 0.10. The default strategy now applies. Choose "default" or "consolidate", or define your own strategy under experimental.learning.strategies.`,
      );
    }
  }
  if (improve?.stateGc?.collect === true) review("improve.stateGc.collect");
  if (improve?.stateGc?.collect === false) {
    drop(improve.stateGc, "collect", "improve.stateGc.collect", "dropped the default value (false).");
    if (Object.keys(improve.stateGc).length === 0) delete improve.stateGc;
    if (Object.keys(improve).length === 0) delete config.improve;
  }
  for (const [name, strategy] of Object.entries(strategies)) {
    const where = `experimental.learning.strategies.${name}`;
    const { reflect, consolidate, extract } = strategy.processes ?? {};
    if (strategy.limit !== undefined) {
      // All 0.10 strategies inherit the shipped default strategy, including when reflect is disabled.
      const explicit = reflect?.limit;
      const limit = explicit ?? defaultStrategy.processes.reflect.limit;
      const inherited = explicit === undefined ? "inherited " : "";
      drop(
        strategy,
        "limit",
        `${where}.limit`,
        `dropped ${strategy.limit} because ${inherited}processes.reflect.limit (${limit}) takes precedence.`,
      );
    }
    if (consolidate?.limit !== undefined) review(`${where}.processes.consolidate.limit`);
    const key = `${where}.processes.extract.minNewSessions`;
    if (extract?.minNewSessions === 0) {
      drop(extract, "minNewSessions", key, "dropped the default value (0).");
    } else if (extract?.minNewSessions !== undefined) {
      review(key);
    }
  }
  return { keys, notes };
}
