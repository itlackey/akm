// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** `akm doctor`, its subcommands, and `akm health`, the Deprecated form of bare `akm doctor`. */

import type { ArgsDef, ParsedArgs } from "citty";
import { defineCommand } from "../cli/command-traits";
import { cittyComparableName, findCittyTopLevelCommandIndex } from "../cli/invocation";
import {
  defineGroupCommand,
  EXIT_CODES,
  failResult,
  GLOBAL_OUTPUT_ARGS,
  output,
  runWithJsonErrors,
} from "../cli/shared";
import { assertKnownFlags, type FlagScanCommand, scanRoot } from "../cli/unknown-flags";
import { UsageError } from "../core/errors";
import { getParsedInvocation, parseAllFlagValues } from "../core/invocation";
import { DURATION_UNITS, parseDuration } from "../core/time";
import { backupsCommand } from "./backups-cli";
import { doctorExplainCommand, doctorSchedulerCommand } from "./doctor-cli";
import { akmHealth } from "./health";
import "./health/renderers";
import type { WindowSpec } from "./health/types";
import { parseWindowSpec } from "./health/windows";
import { doctorPromptCommand } from "./improve/improve-cli";
import { judgeCommand } from "./judge-cli";
import { doctorMetricsCommand } from "./metrics/usage-cli";
import { doctorLogCommand } from "./observability-cli";
import { infoCommand } from "./sources/stash-cli";
import { akmTasksDoctor } from "./tasks/tasks";

const healthArgs = {
  // `health` is a raw `defineCommand` (not `defineJsonCommand`), so it does
  // not get `GLOBAL_OUTPUT_ARGS` for free. `--format`/`--detail`/
  // `--output` parse correctly here regardless (this command has
  // no positional for a stray value to fall into), so this is purely a
  // `--help` visibility / consistency measure.
  ...GLOBAL_OUTPUT_ARGS,
  since: {
    type: "string",
    description: "Rolling window start (ISO timestamp, date, epoch ms, or shorthand like 24h / 7d)",
  },
  "group-by": {
    type: "string",
    description: "Group rows by: run (one row per improve_runs entry). Omit for the default summary.",
  },
  "window-compare": {
    type: "string",
    description: "Compare current window vs prior window of the same duration (e.g. 24h, 7d, 30m)",
  },
  windows: {
    type: "string",
    description: "Comparison window 'name=...,since=ISO,until=ISO' (repeatable, up to 4; not with --window-compare)",
  },
  report: {
    type: "boolean",
    description: "Fetch the full report dataset (per-run rows, trend deltas, pending proposals)",
    default: false,
  },
  "read-only": {
    type: "boolean",
    default: false,
    description: "Read existing state without creating or migrating it; skip the database write/read probe",
  },
  // #914: citty strips any `--no-X` argument and treats it as negating `X`
  // (see `parseArgs` in citty's dist), regardless of whether an arg literally
  // named "no-X" is declared — declaring "no-probe" directly would silently
  // never populate `args["no-probe"]` and the flag would do nothing. Declare
  // the positive flag instead; `--no-probe` is citty's automatic negation of
  // it (rendered in `--help` via `negativeDescription`).
  probe: {
    type: "boolean",
    default: true,
    description: "Probe connections, harnesses, newer releases and the scheduler binary (on by default)",
    negativeDescription:
      "Skip the reachability probes, the harness `--version` runs, the update check, the Claude plugin tag lookup, and the scheduler-binary version check (for an offline or air-gapped host).",
  },
} satisfies ArgsDef;

const doctorArgs = {
  ...healthArgs,
  // Hidden: for AKM Desktop, which reads the checks and draws the schedules from elsewhere.
  scheduler: {
    type: "boolean" as const,
    default: true,
    hidden: true,
    description: "Add the scheduler report (`task doctor`)",
  },
};

export const healthCommand = defineCommand({
  meta: {
    name: "health",
    description:
      "Deprecated, removed in 0.11: use `akm doctor`. Check akm runtime health, artifacts, and improve metrics",
  },
  args: healthArgs,
  async run(context) {
    await runHealth(context.args, false);
  },
});

/** `akm health`, and bare `akm doctor` with the task scheduler checks (`task doctor`) added. */
async function runHealth(args: ParsedArgs<typeof healthArgs>, scheduler: boolean): Promise<void> {
  {
    let resultStatus: "pass" | "warn" | "fail" | undefined;
    const exitCodeBeforeRun = process.exitCode;
    await runWithJsonErrors(async () => {
      // citty only surfaces the last value of a repeated flag, so read --windows
      // directly from argv to support multi-window comparison.
      const rawWindows = parseAllFlagValues("--windows");
      const windows: WindowSpec[] | undefined =
        rawWindows.length > 0 ? rawWindows.map((raw) => parseWindowSpec(raw)) : undefined;
      const groupBy = args["group-by"];
      const report = args.report === true;

      // `--report` is a DATA flag: it selects the richer read (per-run rows +
      // window-compare deltas + the proposal queue) and nothing about the read
      // depends on --format. The registered md renderer is a pure
      // function of the result — a report-shaped result renders as the rich
      // report, any other shape falls through to the generic rendering.
      //
      // The compare window defaults to the report's own `--since` window so the
      // deltas are like-for-like (e.g. last 7d vs the prior 7d). A fixed 24h
      // default made a `--since 7d` report compare its 7-day totals against a
      // 24-hour prior window, producing meaningless deltas.
      // Comparison-window precedence. An explicit `--window-compare` always
      // wins. Otherwise `--report` seeds a like-for-like comparison from
      // `--since`, but only when `--since` is a DURATION: `resolveWindowCompare`
      // parses durations only, so feeding it an absolute date, ISO timestamp, or
      // epoch value throws. And explicit `--windows` gets no implicit value at
      // all — the two are mutually exclusive, so synthesizing one turned a valid
      // invocation into a usage error.
      const explicitWindows = windows !== undefined && windows.length > 0;
      const sinceIsDuration = args.since !== undefined && parseDuration(args.since, DURATION_UNITS) !== null;
      const implicitCompare = explicitWindows ? undefined : ((sinceIsDuration ? args.since : undefined) ?? "24h");
      const windowCompare = report ? (args["window-compare"] ?? implicitCompare) : args["window-compare"];
      const base = await akmHealth({
        since: args.since,
        groupBy: report ? "run" : (groupBy as "run" | undefined),
        windowCompare,
        windows,
        probe: args.probe !== false,
        readOnly: args["read-only"] === true,
      });
      const reportCompare =
        windowCompare ??
        (explicitWindows
          ? [...(base.windows ?? [])]
              .sort((a, b) => new Date(a.since).getTime() - new Date(b.since).getTime())
              .map((window) => window.name)
              .join(" → ")
          : undefined) ??
        "24h";
      const schedulerReport = scheduler ? await akmTasksDoctor() : undefined;
      const schedulerChecks = schedulerReport ? { scheduler: schedulerReport } : {};
      // A strategy that cannot be resolved is named in the scheduler report, and the status is a warning at least.
      const status = base.status === "pass" && schedulerReport?.improveStrategy ? ("warn" as const) : base.status;
      resultStatus = status;
      // A degraded state-db result has no runs. Keep its native failure instead
      // of reopening the unavailable database to build the report's extra data.
      if (report && base.runs !== undefined) {
        const { resolveStashDir } = await import("../core/common");
        const { openStateForReading } = await import("../storage/state-db");
        const { listProposalsReadOnly } = await import("./proposal/repository");
        const { computeAcceptRateBySource } = await import("./health/accept-rate");
        const stash = resolveStashDir();
        // Not `withReadonlyStateDb`, which may re-file rows: `--read-only` writes nothing.
        const db = openStateForReading();
        let proposals: { pendingProposals: unknown[]; acceptRateBySource: unknown[] };
        try {
          proposals = db
            ? {
                pendingProposals: listProposalsReadOnly(stash, { status: "pending" }, { db }).map(
                  ({ ref, source, createdAt }) => ({ ref, source, createdAt }),
                ),
                acceptRateBySource: computeAcceptRateBySource(stash, { db }),
              }
            : { pendingProposals: [], acceptRateBySource: [] };
        } finally {
          db?.close();
        }
        output("health", {
          ...base,
          status,
          ...schedulerChecks,
          report: {
            window: args.since ?? "24h",
            compare: reportCompare,
            comparisonMode: explicitWindows ? "custom" : "duration",
            ...proposals,
          },
        });
        return;
      }
      output("health", { ...base, status, ...schedulerChecks });
    });
    // `emitJsonError` (src/cli/command.ts) does not force-exit on the error
    // path — it sets `process.exitCode` and returns, so a `--report`
    // failure thrown AFTER `resultStatus` was already assigned (e.g. the
    // proposal-queue read above) would otherwise leave `resultStatus`
    // populated here too. Skip the status-derived exit entirely once
    // `runWithJsonErrors` has already recorded a classified failure, so it is
    // never clobbered by a mismatched health status.
    if (process.exitCode !== exitCodeBeforeRun) return;
    if (resultStatus === "fail") {
      failResult("HEALTH_CHECK_FAILED");
    }
    // HEALTH_WARN (4): advisories fired but no hard check failed. CI monitors can map 0=pass, 4=warn, 1=fail.
    if (resultStatus === "warn") {
      process.exitCode = EXIT_CODES.HEALTH_WARN;
    }
  }
}

const doctorSubCommands = {
  prompt: doctorPromptCommand,
  metrics: doctorMetricsCommand,
  info: infoCommand,
  log: doctorLogCommand,
  judge: judgeCommand,
  scheduler: doctorSchedulerCommand,
  backups: backupsCommand,
  explain: doctorExplainCommand,
};
const doctorScanArgs = Object.assign({}, doctorArgs, ...Object.values(doctorSubCommands).map((cmd) => cmd.args));

export const doctorCommand = defineCommand({
  help: { section: "SYSTEM", order: 40 },
  ...defineGroupCommand({
    meta: {
      name: "doctor",
      description:
        "Check runtime health, or inspect metrics, system information, events and model judges. Exits 0 when healthy, 4 on a warning, 1 on a failure",
    },
    args: doctorArgs,
    subCommands: doctorSubCommands,
    async defaultRun(context) {
      await runHealth(context.args, context.args.scheduler);
    },
  }),
  setup({ rawArgs }) {
    const index = findCittyTopLevelCommandIndex(rawArgs, doctorScanArgs);
    const subcommand = index >= 0 ? rawArgs[index] : undefined;
    const ownArgs = getParsedInvocation().ownArgsOf(rawArgs);
    if (subcommand === undefined) {
      assertKnownFlags(scanRoot(["doctor"], { args: doctorArgs }), ["doctor", ...ownArgs]);
      return;
    }
    if (!Object.hasOwn(doctorSubCommands, subcommand)) return;
    // Citty discards parent options when dispatching a child. Only global
    // options work before the child; they are already read from the invocation.
    try {
      assertKnownFlags({ args: GLOBAL_OUTPUT_ARGS }, ownArgs.slice(0, index));
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      throw new UsageError(
        `Put options for doctor ${subcommand} after the subcommand.`,
        "INVALID_FLAG_VALUE",
        `Use \`akm doctor ${subcommand} <options>\`; health options belong to bare \`akm doctor\`.`,
      );
    }
    let childArgs = ownArgs.slice(index + 1);
    if (subcommand === "info") {
      // The root already warned about unknown info flags, except health flags
      // it treated as inherited. Warn about those once here, without refusing.
      childArgs = childArgs.filter((token) => {
        if (!token.startsWith("--")) return false;
        const name = cittyComparableName(token.slice(2).split("=")[0]!);
        return Object.entries(doctorArgs).some(([key, def]) => {
          if (key in GLOBAL_OUTPUT_ARGS) return false;
          const flag = cittyComparableName(key);
          return name === flag || (def.type === "boolean" && name === cittyComparableName(`no-${key}`));
        });
      });
    }
    // Validate the child without health's parent flags, so unsupported options
    // cannot be silently accepted merely because bare doctor declares them.
    assertKnownFlags(
      scanRoot(["doctor"], { subCommands: doctorSubCommands } as FlagScanCommand),
      ["doctor", subcommand, ...childArgs],
      { untilTarget: true },
    );
  },
});
