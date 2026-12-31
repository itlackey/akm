// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * #944 — `akm improve report --format text`. Renders the SAME fixed-width
 * table `formatUsageReportTable` produces for the end-of-run stderr summary
 * (`improve-cli.ts`), prefixed with which run(s) it covers.
 */

import type { ImproveUsageReport } from "../../commands/improve/improve-usage-report";
import type { TextFormatterEntry } from "./registry";

function renderFixedWidthTable(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const widths = headers.map((header, index) => Math.max(header.length, ...rows.map((row) => row[index]?.length ?? 0)));
  const renderRow = (cells: readonly string[]): string =>
    cells
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  return [renderRow(headers), ...rows.map(renderRow)];
}

/** The usage report as a fixed-width table; `notes` carry precision caveats (e.g. an older run recomputed from events). */
export function formatUsageReportTable(usageReport: ImproveUsageReport, notes?: readonly string[]): string {
  const lines: string[] = ["[improve] usage report (process x engine x model):"];
  if (usageReport.byProcessEngineModel.length === 0) {
    lines.push("  (no LLM calls recorded)");
  } else {
    const headers = ["process", "engine", "model", "calls", "failures", "promptTok", "complTok", "totalTok", "ms"];
    const rows = usageReport.byProcessEngineModel.map((row) => [
      row.process,
      row.engine,
      row.model,
      String(row.calls),
      String(row.failures),
      String(row.promptTokens),
      String(row.completionTokens),
      String(row.totalTokens),
      String(row.totalDurationMs),
    ]);
    for (const line of renderFixedWidthTable(headers, rows)) lines.push(`  ${line}`);
  }
  if (usageReport.noCalls.length > 0) {
    lines.push("[improve] enabled processes with zero calls:");
    const headers = ["process", "engine", "reason"];
    const rows = usageReport.noCalls.map((row) => [row.process, row.engine ?? "-", row.reason]);
    for (const line of renderFixedWidthTable(headers, rows)) lines.push(`  ${line}`);
  }
  for (const note of notes ?? []) lines.push(`  note: ${note}`);
  return lines.join("\n");
}

function formatImproveReportPlain(result: Record<string, unknown>): string | null {
  const usageReport = result.usageReport as ImproveUsageReport | undefined;
  if (!usageReport) return null;
  const lines: string[] = [];
  if (result.mode === "since") {
    const runIds = Array.isArray(result.runIds) ? (result.runIds as string[]) : [];
    lines.push(
      `[improve] report since ${String(result.since ?? "?")} (${runIds.length} run${runIds.length === 1 ? "" : "s"})`,
    );
  } else {
    lines.push(
      `[improve] report for run ${String(result.runId ?? "?")}${result.strategy ? ` (strategy: ${result.strategy})` : ""}`,
    );
  }
  lines.push(formatUsageReportTable(usageReport, result.notes as string[] | undefined));
  return lines.join("\n");
}

export const improveReportFormatters: TextFormatterEntry[] = [
  { command: "improve-report", handler: (r) => formatImproveReportPlain(r) },
];
