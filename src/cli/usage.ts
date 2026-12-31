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
  recordUsageAttempt,
  usageReportDue,
} from "../storage/repositories/cli-usage-repository";
import { type CommandTraits, commandsOnPath, loadSubCommands, subCommandOf } from "./command-traits";
import { cittyComparableName, findCittyTopLevelCommandIndex, toAliasArray } from "./invocation";
import {
  declaredFlags,
  detailOnly,
  isFailureCategory,
  outcomeKey,
  resolveCliUsageSource,
  takeUsageOutcome,
} from "./usage-kinds";

export interface ArgDefinition {
  type?: string;
  alias?: string | readonly string[];
  default?: unknown;
  options?: readonly string[];
  description?: string;
}
export interface UsageCommand extends CommandTraits {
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

/**
 * Scan declared identities only: `own` is the invocation's own tokens. An unknown long flag is spelled `--<name>` when
 * `declared` names it (typed on the wrong command), else `[redacted]`, since an unknown spelling can carry anything.
 */
export function describeUsage(
  root: UsageCommand,
  own: readonly string[],
  childArgumentCount = 0,
  declared: ReadonlySet<string> = new Set(),
): InvocationUsage {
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
    const sub = token === undefined ? undefined : subCommandOf(command, token);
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
  const canonical = commandsOnPath(root, result.command)[0]?.doctorPath;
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
  const dynamicInputs = command.configFile === false;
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
          : !dynamicInputs && declared.has(spelling)
            ? `--${spelling}`
            : "[redacted]",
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

/** {@link describeUsage}, importing every command when an unknown flag was typed: only they say whether akm declares it. */
async function describeTypedUsage(root: UsageCommand, own: readonly string[], childArgumentCount: number) {
  const usage = describeUsage(root, own, childArgumentCount);
  if (!usage.arguments.some(({ kind }) => kind === "unknown")) return usage;
  await loadSubCommands(root);
  return describeUsage(root, own, childArgumentCount, declaredFlags(root));
}

let activeResolution: ((type: string, executor?: UsageCommand) => Promise<void>) | undefined;
export async function setResolvedUsageAssetType(type: string, executor?: UsageCommand): Promise<void> {
  if (isKnownType(type)) await activeResolution?.(type, executor);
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

/**
 * Record that this invocation started. The returned function records how it ended and says whether today's usage
 * report is still to be sent. Both use the one connection to the usage store that this opens.
 */
export async function startUsage(
  root: UsageCommand,
  own: readonly string[],
  childArgumentCount: number,
  version: string,
): Promise<() => boolean> {
  const started = Date.now();
  const id = randomUUID();
  let done = false;
  let store: Database | undefined;
  let attempt: ReturnType<typeof recordUsageAttempt> | undefined;
  let signal: string | undefined;
  let resolvedAssetType: string | undefined;
  let checkpoint: Parameters<typeof checkpointUsage>[3] | undefined;
  const harness = resolveAgentIdentity(process.env).harness;
  const harnessField = harness ? { harness } : {};
  try {
    const usage = await describeTypedUsage(root, own, childArgumentCount);
    const source = resolveCliUsageSource(process.env, Boolean(isTerminal(0) || isTerminal(1)), usage);
    // `--read-only` promises no writes, and the config key turns capture off.
    // Either way nothing is opened, written or finalized.
    if (readOnlyRequested(usage)) return () => false;
    if (captureDisabledByConfig()) return () => false;
    store = openUsage();
    attempt = recordUsageAttempt(store, (instance) => {
      const ts = new Date(started).toISOString();
      const dimensions = { day: ts.slice(0, 10), version, source, ...harnessField, instance, ...usage };
      const detail = detailOnly(root, usage, process.env);
      const data = { schemaVersion: 1, id, ts, version, source, ...harnessField, instance, ...usage, ...detail };
      return { id, ts, dimensions, data };
    });
  } catch {
    /* Collection never changes command behavior or prints user data. */
  }
  // A run's union schema cannot identify which flags are asset inputs. Once
  // dispatch selects an executor, move its pending attempt and aggregate count
  // together, retaining the same invocation id and redacted original argv.
  const resolve = async (type: string, executor?: UsageCommand) => {
    resolvedAssetType = type;
    if (!attempt || !store) return;
    try {
      const { dimensions, data } = attempt;
      const usage = executor
        ? await describeTypedUsage(
            { ...root, subCommands: { ...root.subCommands, run: { ...root.subCommands?.run, ...executor } } },
            own,
            childArgumentCount,
          )
        : undefined;
      checkpoint = {
        nextKey: JSON.stringify(usage ? { ...dimensions, ...usage } : dimensions),
        data: JSON.stringify(usage ? { ...data, ...usage } : data),
        assetType: type,
      };
      attempt.key = checkpointUsage(store, id, attempt.key, checkpoint);
    } catch {
      // Finalization retries a contended checkpoint before recording outcome.
    }
  };
  activeResolution = resolve;
  takeUsageOutcome(); // what an earlier command in this process left
  const finish = (): boolean => {
    if (done) return false;
    done = true;
    if (activeResolution === resolve) activeResolution = undefined;
    process.removeListener("exit", onExit);
    stopInt();
    stopTerm();
    if (!store) return false;
    try {
      if (attempt) complete(store, attempt);
    } catch {
      /* The pending attempt is a visible completion gap. */
    }
    try {
      return usageReportDue(store, "cli", new Date().toISOString().slice(0, 10)) !== undefined;
    } catch {
      return false; // An unreadable store has no report to send.
    } finally {
      store.close();
    }
  };
  const complete = (db: Database, attempt: ReturnType<typeof recordUsageAttempt>) => {
    const duration = Math.max(0, Date.now() - started);
    const exitCode = signal ? (signal === "SIGINT" ? 130 : 143) : Number(process.exitCode ?? 0);
    const { category, code, notes } = takeUsageOutcome(exitCode, signal);
    const failed = isFailureCategory(category) ? 1 : 0;
    const errorPatch = JSON.stringify({ errorCode: code });
    completeUsage(
      db,
      {
        id,
        key: attempt.key,
        duration,
        exitCode,
        category,
        assetType: resolvedAssetType ?? null,
        signal: signal ?? null,
        errorPatch,
        failed,
        outcome: outcomeKey(category, exitCode, resolvedAssetType ?? "unresolved", code, notes),
      },
      checkpoint,
    );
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
