// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Where the engines of improve strategies, index passes and workflow gates went: the
 * `connection` / `harness` they name now, or the process they moved to; and where the `index` section's memory
 * inference settings went: `improve.processes.memoryInference`. See `convert-engines.ts`.
 */

import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../../core/common";
import { deepMergeConfig } from "../../../core/config/deep-merge";
import { type Conversion, type Dict, type EngineTarget, objectAt, str } from "./convert-engines-shared";

/** What a strategy's process, quality gate or judgment once said about where it runs and how. */
const EXECUTION_KEYS = ["connection", "harness", "model", "llm", "timeoutMs"] as const;

export type Retarget = (holder: unknown, where: string) => void;

/** Rewrite the `engine` of `holder` as the `connection` or `harness` it names now, unless the holder already says. */
export function retargeter(conversion: Conversion, target: (engine: string) => EngineTarget | undefined): Retarget {
  return (holder, where) => {
    if (!isRecord(holder) || !("engine" in holder)) return;
    conversion.changed = true;
    const engine = str(holder.engine);
    delete holder.engine;
    const found = engine === undefined ? undefined : target(engine);
    if (found === undefined) conversion.notes.push(`${where}: engine ${JSON.stringify(engine)} is not carried over.`);
    else for (const [key, value] of Object.entries(found)) holder[key] ??= value;
  };
}

/**
 * A strategy's `engine`, `model`, `llm` and `timeoutMs` are dropped (it says which processes run, not where), and
 * where its processes, quality gates and triage judgment said a process runs moves to `improve.processes.<name>` /
 * `improve.qualityGate`; the first strategy to say it wins.
 */
export function moveStrategyExecution(improve: Dict, conversion: Conversion, retarget: Retarget): void {
  if (!isRecord(improve.strategies)) return;
  const hoist = (holder: unknown, from: string, place: string, destination: () => Dict): void => {
    if (!isRecord(holder)) return;
    retarget(holder, `${from}.engine`);
    const found = EXECUTION_KEYS.filter((key) => key in holder);
    if (found.length === 0) return;
    conversion.changed = true;
    const into = destination();
    for (const key of found) {
      const value = holder[key];
      delete holder[key];
      const names = key === "connection" || key === "harness";
      const taken = names ? "connection" in into || "harness" in into : key in into;
      if (!taken) into[key] = value;
      else if (!isDeepStrictEqual(into[key], value))
        conversion.notes.push(`${from}.${key}: ${place} already says where this runs; the first choice is kept.`);
    }
  };
  const processEntry = (name: string) => () => objectAt(objectAt(improve, "processes"), name);
  for (const [strategyName, strategy] of Object.entries(improve.strategies)) {
    if (!isRecord(strategy)) continue;
    for (const key of ["engine", "model", "llm", "timeoutMs"]) {
      if (key in strategy) {
        delete strategy[key];
        conversion.changed = true;
        conversion.notes.push(
          `improve.strategies.${strategyName}.${key}: a strategy says which processes run, not where; it is dropped.`,
        );
      }
    }
    for (const [processName, process] of Object.entries(isRecord(strategy.processes) ? strategy.processes : {})) {
      const where = `improve.strategies.${strategyName}.processes.${processName}`;
      if (!isRecord(process)) continue;
      // Triage's judgment is the model call; in 0.9 its setting was the nearer one, so it is hoisted first and wins.
      hoist(process.judgment, `${where}.judgment`, "improve.processes.triage", processEntry("triage"));
      hoist(process, where, `improve.processes.${processName}`, processEntry(processName));
      hoist(process.qualityGate, `${where}.qualityGate`, "improve.qualityGate", () => objectAt(improve, "qualityGate"));
    }
  }
}

/** `defaults.improveStrategy`: `improve.strategy`. */
export function improveStrategyDefault(out: Dict, defaults: Dict, improve: unknown): void {
  if (defaults.improveStrategy === undefined) return;
  out.improve = { ...(isRecord(improve) ? improve : {}) };
  (out.improve as Dict).strategy ??= defaults.improveStrategy;
}

/**
 * `workflow.judgeEngine`, else `defaults.engine`, is where 0.9 ran a gate's judge. It is model work now and runs where
 * model work does, `judge`: the default connection, else the default harness. `workflow.judgeEngine` is dropped, and
 * a note says whether the judge moves.
 */
export function dropJudgeEngine(
  out: Dict,
  conversion: Conversion,
  target: (engine: string) => EngineTarget | undefined,
  defaultEngine: string | undefined,
  judge: EngineTarget | undefined,
): void {
  const workflow = out.workflow;
  const named = isRecord(workflow) && "judgeEngine" in workflow;
  const engine = named ? str(workflow.judgeEngine) : defaultEngine;
  if (named) {
    delete workflow.judgeEngine;
    conversion.changed = true;
  }
  const became = engine === undefined ? undefined : target(engine);
  const stays = became !== undefined && judge !== undefined && isDeepStrictEqual(became, judge);
  const kind = judge === undefined ? undefined : "connection" in judge ? "connection" : "harness";
  if (named) {
    conversion.notes.push(
      stays
        ? `workflow.judgeEngine: "${engine}" is the default ${kind}, where a gate's judge runs now; the setting is dropped.`
        : `workflow.judgeEngine${engine === undefined ? "" : ` "${engine}"`}: dropped. A gate's judge runs on the default connection, else the default harness, so a judge that ran on another engine has moved; to keep it, make that engine the default.`,
    );
  } else if (became !== undefined && judge !== undefined && !stays) {
    conversion.notes.push(
      `workflow: with no workflow.judgeEngine, a gate's judge ran on the default engine "${engine}"; it is model work now and runs on the default ${kind}, "${"connection" in judge ? judge.connection : judge.harness}".`,
    );
  }
}

/**
 * `index.defaults.*` and `index.<pass>.engine`: `index.*` and `connection` or `harness`; then the section's memory
 * inference settings move to `improve.processes.memoryInference`.
 */
export function convertIndexEngines(out: Dict, conversion: Conversion, retarget: Retarget): void {
  const index = out.index;
  if (!isRecord(index)) return;
  const indexDefaults = index.defaults;
  delete index.defaults;
  if (isRecord(indexDefaults)) {
    conversion.changed = true;
    retarget(indexDefaults, "index.defaults.engine");
    for (const key of ["connection", "harness", "model", "timeoutMs", "llm"])
      if (indexDefaults[key] !== undefined) index[key] ??= indexDefaults[key];
  }
  for (const [pass, value] of Object.entries(index)) if (pass !== "connection") retarget(value, `index.${pass}.engine`);
  if (carryIndexMemorySettings(out, conversion.notes)) conversion.changed = true;
}

/**
 * `index`'s memory inference settings (`connection` or `harness`, `model`, `timeoutMs`, `llm`; `index.memory`'s own
 * over the section's) move to `improve.processes.memoryInference`, which keeps what it already says, and
 * `improve.connection` / `improve.harness` keep where it runs; a differing value left behind gets a note. Returns
 * whether it changed `out`.
 */
export function carryIndexMemorySettings(out: Dict, notes: string[]): boolean {
  const index = out.index;
  if (!isRecord(index)) return false;
  if (out.improve !== undefined && !isRecord(out.improve)) return false;
  const memory: Dict = isRecord(index.memory) ? index.memory : {};
  const pick = (key: string): { value: unknown; src: string } | undefined =>
    memory[key] !== undefined
      ? { value: memory[key], src: `index.memory.${key}` }
      : index[key] !== undefined
        ? { value: index[key], src: `index.${key}` }
        : undefined;
  const whereKey = ["connection", "harness"].find((key) => memory[key] !== undefined);
  const whereHolder = whereKey === undefined ? index : memory;
  const whereName = whereKey ?? ["connection", "harness"].find((key) => index[key] !== undefined);
  const where =
    whereName === undefined
      ? undefined
      : {
          key: whereName,
          value: whereHolder[whereName],
          src: `${whereHolder === memory ? "index.memory" : "index"}.${whereName}`,
        };
  const model = pick("model");
  const timeoutMs = pick("timeoutMs");
  const llm = isRecord(index.llm) || isRecord(memory.llm);
  if (where === undefined && model === undefined && timeoutMs === undefined && !llm) return false;

  const improve = objectAt(out, "improve");
  const destination = objectAt(objectAt(improve, "processes"), "memoryInference");
  const into = "improve.processes.memoryInference";
  if (where !== undefined) {
    const placeKey = ["connection", "harness"].find((key) => key in destination);
    const improveKey = ["connection", "harness"].find((key) => key in improve);
    const place =
      placeKey !== undefined
        ? { key: placeKey, holder: destination, name: `${into}.${placeKey}` }
        : improveKey !== undefined
          ? { key: improveKey, holder: improve, name: `improve.${improveKey}` }
          : undefined;
    if (place === undefined) destination[where.key] = where.value;
    else if (place.key !== where.key || !isDeepStrictEqual(place.holder[place.key], where.value))
      notes.push(`${where.src}: ${place.name} already says where memory inference runs; that setting is kept.`);
  }
  for (const [key, found] of [
    ["model", model],
    ["timeoutMs", timeoutMs],
  ] as const) {
    if (found === undefined) continue;
    if (!(key in destination)) destination[key] = found.value;
    else if (!isDeepStrictEqual(destination[key], found.value))
      notes.push(`${found.src}: ${into}.${key} is already set; that setting is kept.`);
  }
  if (llm) {
    const own: Dict = isRecord(memory.llm) ? memory.llm : {};
    const effective = deepMergeConfig(isRecord(index.llm) ? index.llm : {}, own);
    if (isRecord(destination.llm)) {
      for (const key of Object.keys(effective))
        if (key in destination.llm && !isDeepStrictEqual(destination.llm[key], effective[key]))
          notes.push(
            `${key in own ? "index.memory" : "index"}.llm.${key}: ${into}.llm.${key} is already set; that setting is kept.`,
          );
      destination.llm = deepMergeConfig(effective, destination.llm);
    } else destination.llm = effective;
  }
  for (const holder of [index, memory])
    for (const key of ["connection", "harness", "model", "timeoutMs", "llm"]) delete holder[key];
  if (isRecord(index.memory) && Object.keys(index.memory).length === 0) delete index.memory;
  if (Object.keys(index).length === 0) delete out.index;
  return true;
}
