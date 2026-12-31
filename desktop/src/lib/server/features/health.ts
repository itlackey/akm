// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { activity } from "akm-cli/workspace";
import type { WebState } from "../web-access.js";

export type Checks = Pick<Awaited<ReturnType<typeof activity.health>>, "hardChecks" | "advisories">;
/** `probedAt` is when the network and the installed programs were last asked, `checkedAt` when the rest was looked at. */
export type HealthReport = Checks & { checkedAt: string; probedAt: string };
type Run = (options: { probe: boolean; signal: AbortSignal | undefined }) => Promise<Checks>;

const MINUTE = 60_000;
/** A page that asks after this long gets a new report. */
const LOCAL_MS = 10 * MINUTE;
/** The probes call every connection and GitHub, clone the plugins' catalogs and start programs, so they run less often. */
const PROBED_MS = 60 * MINUTE;
/** Checks that could not run are not tried again by every page that opens. */
const FAILED_MS = MINUTE;

const CONNECTIONS = "connections-and-harnesses";
type Rows = { rows?: Record<string, unknown>[] } | undefined;
/** The connections and harnesses as they are configured, without what they answered. */
const configured = ({ hardChecks, advisories }: Checks) =>
  JSON.stringify(
    ([...hardChecks, ...advisories].find(({ name }) => name === CONNECTIONS)?.evidence as Rows)?.rows?.map(
      ({ reachable: _reachable, error: _error, version: _version, ...row }) => row,
    ),
  );
/** Checks run without the probes, with what the probes last found where they did not look. */
function withProbes(checks: Checks, probed: HealthReport): Checks {
  const found = new Map([...probed.hardChecks, ...probed.advisories].map((check) => [check.name, check]));
  const fill = (list: Checks["hardChecks"]) =>
    list.map((check) =>
      check.name === CONNECTIONS || check.reason === "not-probed" ? (found.get(check.name) ?? check) : check,
    );
  return { hardChecks: fill(checks.hardChecks), advisories: fill(checks.advisories) };
}

/**
 * akm's checks, run in a process of their own and held here, so that opening a page starts none of them. Every page
 * that asks while they run waits for the same run. The last report is kept in `file` for the next start.
 */
export class HealthChecks {
  #run: Run;
  #file: string;
  #last: Promise<HealthReport | null>;
  #failed: { at: number; error: unknown; probe: boolean } | undefined;
  #running: Promise<HealthReport> | undefined;
  /** What has to be looked at again: nothing, what is on this computer, or the probes too. */
  #due: "" | "local" | "all" = "";

  constructor(run: Run, file: string) {
    this.#run = run;
    this.#file = file;
    this.#last = readFile(file, "utf8")
      .then((text) => JSON.parse(text))
      .then((kept) => (Array.isArray(kept?.hardChecks) && Array.isArray(kept.advisories) ? kept : null))
      .catch(() => null);
  }

  /** The last report, however old: what a page shows until it has {@link report}. */
  last(): Promise<HealthReport | null> {
    return this.#last;
  }

  /** The last report while it holds, else the one of a new run. */
  async report(): Promise<HealthReport> {
    const last = await this.#last;
    if (this.#running) return this.#running;
    if (!this.#due) {
      if (this.#failed && Date.now() - this.#failed.at < FAILED_MS) throw this.#failed.error;
      if (last && !this.#failed && Date.now() - Date.parse(last.checkedAt) < LOCAL_MS) return last;
    }
    this.#running = this.#check().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  /**
   * Something the checks look at has changed: the next report is of a new run, and one that is under way starts over.
   * `probes` when what the network or a program said may have changed too, or a person asked.
   */
  outdated(probes = false) {
    this.#due = probes || this.#due === "all" ? "all" : "local";
  }

  async #check(): Promise<HealthReport> {
    const signal = (globalThis as { __akmWeb?: WebState }).__akmWeb?.closing;
    let report = await this.#last;
    // What a run that failed had to probe is still to be probed.
    let probe = this.#failed?.probe ?? false;
    try {
      do {
        probe ||= this.#due === "all" || !report || Date.now() - Date.parse(report.probedAt) >= PROBED_MS;
        this.#due = "";
        let checks = await this.#run({ probe, signal });
        // Another connection, address or harness: what the last one answered says nothing about it.
        if (!probe && report && configured(checks) !== configured(report)) {
          probe = true;
          checks = await this.#run({ probe, signal });
        }
        if (!probe && report) checks = withProbes(checks, report);
        const checkedAt = new Date().toISOString();
        const { hardChecks, advisories } = checks;
        report = { hardChecks, advisories, checkedAt, probedAt: probe || !report ? checkedAt : report.probedAt };
        this.#last = Promise.resolve(report);
        probe = false;
      } while (this.#due);
    } catch (error) {
      this.#failed = { at: Date.now(), error, probe };
      throw error;
    }
    this.#failed = undefined;
    await this.#keep(report);
    return report;
  }

  async #keep(report: HealthReport) {
    try {
      await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
      await writeFile(`${this.#file}.tmp`, JSON.stringify(report), { mode: 0o600 });
      await rename(`${this.#file}.tmp`, this.#file);
    } catch {
      // Without it the next start shows no report until its first run ends.
    }
  }
}

export const healthChecks = new HealthChecks(
  (options) => activity.health(options),
  path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "akm-desktop", "checks.json"),
);
