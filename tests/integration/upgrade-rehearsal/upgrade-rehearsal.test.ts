// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * RUNTIME-03/ORG-03: this suite installs the PREVIOUS published `akm-cli`
 * release as a real global npm package (real `npm pack` / `npm install
 * --global` into a throwaway prefix), uses it to build a realistic home
 * (five bundle kinds, scheduled tasks, a synced fake crontab), then installs
 * the CANDIDATE build OVER that same prefix — an in-place swap, the same
 * thing a real `npm i -g akm-cli@…`/`bun add -g` upgrade does — and drives
 * the candidate against the home, and finally a separate untouched copy of
 * the previous release back against the candidate-written home. It shells
 * out to real `npm`/`git` subprocesses, spawns real installed binaries, and
 * serves local HTTP fixtures — it belongs in the integration target, not the
 * unit target, which must stay hermetic and host-independent.
 *
 * Gated behind `AKM_UPGRADE_REHEARSAL=1` (unset: logs one line and skips).
 * See docs/architecture/testing/testing-workflow.md's "Upgrade rehearsal
 * gate" subsection (under "Upgrade Regression Coverage") for how to run
 * this locally and its env overrides.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gte as semverGte } from "semver";
import { globalPackageDir } from "../../../scripts/package-install";
import { openDatabase } from "../../../src/storage/database";
import { resolveCandidateTarball } from "./candidate";
import { requireUpgradeRehearsalCapabilities } from "./gate";
import { buildHome, INLINE_SCHEDULER_ROWS_SINCE, type UpgradeHome } from "./home";
import { installAkmFromRegistry, installAkmTarball, type RunResult, runLauncher } from "./install";
import { serveCandidateRegistry } from "./npm-fixture-registry";
import { fetchPreviousReleaseTarball, resolveUpgradeOriginVersion, upgradeOrigins } from "./previous-release";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const REQUESTED = process.env.AKM_UPGRADE_REHEARSAL === "1";
// The first release that records CLI usage in metrics.db (`cli_usage_*`).
const CLI_USAGE_CAPTURE_SINCE = "0.10.261119";
// The first release that reads the index generation the candidate writes (26). An older one refuses that index, by
// design, with INDEX_SCHEMA_INCOMPATIBLE.
const READS_CANDIDATE_INDEX_SINCE = "0.9.17-alpha.8";
// The oldest origin here that hashes a directory as the candidate does (`BundleAdapter.version`): from it on, an older
// akm that shares the index (a harness plugin's bundled copy) and the candidate skip each other's directories.
const SHARES_DIRECTORY_HASH_SINCE = "0.10.261134";
// The first release that files a directory as the candidate does (`INDEX_CONTENT_VERSION` 1): the candidate has nothing
// to read again in a directory that akm filed.
const FILES_AS_CANDIDATE_SINCE = "0.10.261214";
// The Release matrix (.github/workflows/release.yml's upgrade-rehearsal job) runs each
// upgradeOrigins() entry in its own parallel job by setting this to one
// origin; unset (local dev) runs every origin's describe block in this one
// process.
const ORIGIN_FILTER = process.env.AKM_UPGRADE_REHEARSAL_ORIGIN?.trim();

if (!REQUESTED) {
  console.log("AKM_UPGRADE_REHEARSAL is not set to 1 — skipping the upgrade rehearsal gate.");
}

function skipOrigin(origin: string): boolean {
  return !REQUESTED || (Boolean(ORIGIN_FILTER) && ORIGIN_FILTER !== origin);
}

requireUpgradeRehearsalCapabilities({
  requested: REQUESTED,
  npmAvailable: Bun.which("npm") !== null,
  candidateTarballProvided: Boolean(process.env.AKM_CANDIDATE_TARBALL?.trim()),
  distCliExists: fs.existsSync(path.join(REPO_ROOT, "dist", "cli.js")),
});

/** The first file called `name` under `dir`, or undefined. */
function findFile(dir: string, name: string): string | undefined {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return full;
    if (entry.isDirectory()) {
      const found = findFile(full, name);
      if (found) return found;
    }
  }
  return undefined;
}

/** The first `node` on PATH that is Node itself, not a link to Bun (Bun installs one as `~/.bun/bin/node`). */
function realNode(env: NodeJS.ProcessEnv): string {
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, "node");
    if (fs.existsSync(candidate) && !path.basename(fs.realpathSync(candidate)).startsWith("bun")) return candidate;
  }
  throw new Error("No Node on PATH: the old upgrader's Node branch needs one");
}

/**
 * Every file under `root` by its path, with its content's hash (a symlink: its target). Left out: `metrics.db`, where
 * every CLI invocation records itself (`cli_usage_*`).
 */
function hashTree(root: string): Map<string, string> {
  const hashes = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "metrics.db") continue;
      else if (entry.isSymbolicLink()) hashes.set(full, `-> ${fs.readlinkSync(full)}`);
      else hashes.set(full, createHash("sha256").update(fs.readFileSync(full)).digest("hex"));
    }
  };
  walk(root);
  return hashes;
}

/** The paths whose hash differs between two {@link hashTree} results, or that only one has. */
function changedPaths(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key)).sort();
}

function candidatePackageVersion(): string {
  const raw = fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8");
  const version = (JSON.parse(raw) as { version?: string }).version;
  if (!version) throw new Error("package.json has no version");
  return version;
}

/**
 * Where a row's akm arguments start, after its launcher: `--scheduler-context` (0.9), `task run <ref>`,
 * `task dispatch`, or `run <ref> --scheduled`. A launcher can hold a `run` of its own (`bun run`), so a bare `run`
 * counts only when `--scheduled` follows its ref.
 */
function akmArgsStart(words: string[]): number {
  return words.findIndex(
    (word, at) =>
      word === "--scheduler-context" ||
      (word === "task" && (words[at + 1] === "run" || words[at + 1] === "dispatch")) ||
      (word === "run" && words[at + 2] === "--scheduled"),
  );
}

/** A row's command without the leading `NAME=value` assignments it sets for itself. */
function withoutAssignments(words: string[]): string[] {
  const start = words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  return start === -1 ? [] : words.slice(start);
}

/** Extract a scheduled task's generated `akm task run …` command tail from the fake crontab. */
function extractCronCommandContaining(crontab: string, needle: string): string {
  const lines = crontab.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    if (!/^# akm:task .+ BEGIN$/.test(lines[index] ?? "")) continue;
    const body = lines[index + 1] ?? "";
    if (!body.includes(needle)) continue;
    const match = body.match(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/);
    if (match) return match[1] as string;
  }
  throw new Error(`No crontab entry's command references ${JSON.stringify(needle)}:\n${crontab}`);
}

for (const origin of upgradeOrigins()) {
  describe.skipIf(skipOrigin(origin))(`upgrade rehearsal: candidate against a ${origin}-built home`, () => {
    let workRoot: string;
    let previousVersion: string;
    let previousLauncher: string;
    let candidateLauncher: string;
    let livePrefix: string;
    let candidateVersion: string;
    /** Whether the previous release already writes the inline scheduler row the candidate writes. */
    let originWritesInlineRows: boolean;
    /** Whether the previous release reads the candidate's index (see READS_CANDIDATE_INDEX_SINCE). */
    let originReadsIndex: boolean;
    let home: UpgradeHome;
    /** `migrate apply`'s plan, from test 3. */
    let applied: { status?: string; assetEngineKeys?: { notes?: string[] } };

    beforeAll(async () => {
      workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "akm-upgrade-rehearsal-"));
      const cacheRoot = path.join(os.tmpdir(), "akm-upgrade-rehearsal");
      fs.mkdirSync(cacheRoot, { recursive: true });

      candidateVersion = candidatePackageVersion();
      previousVersion = await resolveUpgradeOriginVersion(origin, candidateVersion);
      originWritesInlineRows = semverGte(previousVersion, INLINE_SCHEDULER_ROWS_SINCE);
      originReadsIndex = semverGte(previousVersion, READS_CANDIDATE_INDEX_SINCE);

      const [previousTarball, candidateTarball] = await Promise.all([
        fetchPreviousReleaseTarball(previousVersion, cacheRoot),
        resolveCandidateTarball(REPO_ROOT, workRoot),
      ]);

      const prefixRoot = path.join(workRoot, "prefixes");
      fs.mkdirSync(prefixRoot, { recursive: true });

      // Install the previous release into TWO prefixes: `live`, which the
      // candidate is installed OVER in place below (the same prefix a real
      // `npm i -g akm-cli@…`/`bun add -g` upgrade replaces), and an untouched
      // `previous-readback` copy that step 11 drives against the
      // candidate-written home. One after the other: onnxruntime-node's
      // postinstall extracts into a tmpdir named only by `Date.now()`, so two
      // concurrent installs can share it and one deletes the other's files.
      const liveInstall = await installAkmTarball(previousTarball, prefixRoot, "live", previousVersion);
      const previousReadbackInstall = await installAkmTarball(
        previousTarball,
        prefixRoot,
        "previous-readback",
        previousVersion,
      );
      previousLauncher = previousReadbackInstall.launcher;

      home = await buildHome(liveInstall.launcher, liveInstall.version, path.join(workRoot, "home"));
      // Surfaced (not silently dropped) rather than left as an unread field.
      console.log(`upgrade-rehearsal home deviations:\n- ${home.deviations.join("\n- ")}`);

      // Install the CANDIDATE over `live`, in the SAME prefix, as the origin's
      // own `akm upgrade` does: `npm install -g akm-cli@latest`, from a local
      // registry that publishes the candidate as the latest release. An in-place
      // swap, not a side-by-side install. Scheduler rows the previous release
      // wrote while building the home embed a launcher path inside `live`;
      // that path does not change across this swap, which is exactly what
      // lets step 6's plain `task sync` (no `--rebind`) leave them alone and
      // still have them run the candidate.
      const registry = serveCandidateRegistry("akm-cli", candidateVersion, candidateTarball);
      try {
        const candidateInstall = await installAkmFromRegistry(registry.url, prefixRoot, "live", candidateVersion);
        candidateLauncher = candidateInstall.launcher;
        livePrefix = candidateInstall.prefix;
      } finally {
        registry.close();
      }
    }, 900_000);

    afterAll(() => {
      if (workRoot) fs.rmSync(workRoot, { recursive: true, force: true });
    });

    /** The origin read the candidate's index, or, older than that index, refused it with its code: never a crash. */
    function expectIndexRead(result: RunResult, label: string): void {
      if (originReadsIndex) {
        expect(result.status, `${label}: ${result.stderr}`).toBe(0);
        return;
      }
      expect(result.status, `${label}: ${result.stderr}`).toBe(78);
      expect(result.stderr, label).toContain('"code": "INDEX_SCHEMA_INCOMPATIBLE"');
    }

    test("0. scheduled-a's generated cron command survives the upgrade with no manual step: it runs the candidate before any `migrate` call, and `migrate status` then reports current for every host-local section", async () => {
      // Runs BEFORE test 2/3's own `migrate status`/`apply` calls: a scheduled
      // task must survive an upgrade by ANY install method with no human ever
      // running `akm migrate apply` first — the candidate reads what the old
      // release wrote.
      const crontab = fs.readFileSync(home.fakeCrontab, "utf8");
      // A release before INLINE_SCHEDULER_ROWS_SINCE wrote rows that name a `--scheduler-context` descriptor; a
      // release since then wrote inline rows.
      if (originWritesInlineRows) {
        expect(crontab).not.toContain("--scheduler-context");
        for (const id of [home.taskIds.a, home.taskIds.b]) {
          const row = extractCronCommandContaining(crontab, id);
          expect(row.startsWith(`AKM_BUNDLE_DIR=${home.stashDir} `), row).toBe(true);
        }
      } else {
        expect(crontab).toContain("--scheduler-context");
      }
      const command = extractCronCommandContaining(crontab, home.taskIds.a);
      const executed = await runLauncher("/bin/sh", ["-c", command], home.env);
      expect(executed.status, executed.stderr).toBe(0);
    });

    test("1. candidate --version prints the candidate version", async () => {
      const result = await runLauncher(candidateLauncher, ["--version"], home.env);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(candidateVersion);
    });

    test("2. candidate migrate status is current or ready with no blockers", async () => {
      const result = await runLauncher(candidateLauncher, ["migrate", "status"], home.env);
      expect(result.status, result.stderr).toBe(0);
      const plan = JSON.parse(result.stdout) as {
        status?: string;
        blockers?: string[];
        scheduler?: { rows?: string[] };
      };
      expect(["current", "ready"]).toContain(plan.status ?? "");
      expect(plan.blockers ?? []).toEqual([]);
      // Every per-task row the origin wrote moves to the dispatch row, the ones it left disabled included.
      expect([...(plan.scheduler?.rows ?? [])].sort()).toEqual(
        [home.taskIds.a, home.taskIds.b, ...home.disabledRows].sort(),
      );
    });

    test("2b. before `migrate apply` the origin model config loads; only the 0.9 engines form warns about migration", async () => {
      const info = await runLauncher(candidateLauncher, ["info"], home.env);
      expect(info.status, info.stderr).toBe(0);
      const warnings = info.stderr
        .split("\n")
        .filter((line) => line.includes("uses the retired engines/defaults form"));
      if (origin === "0.9.32") expect(home.modelConfig.legacyEngines).toBeDefined();
      expect(warnings).toHaveLength(home.modelConfig.legacyEngines ? 1 : 0);
      if (home.modelConfig.legacyEngines) expect(warnings[0]).toContain("akm migrate apply");
      const rows = (JSON.parse(info.stdout) as { connectionsAndHarnesses?: { type?: string; name?: string }[] })
        .connectionsAndHarnesses;
      const named = (rows ?? []).filter((row) => row.name).map((row) => `${row.type} ${row.name}`);
      // The `opencode-sdk` engine `defaults.engine` named is the user's own OpenCode: the harness called `default`.
      expect(named).toEqual(["connection default", "harness claude", "harness default"]);
    });

    test("3. the old `akm upgrade`'s migrator call migrates the home: one JSON line, ready, and `migrate status` then reports current", async () => {
      // After its install, the origin's `akm upgrade` spawns `<its runtime> <package>/dist/scripts/akm-migrate.js apply`
      // (`akm-migrate-node.js` under Node) with its own environment, and reads stdout as one JSON plan:
      // v0.9.15 src/commands/migration-tool.ts:10-18 and :50-54, src/commands/sources/self-update.ts:456-473;
      // v0.10.261138 src/commands/migration-tool.ts:10-19 and :81-85 (adds AKM_MIGRATE_OUTCOME=1),
      // src/commands/sources/self-update.ts:513-530. It runs in the old process after the install replaced the
      // package, so the path is the candidate's. Under Bun here; test 3c runs the Node entry.
      const entry = path.join(globalPackageDir(livePrefix, "akm-cli"), "dist", "scripts", "akm-migrate.js");
      const apply = await runLauncher(process.execPath, [entry, "apply"], { ...home.env, AKM_MIGRATE_OUTCOME: "1" });
      expect(apply.status, apply.stderr).toBe(0);
      const line = apply.stdout.trim();
      expect(line.split("\n")).toHaveLength(1);
      applied = JSON.parse(line) as typeof applied;
      // The statuses the old upgrader takes as a migration that ran (`blocked` fails the upgrade).
      expect(["ready", "current"]).toContain(applied.status ?? "");

      // `home.ts` writes `experimental.workflowEngine` into config.json to
      // model a value carried over from 0.9.15 (see its comment) — this is
      // the on-disk removal the retired-config-key read shim's warning names.
      const configAfterApply = JSON.parse(fs.readFileSync(home.configPath, "utf8")) as {
        experimental?: Record<string, unknown>;
        bundles?: Record<string, Record<string, unknown>>;
      };
      expect(configAfterApply.experimental?.workflowEngine).toBeUndefined();
      // The previous release's `akm index` persisted each bundle's adapter under `components.<id>`; the candidate read
      // it from there, and `migrate apply` lifted it onto the bundle.
      for (const [name, bundle] of Object.entries(configAfterApply.bundles ?? {})) {
        expect(bundle, `bundle ${JSON.stringify(name)}`).not.toHaveProperty("components");
      }

      // The scheduler step moved every per-task row the origin wrote, the disabled ones included, to the one
      // `akm task dispatch` row.
      const crontab = fs.readFileSync(home.fakeCrontab, "utf8");
      expect([...crontab.matchAll(/^# akm:task (\S+) BEGIN$/gm)].map((match) => match[1])).toEqual(["dispatch"]);
      // Its launcher is the installed package's `akm`, as an `akm` the package installed would write, not
      // `<runtime> <package>/dist/cli.js` (`adoptPackageLauncher`, scripts/akm-migrate/main.ts).
      const dispatchCommand = extractCronCommandContaining(crontab, "task dispatch");
      expect(dispatchCommand).toContain(path.join(globalPackageDir(livePrefix, "akm-cli"), "dist", "akm"));
      expect(dispatchCommand).not.toContain(path.join("dist", "cli.js"));

      const status = await runLauncher(candidateLauncher, ["migrate", "status"], home.env);
      expect(status.status, status.stderr).toBe(0);
      const plan = JSON.parse(status.stdout) as { status?: string };
      expect(plan.status).toBe("current");
    });

    test("3b. migrate apply preserves native model config, or converts engines, files the key, moves models.json and rewrites assets with a flag migration note", async () => {
      const config = JSON.parse(fs.readFileSync(home.configPath, "utf8")) as Record<string, unknown>;
      expect(config.engines).toBeUndefined();
      expect(config.defaults).toBeUndefined();
      expect(Object.keys((config.connections ?? {}) as object)).toEqual(["default"]);
      const harnesses = (config.harnesses ?? {}) as Record<
        string,
        { platform?: string; models?: Record<string, unknown> }
      >;
      expect(Object.keys(harnesses)).toEqual(["claude", "default"]);
      expect(harnesses.default?.platform).toBe("opencode");
      expect(harnesses.default?.models?.balanced).toBe("openai/gpt-rehearsal");

      const legacy = home.modelConfig.legacyEngines;
      if (legacy) {
        // The key left `apiKeyFile` for credentials.json. Compared, never printed.
        const credentials = JSON.parse(
          fs.readFileSync(path.join(path.dirname(home.configPath), "credentials.json"), "utf8"),
        ) as { connections?: Record<string, { key?: string }> };
        expect(credentials.connections?.default?.key === legacy.key).toBe(true);
        expect(fs.existsSync(legacy.modelsFile)).toBe(false);
        expect(applied.assetEngineKeys?.notes?.join("\n")).toContain("--engine lab is now --connection default");
      } else {
        expect(config.connections).toEqual({
          default: { endpoint: "http://127.0.0.1:9/v1/chat/completions", models: { balanced: "qwen3-8b" } },
        });
        expect(config.harnesses).toEqual({
          claude: { platform: "claude" },
          default: { platform: "opencode", models: { balanced: "openai/gpt-rehearsal" } },
        });
      }

      for (const file of [home.modelConfig.commandFile, home.modelConfig.taskFile]) {
        const text = fs.readFileSync(file, "utf8");
        expect(text, file).toContain("connection: default");
        expect(text, file).not.toContain("engine:");
      }
      // Converted once: the next load has nothing to warn about.
      const info = await runLauncher(candidateLauncher, ["info"], home.env);
      expect(info.status, info.stderr).toBe(0);
      expect(info.stderr).not.toContain("retired engines/defaults form");
    });

    test("3c. the old upgrader's Node entry, under real Node, prints one JSON line: current", async () => {
      const entry = path.join(globalPackageDir(livePrefix, "akm-cli"), "dist", "scripts", "akm-migrate-node.js");
      const apply = await runLauncher(realNode(home.env), [entry, "apply"], { ...home.env, AKM_MIGRATE_OUTCOME: "1" });
      expect(apply.status, apply.stderr).toBe(0);
      const line = apply.stdout.trim();
      expect(line.split("\n")).toHaveLength(1);
      expect((JSON.parse(line) as { status?: string }).status).toBe("current");
    });

    test("3d. a second `migrate apply` reports current and changes no file in the home", async () => {
      const before = hashTree(home.root);
      const again = await runLauncher(candidateLauncher, ["migrate", "apply"], home.env);
      expect(again.status, again.stderr).toBe(0);
      expect((JSON.parse(again.stdout) as { status?: string }).status).toBe("current");
      expect(changedPaths(before, hashTree(home.root))).toEqual([]);
    });

    test("3e. an apply that stops after the config step resumes: the next apply finishes it and status is current", async () => {
      // Old shapes for the config step and for a later one (assetContentRefs): the retired key home.ts writes, and a
      // document naming the loose report by its spelling before #1432.
      const config = JSON.parse(fs.readFileSync(home.configPath, "utf8")) as Record<string, unknown>;
      fs.writeFileSync(
        home.configPath,
        `${JSON.stringify({ ...config, experimental: { workflowEngine: true } }, null, 2)}\n`,
      );
      const docDir = path.join(home.stashDir, "knowledge");
      const doc = path.join(docDir, "see-loose.md");
      const oldRef = `knowledge/reports/${home.looseName}`;
      fs.writeFileSync(doc, `---\ndescription: Points at the loose report\n---\n\nSee ${oldRef}.\n`);

      // The later step cannot replace a file in the document's folder, so that apply stops there, after the config
      // step has written. Restored before anything else runs.
      fs.chmodSync(docDir, 0o555);
      let stopped: Awaited<ReturnType<typeof runLauncher>>;
      try {
        stopped = await runLauncher(candidateLauncher, ["migrate", "apply"], home.env);
      } finally {
        fs.chmodSync(docDir, 0o755);
      }
      expect(stopped.status, stopped.stderr).not.toBe(0);
      const plan = JSON.parse(stopped.stdout) as { status?: string; failedSteps?: { step: string }[] };
      expect(plan.status).toBe("blocked");
      expect((plan.failedSteps ?? []).map((failed) => failed.step)).toEqual(["assetContentRefs"]);
      const configAfter = JSON.parse(fs.readFileSync(home.configPath, "utf8")) as { experimental?: object };
      expect(configAfter.experimental).not.toHaveProperty("workflowEngine");
      expect(fs.readFileSync(doc, "utf8")).toContain(oldRef);

      const resumed = await runLauncher(candidateLauncher, ["migrate", "apply"], home.env);
      expect(resumed.status, resumed.stderr).toBe(0);
      expect((JSON.parse(resumed.stdout) as { status?: string }).status).toBe("current");
      expect(fs.readFileSync(doc, "utf8")).toContain(`See reports/${home.looseName}.`);
      const status = await runLauncher(candidateLauncher, ["migrate", "status"], home.env);
      expect(status.status, status.stderr).toBe(0);
      expect((JSON.parse(status.stdout) as { status?: string }).status).toBe("current");
    });

    test("4. core read surfaces succeed: config get, bundle list, info, search, show, search --type task", async () => {
      const configGet = await runLauncher(candidateLauncher, ["config", "get", "defaultBundle"], home.env);
      expect(configGet.status, configGet.stderr).toBe(0);

      const bundleList = await runLauncher(candidateLauncher, ["bundle", "list"], home.env);
      expect(bundleList.status, bundleList.stderr).toBe(0);
      const listed = JSON.parse(bundleList.stdout) as { sources?: { name?: string; adapter?: string }[] };
      const names = (listed.sources ?? []).map((source) => source.name);
      for (const expected of Object.values(home.bundles)) {
        expect(names).toContain(expected);
      }
      expect(listed.sources?.length ?? 0).toBe(5);
      for (const source of listed.sources ?? []) expect(typeof source.adapter, source.name).toBe("string");

      // Every listed bundle must be enabled. `bundle list`'s SourceEntry shape
      // carries no `enabled` field of its own (an upgrade must not leave a
      // bundle silently disabled, but nothing in that read surface says so
      // either way) — read the field the candidate actually loaded instead:
      // `config get bundles`, keyed by bundle name, `enabled: false` only when
      // set.
      const bundlesGet = await runLauncher(candidateLauncher, ["config", "get", "bundles"], home.env);
      expect(bundlesGet.status, bundlesGet.stderr).toBe(0);
      const bundlesConfig = JSON.parse(bundlesGet.stdout) as Record<string, { enabled?: boolean } | undefined>;
      for (const name of names) {
        if (!name) continue;
        expect(bundlesConfig[name]?.enabled, `bundle ${JSON.stringify(name)}`).not.toBe(false);
      }

      const info = await runLauncher(candidateLauncher, ["info"], home.env);
      expect(info.status, info.stderr).toBe(0);

      const search = await runLauncher(candidateLauncher, ["search", home.searchTerm], home.env);
      expect(search.status, search.stderr).toBe(0);
      const searched = JSON.parse(search.stdout) as { hits?: { ref?: string }[] };
      expect(searched.hits?.length ?? 0).toBeGreaterThan(0);
      const ref = searched.hits?.[0]?.ref;
      expect(ref).toBeTruthy();

      const show = await runLauncher(candidateLauncher, ["show", ref as string], home.env);
      expect(show.status, show.stderr).toBe(0);

      const taskList = await runLauncher(candidateLauncher, ["search", "--type", "task"], home.env);
      expect(taskList.status, taskList.stderr).toBe(0);
    });

    test("5. after `migrate apply`, task sync --dry-run keeps the dispatch row: nothing to add, update or remove, no failures", async () => {
      const result = await runLauncher(candidateLauncher, ["task", "sync", "--dry-run"], home.env);
      expect(result.status, result.stderr).toBe(0);
      const preview = JSON.parse(result.stdout) as {
        adds?: unknown[];
        updates?: unknown[];
        removes?: unknown[];
        unchanged?: string[];
        failures?: unknown[];
      };
      expect(preview.failures ?? []).toEqual([]);
      expect(preview.adds ?? []).toEqual([]);
      expect(preview.updates ?? []).toEqual([]);
      expect(preview.removes ?? []).toEqual([]);
      expect(preview.unchanged ?? []).toEqual(["dispatch"]);
    });

    test("6. task sync (plain, no --rebind) keeps the dispatch row inside `live` and writes no per-task row; a and b are enabled, c is not", async () => {
      // Plain `task sync` is what an upgrading user actually runs. After `migrate apply` the host is in dispatch mode,
      // which a sync keeps: the dispatch row is left as written, and no per-task row comes back.
      const before = fs.readFileSync(home.fakeCrontab, "utf8");
      const result = await runLauncher(candidateLauncher, ["task", "sync"], home.env);
      expect(result.status, result.stderr).toBe(0);
      const synced = JSON.parse(result.stdout) as {
        installed?: string[];
        updated?: string[];
        removed?: string[];
        unchanged?: string[];
      };
      expect(synced.installed ?? []).toEqual([]);
      expect(synced.updated ?? []).toEqual([]);
      expect(synced.removed ?? []).toEqual([]);
      expect(synced.unchanged ?? []).toEqual(["dispatch"]);
      expect(fs.readFileSync(home.fakeCrontab, "utf8")).toBe(before);
      expect(before).not.toContain("--scheduler-context");
      expect(extractCronCommandContaining(before, "task dispatch")).toContain(livePrefix);
      // This host's choice is a and b: granted by the origin's `task enable`, or, for an origin before grants, taken
      // by `migrate apply` from the rows its `task add` installed.
      const configGet = await runLauncher(candidateLauncher, ["config", "get", "scheduler.enabled"], home.env);
      expect(configGet.status, configGet.stderr).toBe(0);
      const enabled = (JSON.parse(configGet.stdout) as string[] | null) ?? [];
      for (const id of [home.taskIds.a, home.taskIds.b]) {
        expect(
          enabled.some((ref) => ref.endsWith(`tasks/${id}`)),
          id,
        ).toBe(true);
      }
      expect(enabled.some((ref) => ref.endsWith(`tasks/${home.taskIds.c}`))).toBe(false);
    });

    test("7. the dispatch row runs the CANDIDATE, and its launcher starts scheduled-a as dispatch does and writes a task log", async () => {
      const crontab = fs.readFileSync(home.fakeCrontab, "utf8");
      const command = extractCronCommandContaining(crontab, "task dispatch");
      const dispatched = await runLauncher("/bin/sh", ["-c", command], home.env);
      expect(dispatched.status, dispatched.stderr).toBe(0);
      // `akm task dispatch` starts a due entry with the invocation its per-task row had: `run <ref> --scheduled`.
      const tokens = withoutAssignments(command.split(/\s+/));
      const argsIndex = akmArgsStart(tokens);
      if (argsIndex <= 0) throw new Error(`Could not find akm's arguments in generated command: ${command}`);
      const [rowRuntime, ...rowRuntimeArgs] = tokens.slice(0, argsIndex);
      if (!rowRuntime) throw new Error(`Could not extract an invocation from command: ${command}`);
      const executed = await runLauncher(
        rowRuntime,
        [...rowRuntimeArgs, "run", `stash//tasks/${home.taskIds.a}`, "--scheduled"],
        home.env,
      );
      expect(executed.status, executed.stderr).toBe(0);

      const history = await runLauncher(
        candidateLauncher,
        ["task", "history", `stash//tasks/${home.taskIds.a}`, "--limit", "1"],
        home.env,
      );
      expect(history.status, history.stderr).toBe(0);
      const rows = (JSON.parse(history.stdout) as { rows?: { status?: string; log?: string }[] }).rows ?? [];
      expect(rows.length).toBeGreaterThan(0);
      const row = rows[0] as { status?: string; log?: string };
      expect(row.status).toBe("completed");
      expect(row.log && fs.existsSync(row.log)).toBe(true);

      // Prove the row runs the CANDIDATE, not the previous release still
      // installed at `previous-readback`: the generated command is the
      // resolved invocation argv (one token per element — see
      // buildScheduledInvocation/resolveAkmInvocation in
      // src/tasks/backends/cron.ts and src/tasks/resolve-akm-bin.ts, unquoted
      // via quoteForCron since fixture paths never contain shell-special
      // characters) followed by `task dispatch`. Re-invoke the same resolved
      // argv with `--version` instead.
      const version = await runLauncher(rowRuntime, [...rowRuntimeArgs, "--version"], home.env);
      expect(version.status, version.stderr).toBe(0);
      expect(version.stdout).toContain(candidateVersion);
    });

    test("8. task run stash//tasks/manual succeeds", async () => {
      // The manual task was already run once by the PREVIOUS release (home.ts
      // "Index, remember, search, and run the manual task"). Read that row
      // back through the CANDIDATE before running it again here, to prove the
      // candidate can decode a task_history row the previous release wrote.
      const priorHistory = await runLauncher(
        candidateLauncher,
        ["task", "history", `stash//tasks/${home.taskIds.manual}`, "--limit", "1"],
        home.env,
      );
      expect(priorHistory.status, priorHistory.stderr).toBe(0);
      const priorRows = (JSON.parse(priorHistory.stdout) as { rows?: { status?: string }[] }).rows ?? [];
      expect(priorRows.length).toBeGreaterThan(0);
      expect(priorRows[0]?.status).toBe("completed");

      const result = await runLauncher(
        candidateLauncher,
        ["task", "run", `stash//tasks/${home.taskIds.manual}`],
        home.env,
      );
      expect(result.status, result.stderr).toBe(0);
    });

    test("9. health exits 0 or 4 and never tells an already-current install to migrate apply", async () => {
      const result = await runLauncher(candidateLauncher, ["health"], home.env);
      expect([0, 4]).toContain(result.status);
      expect(result.stdout).not.toContain("migrate apply");
    });

    test("10. improve --dry-run runs without an engine, or fails with the documented no-engine error (never exit 70)", async () => {
      const result = await runLauncher(candidateLauncher, ["improve", "--dry-run"], home.env);
      expect(result.status).not.toBe(70);
      if (result.status === 0) return;
      // Failures render to stderr as {ok:false, error, code}.
      const envelope = JSON.parse(result.stderr) as { ok?: boolean; code?: string };
      expect(envelope.ok).toBe(false);
      expect(envelope.code).toBe("LLM_NOT_CONFIGURED");
    });

    test("10b. a file outside its type folder takes its path as its ref, keeps the feedback recorded under the old spelling, and the old spelling still shows it", async () => {
      const indexed = await runLauncher(candidateLauncher, ["index"], home.env);
      expect(indexed.status, indexed.stderr).toBe(0);
      const byPath = await runLauncher(candidateLauncher, ["show", `reports/${home.looseName}`], home.env);
      expect(byPath.status, byPath.stderr).toBe(0);
      const bySpelling = await runLauncher(
        candidateLauncher,
        ["show", `knowledge/reports/${home.looseName}`],
        home.env,
      );
      expect(bySpelling.status, bySpelling.stderr).toBe(0);
      expect(bySpelling.stderr).toMatch(/outdated/);

      const stateDb = findFile(home.env.XDG_DATA_HOME ?? "", "state.db");
      expect(stateDb).toBeDefined();
      const db = openDatabase(stateDb as string, { readonly: true });
      try {
        const refs = (
          db.prepare("SELECT DISTINCT entry_ref AS ref FROM usage_events WHERE signal = 'positive'").all() as {
            ref: string;
          }[]
        ).map((row) => row.ref);
        expect(refs).toContain(`stash//reports/${home.looseName}`);
        expect(refs).not.toContain(`stash//knowledge/reports/${home.looseName}`);
      } finally {
        db.close();
      }
    });

    test("11. read-back: the OLD launcher still works against the candidate-written home, or refuses an index newer than it reads", async () => {
      for (const args of [
        ["search", home.searchTerm],
        ["search", "--type", "task"],
        ["bundle", "list"],
      ] as const) {
        const result = await runLauncher(previousLauncher, [...args], home.env);
        if (args[0] === "search") expectIndexRead(result, args.join(" "));
        else expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
      }
      const searcher = originReadsIndex ? previousLauncher : candidateLauncher;
      const search = await runLauncher(searcher, ["search", home.searchTerm], home.env);
      const searched = JSON.parse(search.stdout) as { hits?: { ref?: string }[] };
      const ref = searched.hits?.[0]?.ref;
      expect(ref).toBeTruthy();
      const show = await runLauncher(previousLauncher, ["show", ref as string], home.env);
      expectIndexRead(show, "show");
    });

    test("11b. read-back of rows only the candidate writes: task_history `trigger`, usage-event `agent` metadata, and CLI usage in metrics.db", async () => {
      const taskRef = `stash//tasks/${home.taskIds.manual}`;
      const taskRun = await runLauncher(candidateLauncher, ["task", "run", taskRef], home.env);
      expect(taskRun.status, taskRun.stderr).toBe(0);
      const search = await runLauncher(candidateLauncher, ["search", home.searchTerm], home.env);
      const ref = (JSON.parse(search.stdout) as { hits?: { ref?: string }[] }).hits?.[0]?.ref as string;
      const agentShow = await runLauncher(candidateLauncher, ["show", ref], {
        ...home.env,
        AKM_AGENT_HARNESS: "claude",
        AKM_SESSION_ID: "rehearsal-session",
      });
      expect(agentShow.status, agentShow.stderr).toBe(0);

      // Read back, with the candidate's own code, that the candidate really wrote the new fields.
      const stateDbPath = findFile(home.env.XDG_DATA_HOME ?? "", "state.db") as string;
      const metricsDbPath = path.join(path.dirname(stateDbPath), "metrics.db");
      const db = openDatabase(stateDbPath, { readonly: true });
      let newestStartedAt: string;
      try {
        const row = db
          .prepare(
            "SELECT started_at, metadata_json FROM task_history WHERE task_id LIKE ? ORDER BY started_at DESC LIMIT 1",
          )
          .get(`%${home.taskIds.manual}`) as { started_at: string; metadata_json: string } | undefined;
        expect(row, "candidate task_history row").toBeDefined();
        expect(JSON.parse(row?.metadata_json ?? "{}").trigger).toBe("manual");
        newestStartedAt = row?.started_at as string;
        const usage = db
          .prepare("SELECT metadata FROM usage_events WHERE event_type = 'show' ORDER BY id DESC LIMIT 1")
          .get() as { metadata: string };
        expect(JSON.parse(usage.metadata).agent).toEqual({ harness: "claude", session: "rehearsal-session" });
      } finally {
        db.close();
      }
      const cliUsageRows = () => {
        const metrics = openDatabase(metricsDbPath, { readonly: true });
        try {
          return (metrics.prepare("SELECT COUNT(*) AS n FROM cli_usage_invocations").get() as { n: number }).n;
        } finally {
          metrics.close();
        }
      };
      const usageBefore = cliUsageRows();
      expect(usageBefore).toBeGreaterThan(0);

      // The previous release reads the same home: it decodes those rows (no skip warning) and sees the
      // candidate's newest task run. A release before CLI usage capture leaves the usage tables alone;
      // one with capture (0.10.261119+) adds exactly its own two invocations to the same schema.
      const history = await runLauncher(previousLauncher, ["task", "history", taskRef, "--limit", "1"], home.env);
      expect(history.status, history.stderr).toBe(0);
      expect(history.stderr).not.toMatch(/Skipping unparseable/);
      const rows = (JSON.parse(history.stdout) as { rows?: { startedAt?: string }[] }).rows ?? [];
      expect(rows[0]?.startedAt).toBe(newestStartedAt);
      const previousShow = await runLauncher(previousLauncher, ["show", ref], home.env);
      expectIndexRead(previousShow, "show");
      expect(previousShow.stderr).not.toMatch(/Skipping unparseable/);
      expect(cliUsageRows()).toBe(usageBefore + (semverGte(previousVersion, CLI_USAGE_CAPTURE_SINCE) ? 2 : 0));
    });

    test("11c. the OLD akm and the candidate index the same home after each other, and neither reads the other's directories again", async () => {
      if (!semverGte(previousVersion, SHARES_DIRECTORY_HASH_SINCE)) return;
      const index = async (launcher: string): Promise<{ scanned: number; skipped: number }> => {
        const result = await runLauncher(launcher, ["index", "--format", "json"], home.env);
        expect(result.status, result.stderr).toBe(0);
        const { directoriesScanned, directoriesSkipped } = JSON.parse(result.stdout);
        return { scanned: directoriesScanned, skipped: directoriesSkipped };
      };
      await index(candidateLauncher);
      // What an index of the unchanged home scans every time (a store, a symbolic link).
      const settled = await index(candidateLauncher);
      expect(settled.skipped).toBeGreaterThan(0);
      expect(await index(previousLauncher)).toEqual(settled);
      expect(await index(candidateLauncher)).toEqual(settled);

      // A folder the old akm scans after an edit is filed by its rules. Where those are not the candidate's, the
      // candidate reads that folder again, once, and the old akm then skips it.
      fs.appendFileSync(path.join(home.stashDir, "knowledge", "widget-maintenance.md"), "\nEdited.\n");
      const oneMore = { scanned: settled.scanned + 1, skipped: settled.skipped - 1 };
      expect(await index(previousLauncher)).toEqual(oneMore);
      expect(await index(candidateLauncher)).toEqual(
        semverGte(previousVersion, FILES_AS_CANDIDATE_SINCE) ? settled : oneMore,
      );
      expect(await index(previousLauncher)).toEqual(settled);
      expect(await index(candidateLauncher)).toEqual(settled);
    });
  });
}
