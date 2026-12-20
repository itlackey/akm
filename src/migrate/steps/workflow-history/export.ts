// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, you can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { openDatabase } from "../../../storage/database";
import { applyReadonlyPragmas } from "../../../storage/sqlite-pragmas";
import { fsyncDirectory } from "../../files";

const WORKFLOW_TABLES = [
  "workflow_runs",
  "workflow_run_steps",
  "workflow_run_units",
  "workflow_run_unit_attempts",
] as const;

function snapshotState(sourcePath: string, snapshotPath: string): void {
  fs.closeSync(fs.openSync(snapshotPath, "wx", 0o600));
  const source = openDatabase(sourcePath, { readonly: true, create: false });
  try {
    applyReadonlyPragmas(source);
    // The SQLite snapshot includes committed WAL frames and allows the archive
    // to be built without opening the original database in write mode.
    source.prepare("VACUUM INTO ?").run(snapshotPath);
  } finally {
    source.close();
  }
}

function buildArchive(snapshotPath: string, archivePath: string): Record<(typeof WORKFLOW_TABLES)[number], number> {
  fs.closeSync(fs.openSync(archivePath, "wx", 0o600));
  const archive = openDatabase(archivePath, { create: false });
  try {
    archive.prepare("ATTACH DATABASE ? AS snapshot").run(snapshotPath);
    const tableDefinition = archive.prepare<{ sql: string }>(
      "SELECT sql FROM snapshot.sqlite_schema WHERE type = 'table' AND name = ?",
    );
    return archive.transaction(() => {
      const rows = WORKFLOW_TABLES.map((table) => {
        const definition = tableDefinition.get(table);
        if (!definition) throw new Error(`Workflow history table ${table} is missing from state.db.`);
        archive.exec(definition.sql);
        // Copy inside SQLite so integer precision, embedded NULs, BLOBs, and
        // opaque JSON keep their stored representation.
        const { changes } = archive.run(`INSERT INTO main.${table} SELECT * FROM snapshot.${table} ORDER BY rowid`);
        return [table, Number(changes)] as const;
      });
      return Object.fromEntries(rows) as Record<(typeof WORKFLOW_TABLES)[number], number>;
    })();
  } finally {
    archive.close();
  }
}

async function digest(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function publishArchive(archivePath: string, outputPath: string): Promise<"created" | "unchanged"> {
  const fd = fs.openSync(archivePath, "r+");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  try {
    // A hard link publishes the complete file atomically and cannot replace
    // another export, the source database, or a symlink at the destination.
    fs.linkSync(archivePath, outputPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = fs.lstatSync(outputPath);
    if (
      !existing.isFile() ||
      (process.platform !== "win32" && (existing.mode & 0o077) !== 0) ||
      (await digest(archivePath)) !== (await digest(outputPath))
    ) {
      throw new Error(`Workflow history archive already exists at ${outputPath}. Choose a new output path.`);
    }
    fsyncDirectory(path.dirname(outputPath));
    return "unchanged";
  }
  fsyncDirectory(path.dirname(outputPath));
  return "created";
}

/** Make a standalone snapshot of the four workflow tables for inspection with SQLite. */
export async function exportWorkflowHistory(sourcePath: string, destination: string) {
  const outputPath = path.resolve(destination);
  const staging = fs.mkdtempSync(path.join(path.dirname(outputPath), ".akm-workflow-history-"));
  try {
    const snapshot = path.join(staging, "state.db");
    const archive = path.join(staging, "archive.sqlite");
    snapshotState(sourcePath, snapshot);
    const rows = buildArchive(snapshot, archive);
    return { outputPath, rows, status: await publishArchive(archive, outputPath) };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
