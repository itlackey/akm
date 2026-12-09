// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `assetEngineKeys` step: `engine:` on command and agent frontmatter,
 * workflow files and task sources becomes `connection:` or `harness:`, by the
 * kind of thing the name is now. The names an engine had before the `engines`
 * form was converted come from that step's result (`engineTargets`: `lab` may now
 * be `default`), and are kept in the data directory (`src/migrate/steps/config-file/retired-engines.ts`)
 * until a re-read of the files finds no `engine:` key that still names an old engine
 * (a skipped file, or a block of a rewritten file that is spelled in a style the
 * splice does not write), so a read-only bundle's asset that becomes writable, or a
 * retry after the config has been rewritten, is written under the same names; a name
 * it does not know is looked up in the configuration as it stands; a name that is
 * neither a connection nor a harness is written as a harness, with a note.
 */

import { randomUUID } from "node:crypto";
import path from "node:path";
import { detectAdapterId } from "../../../core/adapter/detect-adapter";
import { type AkmConfig, loadConfig, resetConfigCache } from "../../../core/config/config";
import { retiredEngineTargets } from "../../../core/config/config-file-forms";
import { withConfigLock } from "../../../core/config/config-io";
import { getDataDir } from "../../../core/paths";
import { bundleRoots, commitRewrittenFiles } from "../../bundle-roots";
// engine-keys depends on config-file: it reads, then removes, the old engine names the config step remembers.
import { type EngineTargets, forgetEngineTargets } from "../config-file/retired-engines";
import { applyEngineKeysPlan, type EngineKeyRoot, inspectEngineKeyFiles } from "./engine-key-files";
import {
  type EngineKeyOutcome,
  type EngineKeyResolution,
  type EngineKeyRewrite,
  pendingEngineKeys,
  planEngineKeys,
  type ResolveEngineKey,
} from "./engine-key-planner";

export interface EngineKeyFileSummary {
  filePath: string;
  status: "changed" | "skipped";
  beforeHash: string;
  afterHash?: string;
  rewrites?: readonly EngineKeyRewrite[];
  notes?: readonly string[];
  reason?: string;
}

export interface EngineKeysSummary {
  schemaVersion: 1;
  changed: number;
  skipped: number;
  files: EngineKeyFileSummary[];
  /** Present after a real apply that rewrote at least one file: the run's backup directory. */
  backupPath?: string;
  /** Present with `backupPath`: how many files were rewritten. */
  applied?: number;
  /** Present on the run that forgets the old engine names: which flag now reaches each one that was renamed. */
  notes?: readonly string[];
}

export interface EngineKeysMigrationStatus {
  schemaVersion: 1;
  status: "current" | "ready";
  assetEngineKeys: EngineKeysSummary;
}

/** What each old engine name now is: what the conversion made of it, else what the configuration holds. */
function resolverFor(config: AkmConfig, targets: EngineTargets = {}): ResolveEngineKey {
  return (engine): EngineKeyResolution => {
    const converted = targets[engine];
    if (converted) {
      return "connection" in converted
        ? { key: "connection", name: converted.connection }
        : { key: "harness", name: converted.harness };
    }
    if (Object.hasOwn(config.connections ?? {}, engine)) return { key: "connection", name: engine };
    if (Object.hasOwn(config.harnesses ?? {}, engine)) return { key: "harness", name: engine };
    return {
      key: "harness",
      name: engine,
      note: `engine "${engine}" is neither a configured connection nor a harness, so it is written as a harness; check it.`,
    };
  };
}

function summarize(files: readonly EngineKeyOutcome[]): EngineKeysSummary {
  const rows: EngineKeyFileSummary[] = files.flatMap((file): EngineKeyFileSummary[] => {
    if (file.status === "changed") {
      return [
        {
          filePath: file.filePath,
          status: "changed",
          beforeHash: file.beforeHash,
          afterHash: file.afterHash,
          rewrites: file.rewrites,
          ...(file.notes.length > 0 ? { notes: file.notes } : {}),
        },
      ];
    }
    return file.status === "skipped"
      ? [{ filePath: file.filePath, status: "skipped", beforeHash: file.beforeHash, reason: file.reason }]
      : [];
  });
  return {
    schemaVersion: 1,
    changed: rows.filter((row) => row.status === "changed").length,
    skipped: rows.filter((row) => row.status === "skipped").length,
    files: rows,
  };
}

/** The old engine names in play: this run's conversion, else the live config's, else the ones an earlier run remembered. */
function knownTargets(targets?: EngineTargets): EngineTargets {
  return targets && Object.keys(targets).length > 0 ? targets : retiredEngineTargets();
}

/** Every root the runtime reads assets from, with the adapter it reads each with: the configured one, else the detected one. */
function assetRoots(config: AkmConfig): EngineKeyRoot[] {
  return bundleRoots(config).map((root) => ({ ...root, adapter: root.adapter ?? detectAdapterId(root.root) }));
}

/** What an `engine:` key names now, as this step rewrites it: for the version 5 task step, which runs before it. */
export function engineKeyResolver(targets?: EngineTargets): ResolveEngineKey {
  resetConfigCache();
  return resolverFor(loadConfig(), knownTargets(targets));
}

function plan(targets?: EngineTargets) {
  resetConfigCache();
  const config = loadConfig();
  return planEngineKeys(inspectEngineKeyFiles(assetRoots(config)), resolverFor(config, knownTargets(targets)));
}

/**
 * Forget the old engine names, which nothing reads once no `engine:` key names one. From then on `--engine <old name>`
 * reaches only a connection or harness of that name, so a script that passes a renamed engine must change: one note
 * says which flag now reaches each.
 */
function forgetOldNames(known: EngineTargets): readonly string[] {
  forgetEngineTargets();
  const renamed = Object.entries(known).flatMap(([engine, target]) => {
    const name = "connection" in target ? target.connection : target.harness;
    const flag = "connection" in target ? "--connection" : "--harness";
    return name === engine ? [] : [`--engine ${engine} is now ${flag} ${name}`];
  });
  return renamed.length === 0
    ? []
    : [
        `--engine no longer reaches an engine by its old name, only a connection or harness of that name. A script or scheduled command that passes one of these must change: ${renamed.join("; ")}.`,
      ];
}

function statusOf(summary: EngineKeysSummary): EngineKeysMigrationStatus {
  return { schemaVersion: 1, status: summary.changed > 0 ? "ready" : "current", assetEngineKeys: summary };
}

/** Read-only: what `apply` would rewrite. */
export function inspectEngineKeysMigration(targets?: EngineTargets): EngineKeysMigrationStatus {
  return statusOf(summarize(plan(targets).files));
}

/** Rewrite every `engine:` key found, under one backup directory for the run. */
export function applyEngineKeysMigration(targets?: EngineTargets): EngineKeysMigrationStatus {
  return withConfigLock(() => {
    const before = plan(targets);
    const summary = summarize(before.files);
    if (summary.changed === 0) {
      const notes = pendingEngineKeys(before) === 0 ? forgetOldNames(knownTargets(targets)) : [];
      return statusOf(notes.length > 0 ? { ...summary, notes } : summary);
    }
    const backupPath = path.join(getDataDir(), "backups", "asset-engine-keys", `${Date.now()}-${randomUUID()}`);
    const { rewritten, conflicts } = applyEngineKeysPlan(before, { backupRoot: backupPath });
    commitRewrittenFiles(rewritten, "assetEngineKeys");
    // A file that changed since it was planned was left as it is; the report says so, and a run again plans it afresh.
    const files = summary.files.map(
      (file): EngineKeyFileSummary =>
        conflicts.includes(file.filePath)
          ? {
              filePath: file.filePath,
              status: "skipped",
              beforeHash: file.beforeHash,
              reason: "it changed after it was planned, so it was left as it is; run again to plan it afresh",
            }
          : file,
    );
    const left = files.filter((file) => file.status === "skipped").length;
    // The old names go only when the files, read again, no longer have an `engine:` key that names one: a file
    // rewritten in part (a block scalar the splice cannot write) or changed since it was planned still does.
    const notes = pendingEngineKeys(plan(targets)) === 0 ? forgetOldNames(knownTargets(targets)) : [];
    // The report keeps what was rewritten, notes included.
    return {
      schemaVersion: 1,
      status: conflicts.length > 0 ? "ready" : "current",
      assetEngineKeys: {
        ...summary,
        files,
        changed: summary.changed - conflicts.length,
        skipped: left,
        backupPath,
        applied: rewritten.length,
        ...(notes.length > 0 ? { notes } : {}),
      },
    };
  });
}
