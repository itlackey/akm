// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createFixture } from "../scripts/fixture.mjs";
import { SHUTDOWN_WAIT_MS } from "../server/shutdown.mjs";

export const root = fileURLToPath(new URL("..", import.meta.url));
const appRoot = process.env.AKM_DESKTOP_TEST_APP_ROOT ?? root;
const read = (file) => readFile(file, "utf8");
/** Run the CLI against a fixture; returns its JSON result. */
export function akm(fixture, args, extraEnv = {}) {
  const stdout = execFileSync(process.execPath, [fixture.launcher, ...args, "--format", "json", "-q"], {
    env: { ...fixture.env, ...extraEnv },
    encoding: "utf8",
    timeout: 60000,
  });
  return JSON.parse(stdout);
}

/** Queue a pending proposal through the CLI. A stand-in agent returns `content`; no model runs. */
export async function propose(fixture, name, content) {
  const reply = path.join(fixture.root, `reply-${name}.json`);
  await writeFile(reply, JSON.stringify({ ref: `knowledge/${name}`, content }));
  return akm(fixture, ["proposal", "new", "knowledge", name, "--task", "synthetic", "--harness", "fake"], {
    AKM_FIXTURE_REPLY: reply,
  }).proposal.id;
}

const document = (title, body) =>
  `---\ntitle: ${title}\ndescription: Synthetic desktop acceptance test guidance\n---\n# ${title}\n\n${body}\n`;

async function seedProposals(fixture) {
  const note = await read(fixture.documentPath);
  return {
    stale: await propose(fixture, "restore-laptop", note.replace("checksum", "checksum and available space")),
    fresh: await propose(
      fixture,
      "recovery-checklist",
      document(
        "Recovery checklist",
        "Confirm the intended target disk before restoring. Preserve the original backup and verify its checksum. After restoring, verify that the new system boots and that the restored files can be opened. Record any failures before retrying.",
      ),
    ),
    reject: await propose(
      fixture,
      "review-example",
      document(
        "Review example",
        "This document is a synthetic proposal used to test manual rejection and reopening. Its contents have no authority over any real installation. A reviewer can inspect the proposed source, reject it with a reason, and reopen it without changing another document.",
      ),
    ),
  };
}

/** Real usage events from the CLI: searches (one with no result), a show, and feedback in both directions. */
function seedUsage(fixture) {
  for (const query of ["backup", "backup", "backup", "missing restore steps"]) akm(fixture, ["search", query]);
  akm(fixture, ["show", fixture.refs.document]);
  akm(fixture, ["feedback", fixture.refs.document, "--positive"]);
  akm(fixture, ["feedback", fixture.refs.memory, "--negative", "--reason", "Synthetic review evidence"]);
}

/** A state database akm has not recorded anything in yet: none. */
export async function noStateDatabase(fixture) {
  for (const suffix of ["", "-wal", "-shm"])
    await rm(path.join(fixture.env.AKM_DATA_DIR, `state.db${suffix}`), { force: true });
}
/** A state database an older akm wrote: the newest migration has not run on it. */
export async function oldStateDatabase(fixture) {
  const db = new DatabaseSync(path.join(fixture.env.AKM_DATA_DIR, "state.db"));
  db.exec("DELETE FROM schema_migrations WHERE rowid = (SELECT max(rowid) FROM schema_migrations)");
  db.close();
}

/**
 * Recorded runs, which no CLI command creates without a scheduler or a model: one failed task run and one improve run,
 * written into the state database the CLI made.
 */
function seedRuns(fixture) {
  const db = new DatabaseSync(path.join(fixture.env.AKM_DATA_DIR, "state.db"));
  const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();
  try {
    db.prepare(
      "INSERT INTO task_history (task_id, status, started_at, failed_at, target_kind, target_ref, metadata_json) VALUES (?, 'failed', ?, ?, 'agent', ?, ?)",
    ).run(
      "synthetic-failure",
      at(10),
      at(9),
      "personal//agents/recovery-reviewer",
      JSON.stringify({
        metadataVersion: 2,
        durationMs: 60000,
        detail: { reason: "timeout", error: "Synthetic timeout: no network request was made.", exitCode: 1 },
      }),
    );
    db.prepare(
      "INSERT INTO improve_runs (id, started_at, completed_at, bundle_id, scope_mode, ok, strategy, result_json) VALUES (?, ?, ?, ?, 'all', 1, 'default', ?)",
    ).run(
      "synthetic-improve",
      at(30),
      at(29),
      fixture.env.AKM_BUNDLE_DIR,
      JSON.stringify({
        usageReport: { byProcessEngineModel: [{ process: "reflect", calls: 3, failures: 0 }] },
        triage: { promoted: 2, rejected: 1, failed: 0 },
      }),
    );
  } finally {
    db.close();
  }
}

export const runViewIds = {
  failedWorkflow: "88888888-8888-4888-8888-888888888881",
  retriedWorkflow: "88888888-8888-4888-8888-888888888882",
  activeWorkflow: "88888888-8888-4888-8888-888888888883",
  failedImprove: "synthetic-improve-failed",
  oldImprove: "synthetic-improve-older",
  terminatedImprove: "synthetic-improve-terminated",
};

/**
 * Runs for the single-run views, written as akm's engines journal them: a failed improve run and the scheduled task
 * row that started within its minute, an improve run recorded without a usage report, task rows that failed, never
 * finished or started a workflow run, and three workflow runs (failed, retried to completion, still active). No
 * command creates these without a scheduler or a model.
 */
function seedRunViews(fixture) {
  const db = new DatabaseSync(path.join(fixture.env.AKM_DATA_DIR, "state.db"));
  const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString();
  const taskRun = (id, status, started, ended, detail, target = ["agent", "personal//agents/improver"]) =>
    db
      .prepare(
        "INSERT INTO task_history (task_id, status, started_at, completed_at, failed_at, target_kind, target_ref, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        status,
        at(started),
        status === "completed" ? at(ended) : null,
        status === "failed" ? at(ended) : null,
        target[0],
        target[1],
        JSON.stringify({
          metadataVersion: 2,
          trigger: id === "nightly-digest" ? "manual" : "schedule",
          ...(ended === null ? {} : { durationMs: (started - ended) * 60000 }),
          ...(detail ? { detail } : {}),
        }),
      );
  const improve = (id, minutesAgo, ok, report, extra = {}, changed = null) =>
    db
      .prepare(
        "INSERT INTO improve_runs (id, started_at, completed_at, bundle_id, scope_mode, ok, strategy, result_json, metrics_json) VALUES (?, ?, ?, ?, 'all', ?, 'default', ?, ?)",
      )
      .run(
        id,
        at(minutesAgo),
        at(minutesAgo - 4),
        fixture.env.AKM_BUNDLE_DIR,
        ok ? 1 : 0,
        JSON.stringify({ ...(report ? { usageReport: report } : {}), ...extra }),
        changed === null ? null : JSON.stringify({ acceptedCount: changed }),
      );
  try {
    improve(
      "synthetic-improve-a",
      60 * 5,
      true,
      {
        byProcessEngineModel: [
          { process: "reflect", calls: 6, failures: 0 },
          { process: "triage.judgment", calls: 3, failures: 0 },
        ],
      },
      {},
      12,
    );
    improve(
      "synthetic-improve-b",
      60 * 24 * 2,
      true,
      {
        byProcessEngineModel: [{ process: "reflect", calls: 4, failures: 1 }],
      },
      {},
      0,
    );
    improve(
      runViewIds.failedImprove,
      60 * 24 * 4,
      false,
      {
        byProcessEngineModel: [
          {
            process: "reflect",
            engine: "lab",
            model: "synthetic-model",
            calls: 5,
            failures: 3,
            promptTokens: 4000,
            completionTokens: 1000,
            totalTokens: 5000,
            usageCalls: 3,
          },
          { process: "consolidate", engine: "lab", model: "synthetic-model", calls: 2, failures: 2, usageCalls: 0 },
        ],
        noCalls: [{ process: "distill", reason: "no_signal" }],
      },
      {
        actions: [
          {
            ref: "memory:synthetic",
            mode: "reflect-failed",
            result: { ok: false, error: "Synthetic: model timed out" },
          },
        ],
      },
    );
    improve(runViewIds.oldImprove, 60 * 24 * 9, true, null);
    // A run older than the latest ten, recorded as stopped by a signal.
    for (let n = 0; n < 10; n++) improve(`synthetic-improve-filler-${n}`, 60 * 24 * (10 + n), true, null);
    improve(runViewIds.terminatedImprove, 60 * 24 * 40, false, null, {
      terminated: {
        reason: "SIGTERM",
        at: at(60 * 24 * 40 - 3),
        errorMessage: "Synthetic: stopped by the scheduler timeout",
      },
    });
    taskRun("akm-improve-frequent", "completed", 60 * 5 + 1, 60 * 5 - 5, null);
    taskRun("akm-improve-frequent", "completed", 60 * 24 * 2 + 1, 60 * 24 * 2 - 5, null);
    taskRun("akm-improve-frequent", "failed", 60 * 24 * 4 + 1, 60 * 24 * 4 - 5, {
      reason: "agent_failed",
      error: "Synthetic: the connection refused the request (no network call was made).",
      exitCode: 1,
    });
    taskRun("nightly-digest", "active", 60 * 24 * 3, null, null, ["workflow", "personal//workflows/digest"]);
    taskRun("weekly-review", "completed", 60 * 20, 60 * 20 - 3, { runId: runViewIds.retriedWorkflow }, [
      "workflow",
      "personal//workflows/release",
    ]);
    taskRun("weekly-review", "failed", 60 * 24 * 6, 60 * 24 * 6 - 1, { runId: runViewIds.failedWorkflow }, [
      "workflow",
      "personal//workflows/index",
    ]);
    const run = db.prepare(
      `INSERT INTO workflow_runs (id, workflow_ref, scope_key, workflow_entry_id, workflow_title, status, params_json,
         current_step_id, created_at, updated_at, completed_at, agent_harness)
       VALUES (?, ?, 'dir:v1:x', NULL, ?, ?, '{}', NULL, ?, ?, ?, 'claude')`,
    );
    const step = db.prepare(
      `INSERT INTO workflow_run_steps (run_id, step_id, step_title, instructions, completion_json, sequence_index, status)
       VALUES (?, ?, ?, '', '[]', ?, ?)`,
    );
    const unit = db.prepare(
      `INSERT INTO workflow_run_units (run_id, unit_id, step_id, node_id, phase, runner, status, tokens, failure_reason,
         started_at, finished_at, attempts, engine, model)
       VALUES (?, ?, ?, ?, 'unit', 'agent', ?, ?, ?, ?, ?, ?, ?, 'synthetic-model')`,
    );
    const attempt = db.prepare(
      `INSERT INTO workflow_run_unit_attempts (run_id, unit_id, attempt, dispatch_id, step_id, node_id, phase, runner,
         engine, model, input_hash, status, tokens, failure_reason, started_at, finished_at, claim_holder, claim_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 'unit', 'agent', ?, 'synthetic-model', 'h', ?, ?, ?, ?, ?, 'x', ?)`,
    );
    const addUnit = (runId, unitId, stepId, status, tokens, reason, from, to, engine, tries) => {
      unit.run(
        runId,
        unitId,
        stepId,
        unitId,
        status,
        tokens,
        reason,
        at(from),
        to === null ? null : at(to),
        tries.length,
        engine,
      );
      for (const [index, [state, used, why, start, end]] of tries.entries()) {
        attempt.run(
          runId,
          unitId,
          index + 1,
          `${runId}:${unitId}:${index + 1}`,
          stepId,
          unitId,
          engine,
          state,
          used,
          why,
          at(start),
          end === null ? null : at(end),
          at(0),
        );
      }
    };
    const day6 = 60 * 24 * 6;
    // A run that failed: the second step's only unit failed twice.
    run.run(
      runViewIds.failedWorkflow,
      "personal//workflows/index",
      "Nightly index",
      "failed",
      at(day6 + 8),
      at(day6),
      at(day6),
    );
    step.run(runViewIds.failedWorkflow, "scan", "Scan sources", 0, "completed");
    step.run(runViewIds.failedWorkflow, "build", "Build the index", 1, "failed");
    addUnit(runViewIds.failedWorkflow, "scan-1", "scan", "completed", 1200, null, day6 + 8, day6 + 5, "lab", [
      ["completed", 1200, null, day6 + 8, day6 + 5],
    ]);
    addUnit(runViewIds.failedWorkflow, "build-1", "build", "failed", 800, "provider_error", day6 + 5, day6, "cloud", [
      ["failed", 300, "provider_error", day6 + 5, day6 + 3],
      ["failed", 500, "provider_error", day6 + 3, day6],
    ]);
    // A run whose one unit failed once and then finished.
    run.run(
      runViewIds.retriedWorkflow,
      "personal//workflows/release",
      "Release check",
      "completed",
      at(60 * 20),
      at(60 * 20 - 3),
      at(60 * 20 - 3),
    );
    step.run(runViewIds.retriedWorkflow, "collect", "Collect changes", 0, "completed");
    addUnit(runViewIds.retriedWorkflow, "collect-1", "collect", "completed", 900, null, 60 * 20, 60 * 20 - 3, "lab", [
      ["failed", 200, "timeout", 60 * 20, 60 * 20 - 1],
      ["completed", 700, null, 60 * 20 - 1, 60 * 20 - 3],
    ]);
    // A run still going.
    run.run(runViewIds.activeWorkflow, "personal//workflows/digest", "Digest", "active", at(12), at(2), null);
    step.run(runViewIds.activeWorkflow, "gather", "Gather notes", 0, "pending");
    addUnit(runViewIds.activeWorkflow, "gather-1", "gather", "running", null, null, 12, null, "lab", [
      ["running", null, null, 12, null],
    ]);
  } finally {
    db.close();
  }
}

/** Stored embeddings for two documents, so Similar content has a match to score (no embedding model runs). */
function seedSimilarity(fixture) {
  const db = new DatabaseSync(path.join(fixture.env.AKM_DATA_DIR, "index.db"));
  try {
    db.prepare("INSERT OR REPLACE INTO index_meta (key, value) VALUES ('embeddingFingerprint', 'fixture')").run();
    for (const [ref, vector] of [
      [fixture.refs.document, [1, 0]],
      [fixture.refs.shared, [0.9, 0.1]],
    ]) {
      const { id } = db.prepare("SELECT id FROM entries WHERE item_ref = ?").get(ref);
      db.prepare("INSERT OR REPLACE INTO embeddings (id, embedding, model) VALUES (?, ?, 'fixture')").run(
        id,
        Buffer.from(new Float32Array(vector).buffer),
      );
    }
  } finally {
    db.close();
  }
}

/** Two projects and two connections (one with an object model and request options) in the fixture's config, for the Projects and Connections screens. */
export async function projectsAndConnections(fixture) {
  const file = path.join(fixture.root, "config/config.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  config.connections = {
    default: { endpoint: "http://127.0.0.1:9/v1", apiKey: "$SYNTH_KEY", models: { fast: "small" } },
    lab: {
      endpoint: "http://127.0.0.1:9/lab/v1",
      models: { summarize: "mid", judge: { model: "big", temperature: 0 } },
      top_p: 0.9,
    },
  };
  config.improve = { connection: "lab" };
  // A config this one extends, defining a connection that is only inherited.
  await writeFile(
    path.join(fixture.root, "base-config.json"),
    JSON.stringify({
      connections: { shared: { endpoint: "http://127.0.0.1:9/shared/v1", models: { fast: "base-small" } } },
    }),
  );
  config.extends = path.join(fixture.root, "base-config.json");
  config.projects = {
    docs: { paths: ["~/code/docs"], from: ["personal", "vendor"], filters: { project: "none-here" } },
    notes: { paths: ["~/notes"] },
  };
  await writeFile(file, JSON.stringify(config, null, 2));
}

/**
 * Open the app the way a launcher does (`server.url` leaves the browser with a session), then optionally go to a route.
 * `go` navigates inside the running app, so drafts and in-memory state survive, as a click on a link would.
 */
/** Tick or untick one of the library map's "Show" filters, opening its menu for the click. */
export async function pick(page, name) {
  const menu = page.locator("details.show");
  await menu.evaluate((el) => (el.open = true));
  await menu.locator("label", { hasText: name }).locator("input").click();
  await menu.evaluate((el) => (el.open = false));
}

export async function open(page, server, route) {
  await page.goto(server.url);
  if (route && route !== "/") await page.goto(server.origin + route);
}
/**
 * The server's answer to a POST to `pathname` (a string, or a RegExp a path must match). A write that runs akm (setup,
 * a move, a save and its index, a proposal decision) can outlast an assertion's wait on a loaded machine, so a test
 * that reads what the page says about a write waits for this first; the assertion and its wait stay as they were.
 */
export function answered(page, pathname) {
  return page.waitForResponse((response) => {
    const path = new URL(response.url()).pathname;
    return (
      response.request().method() === "POST" && (typeof pathname === "string" ? path === pathname : pathname.test(path))
    );
  });
}
/**
 * The document editor of `page` (or of a frame), used as a person does: `type` adds a paragraph at the end, `paste`
 * puts Markdown in place of the body, and `text` reads the whole file from the Text box. `body` is the Markdown editor.
 */
export function documentEditor(page) {
  const body = page.getByRole("group", { name: "Markdown editor", exact: true });
  const line = page.getByRole("button", { name: /^Properties, / });
  const box = page.getByRole("textbox", { name: "Markdown, with its properties", exact: true });
  const last = () => body.getByRole("textbox").last();
  /** The fields of the properties, which open on their line above the document. */
  const fields = async () => {
    if ((await line.getAttribute("aria-expanded")) === "false") await line.click();
    return page.getByRole("group", { name: "Properties", exact: true });
  };
  /** The whole file in one box, properties included. */
  const asText = async () => {
    await (await fields()).getByRole("button", { name: "Edit as text", exact: true }).click();
    await box.waitFor();
    return box;
  };
  return {
    body,
    fields,
    asText,
    async type(text) {
      await last().click();
      await last().press("Control+End");
      await last().press("Enter");
      await last().pressSequentially(text);
    },
    async paste(markdown) {
      await last().click();
      // The first press selects the block, the second the document.
      await last().press("Control+a");
      await last().press("Control+a");
      await body.evaluate((el, text) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
        const target = el.contains(document.activeElement) ? document.activeElement : el;
        target.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      }, markdown);
    },
    async text() {
      const text = await (await asText()).inputValue();
      await page.getByRole("button", { name: "Edit properties as fields" }).click();
      await body.waitFor();
      return text;
    },
  };
}
export function go(page, href) {
  return page.evaluate((href) => {
    const link = document.createElement("a");
    link.href = href;
    document.body.append(link);
    link.click();
    link.remove();
  }, href);
}

/**
 * Tab through `within` from its start until focus leaves it, and say of each stop where it sits against the stop
 * before it and whether its focus ring is cut. Both stops are measured at the same moment, so scrolling between them
 * does not matter. `moved` is "up" or "left" when the stop is above the one before, or left of it on the same row:
 * reading order and focus order have parted. `clipped` names the sides on which an ancestor cuts the ring where
 * scrolling that ancestor cannot bring it back.
 */
export async function tabStops(page, within, limit = 80) {
  await page.evaluate((within) => {
    const scope = document.querySelector(within);
    if (!scope.hasAttribute("tabindex")) scope.tabIndex = -1;
    scope.focus({ preventScroll: true });
    window.__previousStop = null;
  }, within);
  const stops = [];
  for (let step = 0; step < limit; step++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate((within) => {
      const el = document.activeElement;
      if (!el || el === document.body || !document.querySelector(within)?.contains(el)) return null;
      const rect = el.getBoundingClientRect();
      const previous = window.__previousStop?.isConnected ? window.__previousStop.getBoundingClientRect() : null;
      window.__previousStop = el;
      let moved = "";
      if (previous?.width) {
        if (rect.bottom <= previous.top + 1) moved = "up";
        else if (rect.top < previous.bottom && previous.top < rect.bottom && rect.right <= previous.left + 1)
          moved = "left";
      }
      // The ring is the outline, which reaches width + offset beyond the box; the top layer is never clipped.
      const style = getComputedStyle(el);
      const ring = style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      let clipped = "";
      if (ring > 0 && !el.closest(":popover-open, dialog[open]"))
        for (let node = el.parentElement; node && node !== document.documentElement; node = node.parentElement) {
          const overflow = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          const across = overflow.overflowX !== "visible" && node.scrollWidth <= node.clientWidth;
          const down = overflow.overflowY !== "visible" && node.scrollHeight <= node.clientHeight;
          const cut = [
            ["left", across && box.left - (rect.left - ring)],
            ["right", across && rect.right + ring - box.right],
            ["top", down && box.top - (rect.top - ring)],
            ["bottom", down && rect.bottom + ring - box.bottom],
          ].filter(([, px]) => px > 1);
          if (cut.length) {
            clipped = cut.map(([side, px]) => `${side} ${Math.round(px)}px`).join(", ");
            break;
          }
        }
      const name = (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
      return { name: `${el.tagName.toLowerCase()} "${name}"`, moved, clipped };
    }, within);
    if (!stop) break;
    stops.push(stop);
  }
  return stops;
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = /** @type {net.AddressInfo} */ (probe.address());
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/**
 * Runs `launch(port)` with a port that was free. Another test file's server may take it before this one binds, and the
 * server then exits with EADDRINUSE: `launch` runs again on a fresh port, at most 3 times. Any other failure, and the
 * last one, is thrown as it is, so `launch` must put the server's stderr in the error it throws.
 */
export async function withFreePort(launch) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await launch(await freePort());
    } catch (error) {
      if (attempt >= 3 || !String(error?.message).includes("EADDRINUSE")) throw error;
    }
  }
}

export async function launchFixture({
  proposals = false,
  metrics = false,
  runViews = false,
  similarity = false,
  assetCount = 0,
  git = false,
  empty = false,
  execArgv = [],
  configureFixture,
  login = true,
} = {}) {
  const fixture = await createFixture({ assetCount, git, empty, packageRoot: appRoot });
  if (configureFixture) await configureFixture(fixture);
  if (proposals) fixture.proposals = await seedProposals(fixture);
  if (metrics) {
    seedUsage(fixture);
    seedRuns(fixture);
  }
  if (runViews) seedRunViews(fixture);
  if (similarity) seedSimilarity(fixture);
  const secret = randomBytes(32).toString("hex");
  const child = fork(path.join(appRoot, "server/server.mjs"), [], {
    env: { ...fixture.env, AKM_WEB_SECRET: secret },
    execArgv,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let logs = "";
  child.stderr.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stdout.on("data", (chunk) => {
    logs += chunk.toString();
  });
  /** @type {import("node:http").Server | undefined} */
  let door;
  async function stop() {
    door?.close();
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      if (child.connected) child.send("shutdown");
      else child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), SHUTDOWN_WAIT_MS);
      await exited;
      clearTimeout(timer);
    }
    await fixture.cleanup();
  }
  try {
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${logs}`)), 45000);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited ${code}: ${logs}`));
      });
      child.on("message", (message) => {
        if (message.type === "ready") {
          clearTimeout(timer);
          resolve(message);
        }
      });
    });
    // Log in through the login form, as a person does. The session cookie is what `call` and `server.cookie` use.
    // `login: false` is for a test whose origin is not the server's own address (a proxy): it logs in itself.
    let cookie;
    let url = ready.origin;
    if (login) {
      const response = await fetch(`${ready.origin}/api/session`, {
        method: "POST",
        redirect: "manual",
        headers: { Origin: ready.origin, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ secret }),
      });
      assert.equal(response.status, 303);
      const setCookie = response.headers.get("set-cookie");
      assert.ok(setCookie, `Login must set a cookie. ${logs}`);
      cookie = setCookie.split(";")[0];
      const session = cookie;
      // `url` is where a test's browser starts. A cookie is shared by every port of a host, so this stand-in for a
      // launcher gives any new browser context the session above and sends it on to the app, as Desktop's window has.
      door = http.createServer((_req, res) => {
        res.writeHead(302, {
          "Set-Cookie": `${session}; Path=/; HttpOnly; SameSite=Strict`,
          Location: `${ready.origin}/`,
        });
        res.end();
      });
      await new Promise((resolve) => door.listen(0, "127.0.0.1", resolve));
      url = `http://127.0.0.1:${door.address().port}/`;
    }
    const call = async (pathname, body) => {
      const response = await fetch(`${ready.origin}${pathname}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          cookie,
          ...(body === undefined ? {} : { origin: ready.origin, "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
    return {
      ...fixture,
      ...ready,
      url,
      secret,
      headers: { Authorization: `Bearer ${secret}` },
      child,
      call,
      cookie,
      logs: () => logs,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Choose an appearance ("Same as the system", "Light" or "Dark") in the menu behind the icon in the sidebar. */
export async function pickTheme(page, name) {
  await page.getByRole("button", { name: /^Appearance/ }).click();
  await page.locator("#appearance").getByRole("button", { name }).click();
}
