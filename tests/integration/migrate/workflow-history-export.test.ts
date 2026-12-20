// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, you can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { exportWorkflowHistory } from "../../../src/migrate/steps/workflow-history/export";
import { type Database, openDatabase } from "../../../src/storage/database";
import { openStateDatabase } from "../../../src/storage/state-db";
import { makeSandboxDir } from "../../_helpers/sandbox";

const script = path.resolve(import.meta.dir, "../../../scripts/export-workflow-history.ts");
const floorSchema = fs.readFileSync(
  path.resolve(import.meta.dir, "../../fixtures/previous-release-corpus/state-v0.9.32.sql"),
  "utf8",
);
const expectedRows = {
  workflow_runs: 3,
  workflow_run_steps: 2,
  workflow_run_units: 2,
  workflow_run_unit_attempts: 3,
};

function seed(db: Database): void {
  db.exec(`
    INSERT INTO workflow_runs (
      id, workflow_ref, workflow_entry_id, workflow_title, status, params_json,
      created_at, updated_at, scope_key, plan_json, plan_ir_version, outputs_json
    ) VALUES (
      'parent', 'team//workflows/demo', 9007199254740993, 'Parent', 'completed', '{"p": "value"}',
      '2026-12-01', '2026-12-02', 'dir:v1:legacy', '{"irVersion":8}', 8, '{"last":"reply"}'
    );
    INSERT INTO workflow_runs (
      id, workflow_ref, workflow_title, status, created_at, updated_at, parent_run_id, parent_unit_id, invocation_key
    ) VALUES
      ('child', 'team//workflows/child', 'Child', 'blocked', '2026-12-01', '2026-12-02', 'parent', 'unit1', 'invoke'),
      ('other', 'team//workflows/demo', 'Other', 'active', '2026-12-02', '2026-12-02', NULL, NULL, NULL);
    INSERT INTO workflow_run_steps (
      run_id, step_id, step_title, instructions, sequence_index, status, summary
    ) VALUES
      ('parent', 'first', 'First', 'First instruction', 0, 'completed', CAST(X'410042' AS TEXT)),
      ('child', 'first', 'First', 'Child instruction', 0, 'blocked', NULL);
    INSERT INTO workflow_run_units (run_id, unit_id, step_id, node_id, status, result_json, attempts) VALUES
      ('parent', 'unit1', 'first', 'node1', 'completed', '{"payload":true}', 2),
      ('child', 'unit1', 'first', 'node1', 'failed', X'00FEFF', 1);
    INSERT INTO workflow_run_unit_attempts (
      run_id, unit_id, attempt, dispatch_id, step_id, node_id, phase, input_hash,
      status, started_at, claim_holder, claim_expires_at
    ) VALUES
      ('parent', 'unit1', 1, 'dispatch1', 'first', 'node1', 'unit', 'hash', 'failed', '2026-12-01', 'a', '2026-12-02'),
      ('parent', 'unit1', 2, 'dispatch2', 'first', 'node1', 'unit', 'hash', 'completed', '2026-12-01', 'a', '2026-12-02'),
      ('child', 'unit1', 1, 'dispatch3', 'first', 'node1', 'gate', 'hash', 'failed', '2026-12-01', 'b', '2026-12-02');
    INSERT INTO task_history (task_id, status, started_at) VALUES ('unrelated', 'completed', '2026-12-01');
  `);
}

function runExport(state: string, output: string) {
  return Bun.spawnSync([process.execPath, script, state, output], { stdout: "pipe", stderr: "pipe" });
}

describe("workflow history export", () => {
  test.each(["migration floor", "current release"])("archives %s data including committed WAL", (version) => {
    const { dir, cleanup } = makeSandboxDir("workflow-history");
    const statePath = path.join(dir, "state #.db");
    const outputPath = path.join(dir, "workflow-history.sqlite");
    const state = version === "migration floor" ? openDatabase(statePath) : openStateDatabase(statePath);
    try {
      if (version === "migration floor") state.exec(floorSchema);
      state.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
      seed(state);
      expect(fs.statSync(`${statePath}-wal`).size).toBeGreaterThan(0);
      const before = fs.readFileSync(statePath);
      const wal = fs.readFileSync(`${statePath}-wal`);
      state.exec("BEGIN IMMEDIATE; UPDATE workflow_runs SET status = 'failed'");
      const result = runExport(statePath, outputPath);
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString())).toEqual({ outputPath, rows: expectedRows, status: "created" });
      state.exec("ROLLBACK");

      const archive = openDatabase(outputPath, { readonly: true });
      try {
        const tables = archive.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all();
        expect(tables.map(({ name }) => name)).toEqual(Object.keys(expectedRows).sort());
        for (const table of Object.keys(expectedRows)) {
          const query = `SELECT * FROM ${table} ORDER BY rowid`;
          expect(archive.prepare(query).all()).toEqual(state.prepare(query).all());
        }
        expect(
          archive.prepare("SELECT CAST(workflow_entry_id AS TEXT) AS n FROM workflow_runs WHERE id = 'parent'").get(),
        ).toEqual({ n: "9007199254740993" });
        expect(
          archive.prepare("SELECT hex(summary) AS bytes FROM workflow_run_steps WHERE run_id = 'parent'").get(),
        ).toEqual({ bytes: "410042" });
        expect(
          archive.prepare("SELECT hex(result_json) AS bytes FROM workflow_run_units WHERE run_id = 'child'").get(),
        ).toEqual({ bytes: "00FEFF" });
        expect(archive.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally {
        archive.close();
      }

      if (process.platform !== "win32") expect(fs.statSync(outputPath).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(statePath)).toEqual(before);
      expect(fs.readFileSync(`${statePath}-wal`)).toEqual(wal);
      expect(state.prepare("SELECT task_id FROM task_history").all()).toEqual([{ task_id: "unrelated" }]);
    } finally {
      state.close();
      cleanup();
    }
  });

  test("keeps the first archive across retries and exports changed history to a fresh path", async () => {
    const { dir, cleanup } = makeSandboxDir("workflow-history-retry");
    const statePath = path.join(dir, "state.db");
    const outputPath = path.join(dir, "archive.sqlite");
    const state = openStateDatabase(statePath);
    try {
      const attempts = await Promise.all([
        exportWorkflowHistory(statePath, outputPath),
        exportWorkflowHistory(statePath, outputPath),
      ]);
      expect(attempts.map(({ status }) => status).sort()).toEqual(["created", "unchanged"]);
      expect(attempts[0]?.rows).toEqual({
        workflow_runs: 0,
        workflow_run_steps: 0,
        workflow_run_units: 0,
        workflow_run_unit_attempts: 0,
      });
      const before = fs.readFileSync(outputPath);

      seed(state);
      await expect(exportWorkflowHistory(statePath, outputPath)).rejects.toThrow("Choose a new output path");
      expect(fs.readFileSync(outputPath)).toEqual(before);
      expect(fs.readdirSync(dir).filter((name) => !name.startsWith("state.db"))).toEqual(["archive.sqlite"]);
      expect((await exportWorkflowHistory(statePath, path.join(dir, "later.sqlite"))).rows).toEqual(expectedRows);
    } finally {
      state.close();
      cleanup();
    }
  });

  test("fails closed if a workflow table is missing or the source does not exist", async () => {
    const { dir, cleanup } = makeSandboxDir("workflow-history-failure");
    const statePath = path.join(dir, "state.db");
    const outputPath = path.join(dir, "archive.sqlite");
    try {
      await expect(exportWorkflowHistory(statePath, outputPath)).rejects.toThrow();
      expect(fs.readdirSync(dir)).toEqual([]);
      const state = openStateDatabase(statePath);
      try {
        state.exec("PRAGMA journal_mode = DELETE; DROP TABLE workflow_run_unit_attempts");
      } finally {
        state.close();
      }
      await expect(exportWorkflowHistory(statePath, outputPath)).rejects.toThrow(
        "Workflow history table workflow_run_unit_attempts is missing",
      );
      expect(fs.readdirSync(dir)).toEqual(["state.db"]);
    } finally {
      cleanup();
    }
  });
});
