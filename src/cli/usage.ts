// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomUUID } from "node:crypto";
import { stashDirNames } from "../core/asset/asset-placement";
import { peekConfigValue } from "../core/config/peek";
import { isKnownType, KNOWN_TYPES } from "../core/recognition-util";
import { hasSignalOwner, observeSignal } from "../core/signal-observers";
import { isTerminal } from "../core/stdio";
import { resolveAgentIdentity } from "../integrations/harnesses/agent-identity";
import { DETAIL_VALUES, OUTPUT_FORMATS } from "../output/context";
import type { Database } from "../storage/database";
import {
  checkpointUsage,
  completeUsage,
  openUsage,
  readUsageInstance,
  recordUsageAttempt,
  usagePath,
} from "../storage/repositories/cli-usage-repository";
import { cittyComparableName, findCittyTopLevelCommandIndex, toAliasArray } from "./invocation";
import {
  DOCTOR_ALIAS_PATHS,
  detailOnly,
  isFailureCategory,
  outcomeKey,
  resolveCliUsageSource,
  takeUsageOutcome,
  unknownFlagSpelling,
} from "./usage-kinds";

export interface ArgDefinition {
  type?: string;
  alias?: string | readonly string[];
  default?: unknown;
  options?: readonly string[];
  description?: string;
}
export interface UsageCommand {
  meta?: unknown;
  args?: Record<string, ArgDefinition>;
  subCommands?: Record<string, UsageCommand>;
}
export interface ArgumentUsage {
  name: string;
  spelling: string;
  kind: string;
  explicit: boolean;
  negated?: boolean;
  value: string | boolean;
}
export interface InvocationUsage {
  command: string[];
  invokedCommand?: string[];
  arguments: ArgumentUsage[];
  childArgumentCount: number;
}

// Enum-like string flags are not enums in citty. Keep this finite allowlist
// independent of user data and never infer safety from the supplied value.
const SAFE_VALUES: Record<string, readonly string[]> = {
  format: OUTPUT_FORMATS,
  detail: DETAIL_VALUES,
  type: [...KNOWN_TYPES, "any", ...stashDirNames()],
};

/** Scan declared identities only. Unknown spellings can themselves contain secrets. `own` is the invocation's own tokens. */
export function describeUsage(root: UsageCommand, own: readonly string[], childArgumentCount = 0): InvocationUsage {
  const result: InvocationUsage = { command: [], arguments: [], childArgumentCount };
  const definitions: Record<string, ArgDefinition> = {
    help: { type: "boolean", alias: "h" },
    version: { type: "boolean", alias: "v" },
  };
  const commandIndices = new Set<number>();
  let command = root;
  let offset = 0;
  for (;;) {
    const scanArgs = { "scheduler-context": { type: "string" }, ...command.args };
    Object.assign(definitions, scanArgs);
    const index = findCittyTopLevelCommandIndex(own.slice(offset), definitions);
    const token = index < 0 ? undefined : own[offset + index];
    const sub =
      token !== undefined && Object.hasOwn(command.subCommands ?? {}, token) ? command.subCommands?.[token] : undefined;
    if (!sub) {
      if (
        token !== undefined &&
        command.subCommands &&
        !Object.values(command.args ?? {}).some((arg) => arg.type === "positional")
      )
        result.command.push("[unknown]");
      break;
    }
    offset += index;
    commandIndices.add(offset++);
    result.command.push(token!);
    command = sub;
  }
  result.invokedCommand = [...result.command];
  const canonical = DOCTOR_ALIAS_PATHS[result.command[0] ?? ""];
  if (canonical) result.command = [...canonical, ...result.command.slice(1)];
  const flagNames = (definitions: Record<string, ArgDefinition>) => {
    const flags = new Map<string, string>();
    for (const [name, def] of Object.entries(definitions)) {
      if (def.type === "positional") continue;
      for (const spelling of [name, ...toAliasArray(def.alias)]) flags.set(cittyComparableName(spelling), name);
    }
    return flags;
  };
  const prefixFlags = flagNames(definitions);
  // A dynamic leaf may intentionally omit a root option such as --config:
  // after its command token that spelling is an authored asset input.
  const leafDefinitions: Record<string, ArgDefinition> = {
    help: { type: "boolean", alias: "h" },
    version: { type: "boolean", alias: "v" },
    "scheduler-context": { type: "string" },
    ...command.args,
  };
  const leafFlags = flagNames(leafDefinitions);
  const dynamicInputs = ["run", "workflow run", "task run", "task explain", "doctor explain"].includes(
    result.command.join(" "),
  );
  const positional = Object.entries(command.args ?? {}).filter(([, def]) => def.type === "positional");
  const explicit = new Set<string>();
  let position = 0;
  for (let index = 0; index < own.length; index++) {
    if (commandIndices.has(index)) continue;
    const token = own[index]!;
    const currentDefinitions = index < offset ? definitions : leafDefinitions;
    const flags = index < offset ? prefixFlags : leafFlags;
    if (token.startsWith("-") && token !== "-" && !/^-\d/.test(token)) {
      if (!token.startsWith("--")) {
        for (let shortIndex = 1; shortIndex < token.length; shortIndex++) {
          const spelling = token[shortIndex]!;
          const name = flags.get(cittyComparableName(spelling));
          const def = name ? currentDefinitions[name] : undefined;
          let value: string | boolean = def?.type === "boolean" ? true : "[redacted]";
          if (def && def.type !== "boolean") {
            const input = shortIndex + 1 < token.length ? token.slice(shortIndex + 1) : own[++index];
            const safe = def.type === "enum" ? def.options : SAFE_VALUES[name!];
            if (input !== undefined && safe?.includes(input)) value = input;
          }
          if (name) explicit.add(name);
          result.arguments.push({
            name: name ?? "[unknown]",
            spelling: name ? `-${spelling}` : "[redacted]",
            kind: def?.type ?? "unknown",
            explicit: true,
            value,
          });
          // An unknown short spelling may introduce an opaque attached value.
          if (!def || def.type !== "boolean") break;
        }
        continue;
      }
      const equal = token.indexOf("=");
      const spelling = (equal < 0 ? token : token.slice(0, equal)).replace(/^-+/, "");
      const negativeName = spelling.startsWith("no-") ? flags.get(cittyComparableName(spelling.slice(3))) : undefined;
      const negated = negativeName !== undefined && currentDefinitions[negativeName]?.type === "boolean";
      const name = negated ? negativeName : flags.get(cittyComparableName(spelling));
      const def = name ? currentDefinitions[name] : undefined;
      const supplied = equal < 0 ? undefined : token.slice(equal + 1);
      let value: string | boolean = "[redacted]";
      if (def?.type === "boolean") {
        // citty removes a complete --no-* token before parsing: an inline
        // assignment negates a different (undeclared) key, not this boolean.
        value = negated ? (supplied === undefined ? false : "[not-applied]") : supplied !== "false";
      } else if (def) {
        const input = supplied ?? own[++index];
        const safe = def.type === "enum" ? def.options : SAFE_VALUES[name!];
        if (input !== undefined && safe?.includes(input)) value = input;
      }
      // Match task/workflow exact-name input scanners: a separate value belongs
      // to its dynamic flag, rather than becoming another positional ref.
      if (!def && dynamicInputs && supplied === undefined) {
        const next = own[index + 1];
        if (next !== undefined && (!next.startsWith("-") || /^-\d/.test(next))) index += 1;
      }
      if (name) explicit.add(name);
      result.arguments.push({
        name: name ?? "[unknown]",
        spelling: name
          ? `-${token.startsWith("--") ? "-" : ""}${spelling}`
          : unknownFlagSpelling(root, spelling, dynamicInputs),
        kind: def?.type ?? (dynamicInputs ? "asset-input" : "unknown"),
        explicit: true,
        negated,
        value,
      });
    } else {
      result.arguments.push({
        name: positional[Math.min(position++, positional.length - 1)]?.[0] ?? "[extra]",
        spelling: "positional",
        kind: "positional",
        explicit: true,
        value: "[redacted]",
      });
    }
  }
  for (const [name, def] of Object.entries(definitions)) {
    // run declares a union of executor options; these are not effective defaults.
    if (result.command[0] === "run") continue;
    if (def.default === undefined || explicit.has(name)) continue;
    const value =
      typeof def.default === "boolean"
        ? def.default
        : SAFE_VALUES[name]?.includes(String(def.default))
          ? String(def.default)
          : "[redacted]";
    result.arguments.push({ name, spelling: "default", kind: def.type ?? "unknown", explicit: false, value });
  }
  return result;
}

let activeResolution: ((type: string, executor?: UsageCommand) => void) | undefined;
export function setResolvedUsageAssetType(type: string, executor?: UsageCommand): void {
  if (isKnownType(type)) activeResolution?.(type, executor);
}

/** `usage.capture: false` in the config file turns capture off; anything else, or an unreadable file, leaves it on. */
export function captureDisabledByConfig(): boolean {
  return peekConfigValue(["usage", "capture"]) === false;
}

function readOnlyRequested(usage: InvocationUsage): boolean {
  return usage.arguments.some((a) => a.name === "read-only" && a.explicit && a.value === true);
}

/** Whether this invocation records no counts (`--read-only` or `usage.capture: false`), so there is nothing to report. */
export function usageCaptureOff(root: UsageCommand, own: readonly string[]): boolean {
  try {
    return readOnlyRequested(describeUsage(root, own)) || captureDisabledByConfig();
  } catch {
    return true;
  }
}

export function startUsage(
  root: UsageCommand,
  own: readonly string[],
  childArgumentCount: number,
  version: string,
): () => void {
  const started = Date.now();
  const id = randomUUID();
  let done = false;
  let key: string | undefined;
  let filename: string | undefined;
  let signal: string | undefined;
  let stored = false;
  let resolvedAssetType: string | undefined;
  let selectedExecutor: UsageCommand | undefined;
  let dimensions: Record<string, unknown> = {};
  let data: Record<string, unknown> = {};
  const harness = resolveAgentIdentity(process.env).harness;
  const harnessField = harness ? { harness } : {};
  try {
    const usage = describeUsage(root, own, childArgumentCount);
    const source = resolveCliUsageSource(process.env, Boolean(isTerminal(0) || isTerminal(1)), usage);
    // `--read-only` promises no writes, and the config key turns capture off.
    // Either way nothing is opened, written or finalized.
    if (readOnlyRequested(usage)) return () => {};
    if (captureDisabledByConfig()) return () => {};
    filename = usagePath();
    const db = openUsage(filename);
    try {
      const instance = readUsageInstance(db);
      const ts = new Date(started).toISOString();

      dimensions = { day: ts.slice(0, 10), version, source, ...harnessField, instance, ...usage };
      const detail = detailOnly(root, usage, process.env);
      data = { schemaVersion: 1, id, ts, version, source, ...harnessField, instance, ...usage, ...detail };
      key = JSON.stringify(dimensions);
      recordUsageAttempt(db, { id, ts, key, data: JSON.stringify(data) });
      stored = true;
    } finally {
      db.close();
    }
  } catch {
    /* Collection never changes command behavior or prints user data. */
  }
  // A run's union schema cannot identify which flags are asset inputs. Once
  // dispatch selects an executor, move its pending attempt and aggregate count
  // together, retaining the same invocation id and redacted original argv.
  const checkpoint = (db: Database): string => {
    if (resolvedAssetType === undefined) return key!;
    const usage = selectedExecutor
      ? describeUsage({ ...root, subCommands: { ...root.subCommands, run: selectedExecutor } }, own, childArgumentCount)
      : undefined;
    const nextDimensions = usage ? { ...dimensions, ...usage } : dimensions;
    const nextData = usage ? { ...data, ...usage } : data;
    const nextKey = JSON.stringify(nextDimensions);
    checkpointUsage(db, { id, key: key!, nextKey, data: JSON.stringify(nextData), assetType: resolvedAssetType });
    return nextKey;
  };
  const resolve = (type: string, executor?: UsageCommand) => {
    resolvedAssetType = type;
    selectedExecutor = executor;
    if (!stored) return;
    try {
      const db = openUsage(filename!);
      try {
        key = db.transaction(() => checkpoint(db))();
      } finally {
        db.close();
      }
    } catch {
      // Finalization retries a contended checkpoint before recording outcome.
    }
  };
  activeResolution = resolve;
  takeUsageOutcome(); // what an earlier command in this process left
  const finish = () => {
    if (done) return;
    done = true;
    if (activeResolution === resolve) activeResolution = undefined;
    process.removeListener("exit", onExit);
    stopInt();
    stopTerm();
    if (!stored) return;
    const duration = Math.max(0, Date.now() - started);
    const exitCode = signal ? (signal === "SIGINT" ? 130 : 143) : Number(process.exitCode ?? 0);
    const { category, code, notes } = takeUsageOutcome(exitCode, signal);
    const failed = isFailureCategory(category) ? 1 : 0;
    const errorPatch = JSON.stringify({ errorCode: code });
    try {
      const db = openUsage(filename!);
      try {
        const nextKey = db.transaction(() => {
          const resolvedKey = checkpoint(db);
          completeUsage(db, {
            id,
            key: resolvedKey,
            duration,
            exitCode,
            category,
            assetType: resolvedAssetType ?? null,
            signal: signal ?? null,
            errorPatch,
            failed,
            outcome: outcomeKey(category, exitCode, resolvedAssetType ?? "unresolved", code, notes),
          });
          return resolvedKey;
        })();
        key = nextKey;
      } finally {
        db.close();
      }
    } catch {
      /* The pending attempt is a visible completion gap. */
    }
  };
  const onExit = (code: number) => {
    if (!signal) process.exitCode = code;
    finish();
  };
  const onSignal = (received: "SIGINT" | "SIGTERM") => {
    signal = received;
    const otherListeners = hasSignalOwner(received);
    finish();
    if (!otherListeners) process.kill(process.pid, received);
  };
  const onInt = () => onSignal("SIGINT");
  const onTerm = () => onSignal("SIGTERM");
  process.once("exit", onExit);
  const stopInt = observeSignal("SIGINT", onInt);
  const stopTerm = observeSignal("SIGTERM", onTerm);
  return finish;
}
