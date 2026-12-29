// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The steps of one run as table rows, each with its attempts placed on the clock of the run. */

import type { TaskRun, WorkflowTrace } from "./activity-types";
import { duration, plural } from "./format.ts";
import { type Outcome, reasonWords, statusOutcome } from "./run-model.ts";

type Unit = WorkflowTrace["units"][number];
/** Where a bar starts and how long it is, in percent of the run. */
export interface Bar {
  from: number;
  length: number;
  outcome: Outcome;
  title: string;
}
export interface TimelineRow {
  key: string;
  label: string;
  /** A part of the step above it. */
  part: boolean;
  /** A step that has not begun, or was left out, has a word and no outcome. */
  outcome: Outcome | null;
  word: string;
  /** Why it failed, and how often it was tried. */
  note: string;
  durationMs: number | null;
  bars: Bar[];
}
export interface Timeline {
  rows: TimelineRow[];
  /** The length of the clock, or null when no start was recorded: the rows then have no bars. */
  spanMs: number | null;
}

const time = (value: string | null | undefined) => (value ? Date.parse(value) : Number.NaN);
const word = (status: string) =>
  ({ pending: "Not started", skipped: "Skipped", reused: "Reused" })[status] ?? "No result";
const join = (...parts: Array<string | false>) => parts.filter(Boolean).join(". ");

/**
 * One workflow run. akm records no start for a step, so its span is that of its units, and an attempt that is still
 * running ends at `now`. A step with one unit is one row; the units of a larger one follow it.
 */
export function workflowTimeline(trace: WorkflowTrace, now = Date.now()): Timeline {
  const steps = [...trace.steps].sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0));
  const known = new Set(steps.map((step) => step.id));
  const loose = trace.units.filter((unit) => !unit.stepId || !known.has(unit.stepId));
  const attemptsOf = (unit: Unit) =>
    // A unit with no attempts recorded (an older run) stands for its one attempt.
    (unit.attempts.length ? unit.attempts : [{ ...unit, attempt: 1 }]).flatMap((attempt) => {
      const from = time(attempt.startedAt);
      if (!Number.isFinite(from)) return [];
      const end = time(attempt.finishedAt);
      return [{ ...attempt, from, to: Math.max(from, Number.isFinite(end) ? end : now) }];
    });
  const all = trace.units.flatMap(attemptsOf);
  const start = Math.min(...all.map((attempt) => attempt.from));
  const span = Math.max(1000, Math.max(...all.map((attempt) => attempt.to)) - start);
  const percent = (ms: number) => Math.round((ms / span) * 1000) / 10;

  /** The attempts of one unit, each its own bar; of several units together, the time from the first to the last. */
  const measure = (units: Unit[], outcome: Outcome) => {
    const attempts = units.flatMap(attemptsOf);
    if (!attempts.length) return { durationMs: null, bars: [] };
    const from = Math.min(...attempts.map((attempt) => attempt.from));
    const to = Math.max(...attempts.map((attempt) => attempt.to));
    const bar = (at: number, end: number, ended: Outcome, ...title: string[]): Bar => ({
      from: percent(at - start),
      length: percent(end - at),
      outcome: ended,
      title: join(...title, duration(end - at)),
    });
    return {
      durationMs: to - from,
      bars:
        units.length > 1
          ? [bar(from, to, outcome)]
          : attempts.map((attempt) =>
              bar(
                attempt.from,
                attempt.to,
                statusOutcome(attempt.status),
                `Attempt ${attempt.attempt}`,
                reasonWords(attempt.failureReason),
              ),
            ),
    };
  };
  const note = (units: Unit[]) => {
    const failed = units.filter((unit) => unit.status === "failed");
    const [only] = units;
    if (units.length > 1)
      return join(
        `${units.filter((unit) => unit.status === "completed").length} of ${plural(units.length, "part")} done`,
        failed.length > 0 && `${failed.length} failed`,
      );
    return join(
      only?.status === "failed" && reasonWords(only.failureReason),
      (only?.attempts.length ?? 0) > 1 && plural(only?.attempts.length ?? 0, "attempt"),
    );
  };
  const row = (key: string, label: string, status: string, units: Unit[], part = false): TimelineRow => {
    // akm calls a step pending until it ends: one with work under way is running.
    const going = units.some((unit) => unit.status === "running");
    const outcome = going ? "running" : statusOutcome(status);
    const ended = outcome !== "unknown";
    return {
      key,
      label,
      part,
      outcome: ended ? outcome : null,
      word: ended ? "" : word(status),
      note: note(units),
      ...measure(units, outcome),
    };
  };
  const partLabel = (unit: Unit) => (unit.phase === "gate" ? `Check of ${unit.nodeId}` : unit.unitId);
  const rows = steps.flatMap((step, index) => {
    const units = trace.units.filter((unit) => unit.stepId === step.id);
    return [
      row(`step ${step.id}`, `${index + 1}. ${step.title || step.id}`, step.status, units),
      ...(units.length > 1
        ? units.map((unit) => row(`part ${unit.unitId}`, partLabel(unit), unit.status, [unit], true))
        : []),
    ];
  });
  rows.push(...loose.map((unit) => row(`part ${unit.unitId}`, partLabel(unit), unit.status, [unit])));
  return { rows, spanMs: all.length ? span : null };
}

/** The steps of a task run. akm records how long each took and no start, so there is no clock to draw. */
export function taskTimeline(steps: NonNullable<TaskRun["steps"]>): Timeline {
  return {
    spanMs: null,
    rows: steps.map((step, index) => {
      const outcome = statusOutcome(step.status);
      return {
        key: `${index}`,
        label: `${index + 1}. ${step.name}`,
        part: false,
        outcome: outcome === "unknown" ? null : outcome,
        word: outcome === "unknown" ? word(step.status) : "",
        note: join(
          step.status === "failed" && reasonWords(step.reason),
          step.attempts > 1 && plural(step.attempts, "attempt"),
        ),
        durationMs: step.status === "skipped" ? null : step.durationMs,
        bars: [],
      };
    }),
  };
}
