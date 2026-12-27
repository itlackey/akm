// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** First-run setup for a host: what this computer offers, the library, and the agent programs akm may use. */

import path from "node:path";
import { importTaskFile } from "../commands/sources/import-task";
import { akmInit } from "../commands/sources/init";
import { defaultConnection, loadConfig, primaryBundlePath, resetConfigCache } from "../core/config/config";
import { STANDARD_ALIASES } from "../core/config/model-aliases";
import { sameEndpoint } from "../core/endpoint-url";
import { ConfigError, UsageError } from "../core/errors";
import { expandHome, getDefaultStashDir } from "../core/paths";
import { warn, warnOnce } from "../core/warn";
import { detectEnvironment } from "../setup/detect";
import { learningStatus, setLearning } from "../setup/learning";
import { indexConfiguredLibrary, runSetupWithDefaults } from "../setup/setup";
import { parseSetupFlags } from "../setup/setup-flags";
import { describeRuns, runsReadOnly, unrestrictedModelWorkNote } from "../setup/summary";
import { listEmbeddedTasks } from "../tasks/embedded";
import { runAction } from "./action";
import { change } from "./config";
import { preserveUnrelatedConfig } from "./readers";
import * as tasks from "./tasks";

export type Detected = Awaited<ReturnType<typeof detect>>;

const APPLY_FIELDS = ["dir", "harness", "learning", "connection"];
/** The scheduled task that runs `akm improve`: akm's background learning. */
const LEARNING_TASK = "improve";

/**
 * What setup could use here, read from the file system, PATH and the config only: nothing is contacted and nothing is
 * written. `stashDir` is where the library is, or would be created; `harnesses` are the agent programs found on PATH
 * that akm can run work on, each with what its model calls could do (`modelWorkReadOnly`, and `modelWorkNote` in akm's own words);
 * `enabled` are the platforms the config already has; `modelCalls` is where akm's own model calls (improve, judging, extraction) run, as
 * `akm setup` says it, with the platform when they run on a harness; `connection` is the connection that takes them
 * when no agent does. `learning` is background learning: `on` is the host-wide switch alone (`improve.enabled`, not
 * whether anything is set up to run), `harness` the platform improve runs on (`null`: a connection, or nowhere) and
 * `scheduled` whether the `improve` task is enabled.
 */
export async function detect() {
  const config = loadConfig();
  const found = await detectEnvironment({ existingStashDir: primaryBundlePath(config), probe: false });
  const learning = learningStatus(config);
  return {
    stashDir: found.stashSuggestions[0]?.path ?? getDefaultStashDir(),
    harnesses: found.harnesses.map(({ platform, path }) => ({
      platform,
      path,
      modelWorkReadOnly: runsReadOnly(platform),
      modelWorkNote: runsReadOnly(platform)
        ? "model calls are limited to reading and searching"
        : unrestrictedModelWorkNote(platform),
    })),
    enabled: [...new Set(Object.entries(config.harnesses ?? {}).map(([name, entry]) => entry.platform ?? name))],
    modelCalls: {
      platform: learning.harness,
      description: describeRuns(config).modelCalls,
    },
    connection: defaultConnection(config)?.name ?? null,
    learning,
  };
}

/**
 * The library, the agent programs akm may use, and background learning, then `detect()` as it reads afterwards. With
 * `harness`, this is `akm setup --yes --no-probe --harness=<list>`, which also creates the library when there is none.
 * Without it, the library alone: `akm bundle create`, made the default bundle when there is none, and its index, so
 * that a search works and akm's state exists whatever the person does next. `akm setup --yes`
 * would enable every agent program it finds, and so let akm spend that program's model quota, which a host asks for
 * per program.
 *
 * `connection` is written as the default connection (the endpoint's base URL, the NAME of the variable holding its
 * key, and its model for every alias). `learning` turns background learning on or off: off writes the one switch
 * (`improve.enabled: false`) and nothing else; on removes it, runs improve on `harness` (`improve.harness`, else the
 * connection `improve.connection`) and enables the `improve` task.
 */
export async function apply(input: {
  dir?: string;
  harness?: string[];
  connection?: { endpoint: string; model: string; apiKeyEnv?: string };
  learning?: { on: boolean; harness?: string };
}) {
  for (const key of Object.keys(input)) {
    if (!APPLY_FIELDS.includes(key)) warnOnce(`setup-apply:${key}`, `[setup] apply: ignoring unknown field "${key}".`);
  }
  const { harness, connection, learning } = input;
  const dir = typeof input.dir === "string" ? expandHome(input.dir) : input.dir;
  if (dir !== undefined && (typeof dir !== "string" || !path.isAbsolute(dir)))
    throw new UsageError("dir must be an absolute path.");
  if (harness !== undefined && (!Array.isArray(harness) || harness.some((name) => typeof name !== "string")))
    throw new UsageError("harness must be a list of agent program names.");
  if (connection !== undefined && !(typeof connection?.endpoint === "string" && typeof connection.model === "string"))
    throw new UsageError("connection needs an endpoint and a model.");
  // Checked as `akm setup --endpoint --api-key-env` checks them: a base URL, and the NAME of a variable, never a key.
  const flags = connection && parseSetupFlags({ endpoint: connection.endpoint, apiKeyEnv: connection.apiKeyEnv });
  const checked = connection && { ...connection, endpoint: flags?.endpoint as string, apiKeyEnv: flags?.apiKeyEnv };
  if (learning !== undefined && typeof learning?.on !== "boolean")
    throw new UsageError("learning must say whether it is on.");
  await runAction(async () => {
    const config = loadConfig();
    preserveUnrelatedConfig(config);
    if (!harness?.length) {
      const { bundleDir } = await akmInit({ dir: dir ?? primaryBundlePath(config) ?? getDefaultStashDir() });
      await indexConfiguredLibrary(bundleDir);
      return;
    }
    const flags = parseSetupFlags({ harness: harness.join(",") });
    await runSetupWithDefaults({ dir, noProbe: true, flags, preserveEnvironment: true });
  });
  if (checked || learning) await writeLearning(checked, learning);
  return detect();
}

async function writeLearning(
  connection: { endpoint: string; model: string; apiKeyEnv?: string } | undefined,
  learning: { on: boolean; harness?: string } | undefined,
) {
  resetConfigCache();
  const config = loadConfig();
  const set: Record<string, string> = {};
  const unset: string[] = [];
  const connectionName = defaultConnection(config)?.name ?? (connection ? "default" : undefined);
  if (connection && connectionName) {
    // As `akm setup` writes a connection: a key belongs to the endpoint it was given for, so a new endpoint without
    // its own variable drops the old reference; an alias that carries request fields keeps them (`akm models set`).
    const base = `connections.${connectionName}`;
    const existing = config.connections?.[connectionName];
    set[`${base}.endpoint`] = connection.endpoint;
    if (connection.apiKeyEnv) set[`${base}.apiKey`] = `$${connection.apiKeyEnv}`;
    else if (existing?.apiKey !== undefined && !sameEndpoint(existing.endpoint, connection.endpoint))
      unset.push(`${base}.apiKey`);
    for (const alias of STANDARD_ALIASES) {
      const held = existing?.models?.[alias];
      set[`${base}.models.${alias}${typeof held === "object" ? ".model" : ""}`] = connection.model;
    }
  }
  // Where improve runs: the named harness's entry, else the connection. Neither: learning stays off, with a warning.
  const agent = learning?.harness
    ? Object.entries(config.harnesses ?? {}).find(([name, entry]) => (entry.platform ?? name) === learning.harness)?.[0]
    : undefined;
  const target = agent ?? (learning?.harness ? undefined : connectionName);
  const on = learning?.on === true && target !== undefined;
  if (learning?.on && target === undefined)
    warnOnce(
      `setup-apply:learning:${learning.harness ?? "connection"}`,
      learning.harness
        ? `[setup] apply: ${learning.harness} is not enabled; learning stays off.`
        : "[setup] apply: akm has no connection to learn through; learning stays off.",
    );
  if (on) {
    // An improve connection the person chose stays; the connection is named only when nothing says where improve runs,
    // or when the one given here takes the place of one that no longer exists.
    const chosen = config.improve?.connection;
    if (agent) set["improve.harness"] = target;
    else if (chosen === undefined || (connection && !config.connections?.[chosen])) set["improve.connection"] = target;
    unset.push(agent ? "improve.connection" : "improve.harness");
  }
  if (Object.keys(set).length || unset.length) change({ set, unset });
  if (learning) {
    setLearning(on);
    if (on) await enableLearningTask();
  }
}

/**
 * Learning on: the scheduled improve task exists (added from akm's template when the library has none) and is
 * enabled. Turning learning off leaves the schedule alone: the task then exits doing nothing.
 */
async function enableLearningTask() {
  const listed = tasks.list().tasks;
  const task = listed.find((entry) => entry.id === LEARNING_TASK);
  if (task?.enabled) return;
  let importedPath: string | undefined;
  if (!task) {
    const template = listEmbeddedTasks().find((entry) => entry.label === `core/${LEARNING_TASK}`);
    if (!template) throw new Error("akm ships no improve task template.");
    const imported = await importTaskFile({
      source: template.filePath,
      name: LEARNING_TASK,
      target: loadConfig().defaultBundle,
    });
    importedPath = imported.path;
  }
  const activation = await tasks.enable({ task: LEARNING_TASK });
  const { sync } = activation;
  for (const warning of sync.warnings ?? []) warn(warning);
  const failure = sync.failures.find(({ ref }) => ref === activation.ref);
  if (failure) {
    const written = importedPath ? `written to ${importedPath} and ` : "";
    throw new ConfigError(
      `Task "${LEARNING_TASK}" was ${written}enabled, but it could not be scheduled: ${failure.reason}`,
      "INVALID_CONFIG_FILE",
      "Fix the cause and run `akm doctor scheduler sync`.",
    );
  }
}
