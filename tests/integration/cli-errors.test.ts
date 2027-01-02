import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main } from "../../src/cli";
import { loadSubCommands } from "../../src/cli/command-traits";
import { GLOBAL_OUTPUT_ARGS } from "../../src/cli/shared";
import { adapterIds } from "../../src/core/adapter/registry";
import { ConfigError, NotFoundError, UsageError } from "../../src/core/errors";
import { MIGRATION_FLOOR } from "../../src/core/migration-floor";
import { runCliCapture } from "../_helpers/cli";
import { makeSandboxDir, makeStashDir, type SandboxedDir, withEnv } from "../_helpers/sandbox";

// These tests read the whole command tree, whose commands are imported on demand.
await loadSubCommands(main);

// Helpers.
//
// Migrated from per-test spawnSync("bun", ["src/cli.ts", ...]) to the shared
// in-process harness (tests/_helpers/cli.ts). The harness drives the akm citty
// command directly, so there is no subprocess startup cost. Output and exit
// codes are captured in-process.
//
// The preload (tests/_preload.ts) already sandboxes HOME, the XDG dirs, and the
// AKM dir overrides per test, so the explicit isolated dirs the spawn version
// passed via env are no longer needed for isolation. Env/temp-dir mutation goes
// through the allowlisted sandbox helpers (withEnv / makeStashDir /
// makeSandboxDir) to satisfy the test-isolation lint.
//
// The one case that needs to run from a project working directory (registry
// remove) still spawns a real subprocess: it asserts project-vs-user config
// layering driven by process.cwd(), and changing cwd in-process to a temp dir
// breaks Bun's bare-specifier module resolver for the CLI's lazy dynamic
// imports. That is a genuine process-level behavior, so it stays a subprocess.

const disposers: SandboxedDir[] = [];

afterAll(() => {
  for (const d of disposers) d.cleanup();
  disposers.length = 0;
});

const repoRoot = path.resolve(import.meta.dir, "..", "..");

async function runCli(...args: string[]): Promise<{ stdout: string; stderr: string; status: number }> {
  const { stdout, stderr, code } = await runCliCapture(args);
  return { stdout, stderr, status: code };
}

/**
 * Subprocess runner, retained only for the one cwd-sensitive test. Spawning a
 * fresh Bun process is the correct way to exercise project-directory config
 * resolution (the subprocess resolves modules from the repo regardless of cwd).
 * It passes env to spawnSync rather than mutating process.env, so it does not
 * affect the in-process tests.
 */
function spawnCli(
  args: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
): { stdout: string; stderr: string; status: number } {
  const result = spawnSync("bun", [path.join(repoRoot, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    timeout: 10_000,
    cwd: options.cwd,
    env: { ...process.env, AKM_BUNDLE_DIR: undefined, ...options.env },
  });
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", status: result.status ?? 1 };
}

// The default sandbox (from the preload) has no stash configured, which is what
// the original spawn version achieved by passing AKM_BUNDLE_DIR undefined.

// Tests.

describe("CLI error handling", () => {
  test("search without stash dir prints JSON error with hint", async () => {
    const { stderr, status } = await runCli("search", "test");
    // ConfigError (no bundle dir configured) -> exit 78 / STASH_DIR_NOT_FOUND.
    // Ground-truthed by probing the actual CLI output before pinning.
    expect(status).toBe(78);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.code).toBe("STASH_DIR_NOT_FOUND");
    expect(stderr).toContain("No bundle directory found");
    expect(stderr).toContain("hint");
  });

  test("show with malformed ref prints JSON usage error", async () => {
    const { stderr, status } = await runCli("show", "../invalid");
    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(typeof parsed.error).toBe("string");
    expect(parsed.code).toBe("PATH_ESCAPE_VIOLATION");
  });

  test("search --from invalid prints hint about source", async () => {
    const { stderr, status } = await runCli("search", "test", "--from", "invalid");
    // Named-source validation: unknown source names produce INVALID_SOURCE_VALUE
    // with a message that lists valid source names (or says none are configured).
    // Usage error -> exit 2. Ground-truthed by probing the actual CLI output
    // before pinning.
    expect(status).toBe(2);
    expect(stderr).toContain("Unknown source name");
    expect(stderr).toContain("INVALID_SOURCE_VALUE");
    expect(stderr).toContain("hint");
  });

  test("search --detail invalid prints hint about detail", async () => {
    const stash = makeStashDir();
    disposers.push(stash);
    const { stderr, status } = await withEnv({ AKM_BUNDLE_DIR: stash.dir }, () =>
      runCli("search", "test", "--detail", "invalid"),
    );
    // Usage error (INVALID_DETAIL_VALUE) -> exit 2. Ground-truthed by probing
    // the actual CLI output before pinning.
    expect(status).toBe(2);
    expect(stderr).toContain("Invalid value for --detail");
    expect(stderr).toContain("hint");
  });

  test("health --detail invalid value yields UsageError with exit 2", async () => {
    const { stderr, status } = await runCli("health", "--detail", "verbose");
    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("INVALID_DETAIL_VALUE");
  });

  test("health --window-compare with bad duration yields UsageError exit 2", async () => {
    const { stderr, status } = await runCli("health", "--window-compare", "bogus");
    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("INVALID_FLAG_VALUE");
  });

  test("health --window-compare combined with --windows is mutually exclusive (exit 2)", async () => {
    const sinceArg = new Date(Date.now() - 3600_000).toISOString();
    const { stderr, status } = await runCli(
      "health",
      "--window-compare",
      "1h",
      "--windows",
      `name=a,since=${sinceArg}`,
    );
    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("INVALID_FLAG_VALUE");
  });

  test("error output is valid JSON", async () => {
    const { stderr } = await runCli("show", "invalid-ref-no-colon");
    const trimmed = stderr.trim();
    const parsed = JSON.parse(trimmed);
    expect(parsed.ok).toBe(false);
    expect(typeof parsed.error).toBe("string");
  });

  test("config set with invalid JSON prints hint about quoting", async () => {
    const { stderr, status } = await runCli("config", "set", "embedding", "not-valid-json");
    // Usage error (INVALID_JSON_CONFIG_VALUE) -> exit 2. Ground-truthed by
    // probing the actual CLI output before pinning.
    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("INVALID_JSON_CONFIG_VALUE");
    expect(parsed.hint).toContain("JSON array like");
    expect(parsed.hint).toContain("akm config unset");
  });

  test("CLI hint comes from the error instance, not a regex over the message", async () => {
    // Reproduces the failure path: search without a stash dir throws ConfigError
    // with code STASH_DIR_NOT_FOUND. The CLI surfaces error.hint(), not a regex
    // against the message string.
    const { stderr, status } = await runCli("search", "test");
    // ConfigError (no bundle dir configured) -> exit 78. Ground-truthed by
    // probing the actual CLI output before pinning.
    expect(status).toBe(78);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("STASH_DIR_NOT_FOUND");
    expect(parsed.hint).toBe(new ConfigError("x", "STASH_DIR_NOT_FOUND").hint());
    expect(parsed.hint).toContain("akm setup");
  });
});

// P1a carried advisory, wired here per docs/plans/specs/p1b-model-extraction.md
// §1.5 (binding choice: "the envelope tests extend
// tests/integration/cli-errors.test.ts. No tasks-cli-envelope family exists
// at head … and minting one for two cases would fragment the CLI-envelope
// surface.") and §5.5. Both codes were declared and WIRED by P1a (D7,
// src/core/errors.ts) — this is new CLI-envelope-level coverage of an
// already-correct throw, not a behavior flip: one test per code asserting
// the {ok:false,error,code} JSON envelope on stderr and exit 2.
describe("CLI envelope coverage for P1a's diagnostic codes (COMPOSITION_INVALID, TASK_SOURCE_INVALID)", () => {
  test("akm task run of a malformed task source emits {ok:false,code:TASK_SOURCE_INVALID} on stderr, exit 2", async () => {
    const stash = makeStashDir();
    disposers.push(stash);
    fs.mkdirSync(path.join(stash.dir, "tasks"), { recursive: true });
    // P4 (docs/plans/specs/p4-deletions-closeout.md §3.2.2, row B-18/B-19,
    // F-A2.35) retired the R-06 shape this fixture used to pin — task source
    // v4 makes scheduling OPTIONAL, so "neither akm.schedule nor on:
    // declared" is no longer an error at all (D2-N6). `run:` and `uses:`
    // both present is task source v4's own "exactly one executable selector"
    // TASK_SOURCE_INVALID instead — the same code, a different malformation.
    fs.writeFileSync(
      path.join(stash.dir, "tasks", "bad-source.yml"),
      "version: 4\nrun: echo hi\nuses: commands/x\n",
      "utf8",
    );

    const { stderr, status } = await withEnv({ AKM_BUNDLE_DIR: stash.dir }, () => runCli("task", "run", "bad-source"));

    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("TASK_SOURCE_INVALID");
    expect(typeof parsed.error).toBe("string");
    expect(parsed.hint).toBe(new UsageError("x", "TASK_SOURCE_INVALID").hint());
  });

  // The runtime reads only task source v4 (#987): v3 AND v2 fail with the
  // SAME TASK_SCHEMA_VERSION_UNSUPPORTED code. Both predate the migration
  // floor, so the error names the bridge release and `akm migrate apply`.
  test.each([
    ["v3", "version: 3\nrun: echo hi\nschedule: '@daily'\n"],
    ["v2", "version: 2\nschedule: '@daily'\ncommand: echo hi\n"],
  ] as const)(
    "akm task run of a %s task source emits {ok:false,code:TASK_SCHEMA_VERSION_UNSUPPORTED} on stderr, exit 2, naming the migrate command",
    async (_label, yaml) => {
      const stash = makeStashDir();
      disposers.push(stash);
      fs.mkdirSync(path.join(stash.dir, "tasks"), { recursive: true });
      fs.writeFileSync(path.join(stash.dir, "tasks", "legacy-source.yml"), yaml, "utf8");

      const { stderr, status } = await withEnv({ AKM_BUNDLE_DIR: stash.dir }, () =>
        runCli("task", "run", "legacy-source"),
      );

      expect(status).toBe(2);
      const parsed = JSON.parse(stderr.trim());
      expect(parsed.ok).toBe(false);
      expect(parsed.code).toBe("TASK_SCHEMA_VERSION_UNSUPPORTED");
      expect(typeof parsed.error).toBe("string");
      expect(parsed.error).toContain("akm migrate apply");
      expect(parsed.error).toContain(`npm i -g akm-cli@${MIGRATION_FLOOR.bridge}`);
    },
  );

  test("akm workflow run of a workflow that composes itself emits {ok:false,code:COMPOSITION_INVALID} on stderr, exit 2", async () => {
    const stash = makeStashDir();
    disposers.push(stash);
    fs.mkdirSync(path.join(stash.dir, "workflows"), { recursive: true });
    fs.writeFileSync(
      path.join(stash.dir, "workflows", "loop.md"),
      [
        "---",
        "type: workflow",
        "steps:",
        "  - id: again",
        "    unit: { workflow: workflows/loop }",
        "---",
        "",
        "## again",
        "",
        "Run myself.",
        "",
      ].join("\n"),
    );

    await withEnv({ AKM_BUNDLE_DIR: stash.dir }, () => runCli("index", "--full"));
    const { stderr, status } = await withEnv({ AKM_BUNDLE_DIR: stash.dir }, () =>
      runCli("workflow", "run", "workflows/loop"),
    );

    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("COMPOSITION_INVALID");
    expect(parsed.error).toContain("composition cycle");
    expect(parsed.hint).toContain("Break the cycle");
  });
});

// P4 (docs/plans/specs/p4-deletions-closeout.md §5.2, carried advisory R-R7):
// investigated adding CLI-envelope + exit-2 coverage for TARGET_REF_INVALID
// and TASK_TARGET_UNSUPPORTED — the two D7 codes with no test at this level
// before P4's INVALID_FLAG_VALUE re-coding sweep — and found BOTH
// unreachable through any real `akm` invocation, so no test is added for
// either (a fabricated assertion of an unreachable code would be worse than
// no coverage). Recorded per the phase's own rule ("a defect discovered …
// is recorded … and left unfixed") rather than silently absorbed:
//
//   - TARGET_REF_INVALID: `classifyTargetRef`'s only two callers each
//     immediately re-code its thrown UsageError before it can reach a CLI
//     boundary. `src/tasks/source/task-source-v4.ts`'s `parseTarget` wraps
//     it through `sourceError(ctx, ["uses"], cause.message)`, which always
//     re-throws as TASK_SOURCE_INVALID (verified empirically: a v4 task with
//     `uses: nonsense/target` surfaces `{code:"TASK_SOURCE_INVALID"}`, not
//     TARGET_REF_INVALID). `src/workflows/source-ir/uses.ts`'s
//     `classifyWorkflowSourceUses` similarly feeds a compile-time
//     `WorkflowSourceSemanticError` (its own `unsupported-uses-target` family
//     of codes), which the freeze wrapper's P4-N2 mapping (§3.3.4) recodes
//     onto WORKFLOW_SOURCE_INVALID or COMPOSITION_INVALID at the CLI
//     boundary. TARGET_REF_INVALID's `.code` is exercised only at the unit
//     level (`tests/execution/target-ref.test.ts`).
//   - TASK_TARGET_UNSUPPORTED: script-capture.ts's two live throw sites are
//     structurally unreachable in THIS runtime — `SCRIPT_EXTENSIONS`
//     (src/core/recognition-util.ts) names only extensions `scriptCommand`
//     has a program for, so no script asset can resolve with an extension it
//     then rejects; and the Bun-required arm's guard (`!process.versions.bun`)
//     is always false under `bun test`.
//
// WORKFLOW_SOURCE_INVALID, TASK_SOURCE_INVALID, COMPOSITION_INVALID, and
// INPUT_BINDING_INVALID all already have CLI-level coverage: the describe
// block above; tests/integration/commands/tasks-input-flags.test.ts;
// tests/integration/workflows/workflow-source-collision.test.ts;
// tests/integration/commands/workflow-cli-contract.test.ts.

describe("error class hints", () => {
  test("ConfigError derives hint from code by default", () => {
    expect(new ConfigError("missing stash", "STASH_DIR_NOT_FOUND").hint()).toContain("akm setup");
    expect(new ConfigError("not a dir", "STASH_DIR_NOT_A_DIRECTORY").hint()).toContain("directory");
    expect(new ConfigError("unreadable", "STASH_DIR_UNREADABLE").hint()).toContain("permission");
    expect(new ConfigError("no llm", "LLM_NOT_CONFIGURED").hint()).toContain("add a connection");
  });

  test("ConfigError without a code-mapped hint returns undefined", () => {
    expect(new ConfigError("bad config", "INVALID_CONFIG_FILE").hint()).toBeUndefined();
    expect(new ConfigError("can't resolve", "CONFIG_DIR_UNRESOLVABLE").hint()).toBeUndefined();
  });

  test("UsageError derives hint from code by default", () => {
    expect(new UsageError("bad source", "INVALID_SOURCE_VALUE").hint()).toBe(
      "Pick one of: local, registry, all, or a configured source name.",
    );
    expect(new UsageError("bad format", "INVALID_FORMAT_VALUE").hint()).toBe(
      "Pick one of: json, jsonl, yaml, text, md.",
    );
    expect(new UsageError("bad detail", "INVALID_DETAIL_VALUE").hint()).toBe(
      "Pick one of: brief, normal, full, agent.",
    );
    expect(new UsageError("bad json", "INVALID_JSON_CONFIG_VALUE").hint()).toContain("JSON array like");
    expect(new UsageError("bad target", "MISSING_OR_AMBIGUOUS_TARGET").hint()).toContain("akm bundle update --all");
    expect(new UsageError("not updatable", "TARGET_NOT_UPDATABLE").hint()).toContain("akm bundle list");
  });

  test("UsageError without a code-mapped hint returns undefined", () => {
    // INVALID_FLAG_VALUE is intentionally a generic fallback — points at --help.
    expect(new UsageError("bad flag", "INVALID_FLAG_VALUE").hint()).toContain("akm <command> --help");
    expect(new UsageError("bad json arg", "INVALID_JSON_ARGUMENT").hint()).toBeUndefined();
  });

  test("NotFoundError derives hint from code by default", () => {
    // Wave C #284 added canned hints for the remaining codes.
    expect(new NotFoundError("missing source", "SOURCE_NOT_FOUND").hint()).toContain("akm bundle list");
    expect(new NotFoundError("missing asset", "ASSET_NOT_FOUND").hint()).toContain("akm search");
    expect(new NotFoundError("missing wf", "WORKFLOW_NOT_FOUND").hint()).toContain("akm workflow list");
    expect(new NotFoundError("missing file", "FILE_NOT_FOUND").hint()).toContain("path exists");
  });

  test("explicit hint at construction overrides the code-derived default", () => {
    const explicit = new UsageError("oops", "INVALID_FLAG_VALUE", "do this instead");
    expect(explicit.hint()).toBe("do this instead");

    const overrideMapped = new UsageError("oops", "INVALID_SOURCE_VALUE", "custom");
    expect(overrideMapped.hint()).toBe("custom");

    const cfg = new ConfigError("oops", "STASH_DIR_NOT_FOUND", "custom config hint");
    expect(cfg.hint()).toBe("custom config hint");

    const nf = new NotFoundError("oops", "ASSET_NOT_FOUND", "find it here");
    expect(nf.hint()).toBe("find it here");
  });
});

describe("config path subcommand", () => {
  test("config path prints the config file path", async () => {
    const { stdout, status } = await runCli("config", "path");
    expect(status).toBe(0);
    expect(stdout.trim()).toContain("config.json");
  });

  test("config path --all is an unknown flag; `info` reports the directories", async () => {
    const all = await runCli("config", "path", "--all");
    expect(all.status).toBe(2);
    const { stdout, status } = await runCli("info");
    expect(status).toBe(0);
    const parsed = JSON.parse(stdout.trim());
    for (const key of ["bundleDir", "configDir", "dataDir", "cacheDir", "stateDir"]) {
      expect(parsed).toHaveProperty(key);
    }
  });
});

describe("registry remove", () => {
  // KEPT AS A SUBPROCESS: this test asserts project-vs-user config layering that
  // depends on the CLI running with its working directory inside a project dir.
  // Running it in-process would require process.chdir() to a temp dir, which
  // breaks Bun's bare-specifier resolution for the CLI's lazy dynamic imports
  // (manifests as "Cannot find package 'citty'"). Spawning a real subprocess is
  // the correct, faithful way to exercise this cwd-dependent behavior.
  test("does not persist project registries into user config", () => {
    const project = makeSandboxDir("akm-cli-err-project");
    const xdgConfig = makeSandboxDir("akm-cli-err-cfg");
    const xdgCache = makeSandboxDir("akm-cli-err-cache");
    const xdgData = makeSandboxDir("akm-cli-err-data");
    const home = makeSandboxDir("akm-cli-err-home");
    disposers.push(project, xdgConfig, xdgCache, xdgData, home);

    const userConfigPath = path.join(xdgConfig.dir, "akm", "config.json");
    const projectConfigPath = path.join(project.dir, ".akm", "config.json");

    fs.mkdirSync(path.dirname(userConfigPath), { recursive: true });
    fs.writeFileSync(
      userConfigPath,
      `${JSON.stringify(
        {
          configVersion: "0.9.0",
          registries: [{ url: "https://user.example/index.json", name: "user" }],
        },
        null,
        2,
      )}\n`,
    );

    fs.mkdirSync(path.dirname(projectConfigPath), { recursive: true });
    fs.writeFileSync(
      projectConfigPath,
      `${JSON.stringify(
        {
          configVersion: "0.9.0",
          registries: [{ url: "https://project.example/index.json", name: "project" }],
        },
        null,
        2,
      )}\n`,
    );

    const { status } = spawnCli(["registry", "remove", "user", "-y", "--format=json"], {
      cwd: project.dir,
      env: {
        HOME: home.dir,
        XDG_CONFIG_HOME: xdgConfig.dir,
        XDG_CACHE_HOME: xdgCache.dir,
        XDG_DATA_HOME: xdgData.dir,
      },
    });

    expect(status).toBe(0);

    const savedUserConfig = JSON.parse(fs.readFileSync(userConfigPath, "utf8"));
    expect(savedUserConfig.registries).toEqual([]);
    expect(savedUserConfig.registries).not.toContainEqual({
      url: "https://project.example/index.json",
      name: "project",
    });
  });
});

// Output-shape registry regression guard.
//
// On 2026-05-25 four CLI verbs (akm lint, akm tasks, akm graph, akm db) were
// each broken by the same root cause: their command name was never registered
// in src/output/shapes/passthrough.ts. Every invocation returned an
// {"ok":false,"error":"output shape not registered for command: <name>"}
// envelope with exit 0. The verbs ran their command logic correctly, then died
// at the output-rendering step.
//
// The bug class: adding a defineCommand in src/cli.ts whose handler calls
// output("X", result) without also adding "X" to PASSTHROUGH_COMMANDS (or
// registering a custom shape elsewhere) leaves the command non-functional in a
// way that no other test catches.
//
// This regression guard invokes each read-only verb against the isolated sandbox
// stash and asserts the output doesn't carry the specific error string. It's
// intentionally a curated list rather than discover-from---help: the list IS the
// contract we maintain, and adding a new verb means adding it here so the guard
// covers it.
describe("output shape registry — every CLI verb returns a registered shape", () => {
  // Verbs that take no required args and are read-only against the
  // empty/isolated temp stash. Anything that requires a ref, takes interactive
  // input, mutates external state, or needs network access belongs elsewhere.
  const READ_ONLY_VERBS: readonly (readonly string[])[] = [
    ["health"],
    ["lint"],
    ["info"],
    ["task"],
    ["config"],
    ["log"],
    ["registry"],
    ["bundle", "list"],
  ];

  for (const verb of READ_ONLY_VERBS) {
    test(`akm ${verb.join(" ")} --format json does not return an "output shape not registered" envelope`, async () => {
      const { stdout } = await runCli(...verb, "--format", "json");
      // The bug class produces this exact substring. Any future verb that calls
      // output() without a registered shape will trip this.
      expect(stdout).not.toContain("output shape not registered");
    });
  }
});

// R-032: unknown commands and missing required args must exit 2 (usage),
// matching STABILITY.md's exit-code table — not 1. The root cause was
// citty's own `runMain` unconditionally calling `process.exit(1)` for any
// error escaping `runCommand`, including its unexported `CLIError` (unknown
// command / missing args / "no command specified"). `src/cli.ts` no longer
// calls `runMain`; it drives `runCommand` directly and reclassifies that one
// error family as USAGE (2). This can only be observed through a real
// subprocess: the in-process harness (`runCliCapture` in
// tests/_helpers/cli.ts) drives citty's `runCommand` directly and never runs
// `src/cli.ts`'s `import.meta.main`-gated startup block where the fix lives
// (see that harness's own module docstring, and
// tests/integration/commands/distill/distill-cli-flag.test.ts's comment on
// the same split).
describe("R-032: citty CLIError family exits 2, not 1", () => {
  test("akm totally-bogus (unknown top-level command) exits 2", () => {
    const { status, stderr } = spawnCli(["totally-bogus"], { cwd: repoRoot });
    expect(status).toBe(2);
    expect(stderr).toContain("Unknown command");
    expect(stderr).toContain("totally-bogus");
  });

  test("akm wiki list (unknown top-level command, pre-0.9.0 surface) exits 2", () => {
    const { status, stderr } = spawnCli(["wiki", "list"], { cwd: repoRoot });
    expect(status).toBe(2);
    expect(stderr).toContain("Unknown command");
    expect(stderr).toContain("wiki");
  });

  // citty takes any name `in` the subcommands for one of them, and every object has these.
  test.each([
    "toString",
    "help toString",
    "help constructor",
    "help __proto__",
    "help hasOwnProperty",
    "doctor toString",
    "task constructor",
  ])("akm %s, a name every object has, is an unknown command", (command) => {
    const words = command.split(" ");
    const { status, stdout, stderr } = spawnCli(words, { cwd: repoRoot });
    expect(status).toBe(2);
    expect(stdout).toBe("");
    expect(JSON.parse(stderr)).toMatchObject({ code: "UNKNOWN_COMMAND", error: `Unknown command ${words.at(-1)}` });
  });

  // C4: `config enable`/`config disable` (a hardcoded skills.sh registry
  // toggle) were removed in 0.9.0 — use `akm registry add|remove`. Real
  // subprocess required: the in-process harness does not reproduce citty's
  // exit code for an unknown subcommand of a known group.
  test("akm config enable <target> (removed in 0.9.0) exits 2 as an unknown subcommand", () => {
    const { status, stderr } = spawnCli(["config", "enable", "skills.sh"], { cwd: repoRoot });
    expect(status).toBe(2);
    expect(stderr).toContain("Unknown command");
    expect(stderr).toContain("enable");
  });

  test("akm config disable <target> (removed in 0.9.0) exits 2 as an unknown subcommand", () => {
    const { status, stderr } = spawnCli(["config", "disable", "skills.sh"], { cwd: repoRoot });
    expect(status).toBe(2);
    expect(stderr).toContain("Unknown command");
    expect(stderr).toContain("disable");
  });

  test("akm import (missing required SOURCE positional) exits 2", () => {
    const { status, stderr } = spawnCli(["import"], { cwd: repoRoot });
    expect(status).toBe(2);
    expect(stderr).toContain("Missing required positional argument");
  });

  // Bare-group behavior: groups with no read-only listing (`migrate`, `task`,
  // `command`) produce the structured usage envelope on stderr and exit 2;
  // groups with a `list` run it instead (tests below).
  // One test PER GROUP rather than one loop over all eleven. The loop form
  // spawned eleven real subprocesses inside a single test, and at roughly half
  // a second of Bun startup each it sat right on the harness's default 5s
  // per-test budget — green locally, intermittently red under CI load, and
  // reported as a timeout that names no group. Per-group tests each carry one
  // spawn, and a failure says which group broke.
  //
  // 0.9.0 CLI overhaul (S3): `log` and `lessons` dropped out of this list —
  // `log` is now a terminal leaf command (bare `akm log` is a valid
  // invocation, not a bare-group usage error; see
  // tests/integration/commands/observability-cli-envelope.test.ts) and `lessons` was
  // removed entirely.
  // Groups with a read-only `list` (config, bundle, env, secret, proposal, registry,
  // workflow) run it instead; see the bare-listing test below.
  for (const group of ["migrate", "task", "command"]) {
    test(`bare akm ${group} emits the canonical usage envelope and exits 2`, () => {
      const { status, stderr } = spawnCli([group], { cwd: repoRoot });
      expect(status).toBe(2);
      const parsed = JSON.parse(stderr.trim());
      expect(parsed.ok).toBe(false);
      expect(parsed.code).toBe("MISSING_REQUIRED_ARGUMENT");
      expect(parsed.error).toContain(`\`akm ${group}\` requires a subcommand`);
    });
  }

  for (const typed of [["doctor", "scheduler"], ["doctor", "backups"], ["backups"]]) {
    test(`bare akm ${typed.join(" ")} names the command that was typed`, () => {
      const { status, stderr } = spawnCli(typed, { cwd: repoRoot });
      expect(status).toBe(2);
      const parsed = JSON.parse(stderr.trim());
      expect(parsed.error).toContain(`\`akm ${typed.join(" ")}\` requires a subcommand`);
      expect(parsed.hint).toContain(`\`akm ${typed.join(" ")} --help\``);
    });
  }

  for (const typed of [["doctor", "judge"], ["judge"]]) {
    test(`bare akm ${typed.join(" ")} names the replacement`, () => {
      const { status, stderr } = spawnCli(typed, { cwd: repoRoot });
      expect(status).toBe(2);
      expect(JSON.parse(stderr.slice(stderr.indexOf("{"))).error).toContain(
        "`akm doctor judge` needs a judge name. `akm doctor judge --list`",
      );
    });
  }

  for (const group of ["config", "bundle", "env", "secret", "proposal", "registry", "workflow"]) {
    test(`bare akm ${group} runs its list and exits 0`, () => {
      const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "akm-bare-list-"));
      try {
        const { status, stderr } = spawnCli([group], { cwd: repoRoot, env: { AKM_BUNDLE_DIR: bundleDir } });
        expect(status).toBe(0);
        expect(stderr).not.toContain("requires a subcommand");
      } finally {
        fs.rmSync(bundleDir, { recursive: true, force: true });
      }
    });
  }

  test("akm --help still exits 0 and prints usage (unaffected by the R-032 fix)", () => {
    const { status, stdout } = spawnCli(["--help"], { cwd: repoRoot });
    expect(status).toBe(0);
    expect(stdout).toContain("USAGE");
    expect(stdout).toContain("4   health warn");
    expect(stdout).toContain("70  internal / unclassified error");
    expect(stdout).toContain("1   not found / command-reported failure");
  });

  // S11 item 3: citty's CLIError is now routed through the SAME
  // `{ok:false,error,code,hint}` envelope every other command's failure
  // uses, instead of citty's own usage-banner + raw `console.error(message)`.
  test("akm totally-bogus emits the standard JSON envelope with a stable code", () => {
    const { status, stderr } = spawnCli(["totally-bogus"], { cwd: repoRoot });
    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("UNKNOWN_COMMAND");
    expect(parsed.error).toBe("Unknown command totally-bogus");
    expect(parsed.hint).toContain("akm --help");
  });

  // S11 item 3: did-you-mean via edit distance over the sibling command set
  // at the point of failure.
  test("akm serach (typo of search) suggests the close sibling command", () => {
    const { status, stderr } = spawnCli(["serach"], { cwd: repoRoot });
    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.hint).toContain("Did you mean `search`?");
  });

  test("akm totally-bogus (nothing close) gets the plain pointer, no false suggestion", () => {
    const { stderr } = spawnCli(["totally-bogus"], { cwd: repoRoot });
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.hint).not.toContain("Did you mean");
    expect(parsed.hint).toBe("Run `akm --help` for usage.");
  });

  test("a missing argument on a subcommand points at that command's --help", () => {
    const { status, stderr } = spawnCli(["config", "set"], { cwd: repoRoot });
    expect(status).toBe(2);
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.hint).toBe("Run `akm config set --help` for usage.");
  });

  test("leaf --help prints the global flags once as a pointer", () => {
    const { stdout } = spawnCli(["config", "set", "--help"], { cwd: repoRoot });
    expect(stdout).toContain("Global flags: --format, --detail, --output");
    expect(stdout).not.toContain("--verbose=");
    expect(stdout).not.toContain("--format=<format>");
    expect(stdout).toContain("akm config unset");
  });

  // The did-you-mean threshold is floor(len / 3): real typos keep their
  // suggestion, unrelated (or retired) command names get none.
  test("did-you-mean suggests real typos and stays silent for unrelated or retired names", () => {
    const table: Array<[argv: string[], suggestion: string | undefined]> = [
      [["tasks"], "task"],
      [["propose"], "proposal"],
      [["serach"], "search"],
      [["improv"], "improve"],
      [["reflect"], undefined],
      [["mv"], undefined],
      [["accept"], undefined],
      [["events"], undefined],
      [["extract"], undefined],
      [["history"], undefined],
      [["init"], undefined],
      [["update"], undefined],
      [["workflow", "start"], undefined],
    ];
    for (const [argv, suggestion] of table) {
      const { status, stderr } = spawnCli(argv, { cwd: repoRoot });
      expect(status, argv.join(" ")).toBe(2);
      const hint: string = JSON.parse(stderr.trim()).hint ?? "";
      if (suggestion) expect(hint, argv.join(" ")).toContain(`Did you mean \`${suggestion}\`?`);
      else expect(hint, argv.join(" ")).not.toContain("Did you mean");
    }
  });

  // Spellings an earlier release retired are ordinary unknown commands and
  // flags: the usual UNKNOWN_COMMAND / UNKNOWN_FLAG exit 2, with a did-you-mean
  // only when one is close and no migration hint.
  test("retired spellings are plain unknown commands and flags", () => {
    for (const argv of [["init"], ["vault", "list"], ["env", "set", "prod", "KEY"], ["log", "tail"]]) {
      const { status, stderr } = spawnCli(argv, { cwd: repoRoot });
      expect(status, argv.join(" ")).toBe(2);
      const parsed = JSON.parse(stderr.trim());
      expect(parsed.hint, argv.join(" ")).not.toContain("akm help migrate");
    }
    for (const argv of [
      ["index", "--background"],
      ["setup", "--detect-only"],
      ["proposal", "extract", "--watch"],
    ]) {
      const { status, stderr } = spawnCli(argv, { cwd: repoRoot });
      expect(status, argv.join(" ")).toBe(2);
      const parsed = JSON.parse(stderr.trim());
      expect(parsed.code, argv.join(" ")).toBe("UNKNOWN_FLAG");
      expect(parsed.hint ?? "", argv.join(" ")).not.toContain("akm help migrate");
    }
  });
});

// A real process, like the block above: the refusal runs in `src/cli.ts`'s
// startup block, which the in-process harness only mirrors.
describe("a positional a command does not declare", () => {
  test.each([
    ["bundle create", ["bundle", "create"]],
    ["setup", ["setup", "--yes", "--no-probe"]],
  ])("akm %s <path> exits 2, names --dir and creates no bundle", (name, command) => {
    const home = makeSandboxDir("akm-cli-err-home");
    const xdg = makeSandboxDir("akm-cli-err-xdg");
    disposers.push(home, xdg);
    const wanted = path.join(home.dir, "wanted");

    const { status, stdout, stderr } = spawnCli([...command, wanted], {
      cwd: repoRoot,
      env: {
        HOME: home.dir,
        XDG_CONFIG_HOME: path.join(xdg.dir, "config"),
        XDG_DATA_HOME: path.join(xdg.dir, "data"),
        XDG_CACHE_HOME: path.join(xdg.dir, "cache"),
        XDG_STATE_HOME: path.join(xdg.dir, "state"),
      },
    });

    expect(status, stderr).toBe(2);
    expect(stdout).toBe("");
    const parsed = JSON.parse(stderr.trim());
    expect(parsed.error).toBe(`akm ${name} takes no positional arguments, but got "${wanted}".`);
    expect(parsed.hint).toContain(`akm ${name} --dir ${wanted}`);
    // It used to report `ok: true` and scaffold the default bundle, `$HOME/akm`.
    expect(fs.existsSync(path.join(home.dir, "akm"))).toBe(false);
    expect(fs.existsSync(wanted)).toBe(false);
    expect(fs.existsSync(path.join(xdg.dir, "config", "akm", "config.json"))).toBe(false);
  });

  test("akm config get <key> <extra> exits 2 and names both", () => {
    // It used to print the key's value and exit 0.
    const { status, stdout, stderr } = spawnCli(["config", "get", "output.format", "extra"], { cwd: repoRoot });
    expect(status, stderr).toBe(2);
    expect(stdout).toBe("");
    expect(JSON.parse(stderr.trim()).error).toBe(
      'akm config get takes 1 positional argument, but got 2: "output.format" "extra".',
    );
  });
});

// S11 item 1/2: the sectioned root help groups top-level commands instead of
// citty's flat alphabetical-by-declaration COMMANDS dump, and hides the
// self-update-only `migrate` group from it (while it still executes).
describe("S11: sectioned root help", () => {
  test("bare akm prints the sectioned overview and exits 0", () => {
    const { status, stdout, stderr } = spawnCli([], { cwd: repoRoot });
    expect(status).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("AGENT LOOP");
    expect(stdout).toContain("Run `akm help <command>`");
  });

  test("akm --help pins section order and command membership", () => {
    const { stdout } = spawnCli(["--help"], { cwd: repoRoot });
    const headings = ["AGENT LOOP", "ASSETS", "AUTOMATION", "SYSTEM"];
    const sections = Object.fromEntries(
      headings.map((heading, index) => {
        const start = stdout.indexOf(`${heading}\n`);
        const end = index + 1 < headings.length ? stdout.indexOf(`\n${headings[index + 1]}\n`, start) : stdout.length;
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(start);
        const commands = stdout
          .slice(start + heading.length + 1, end)
          .split("\n")
          .flatMap((line) => line.match(/^ {2}(\S+)\s{2,}/)?.[1] ?? []);
        return [heading, commands];
      }),
    );
    expect(sections).toEqual({
      "AGENT LOOP": ["curate", "search", "show", "rules", "feedback", "remember"],
      ASSETS: ["import", "clone", "bundle", "env", "secret", "sync", "proposal"],
      AUTOMATION: ["run", "exec", "improve", "judge", "agent", "command", "workflow", "task"],
      SYSTEM: [
        "setup",
        "index",
        "lint",
        "doctor",
        "health",
        "metrics",
        "config",
        "models",
        "registry",
        "info",
        "log",
        "migrate",
        "help",
        "hints",
        "upgrade",
        "completions",
      ],
    });
    expect(stdout).toContain("Run `akm help <command>`");
    expect(stdout).toContain("Agents: run `akm hints`");
  });

  test("akm --help lists migrate in the SYSTEM section", () => {
    // Previously hidden (S11): the upgrade instructions tell users to run
    // `akm migrate status`/`apply` first, so the command needs to be
    // discoverable from `akm --help` rather than a self-update-only secret.
    const { stdout } = spawnCli(["--help"], { cwd: repoRoot });
    expect(stdout).toContain("  migrate ");
  });

  test("akm migrate status still executes", () => {
    // Not asserting exit 0 — status depends on ambient config/DB state this
    // suite doesn't sandbox for this one subprocess.
    const { stdout, stderr } = spawnCli(["migrate", "status"], { cwd: repoRoot });
    expect(stderr).not.toContain("Unknown command");
    expect(`${stdout}${stderr}`).toContain('"status"');
  });

  test("akm migrate --help renders its own usage", () => {
    const { status, stdout, stderr } = spawnCli(["migrate", "--help"], { cwd: repoRoot });
    expect(status).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("akm migrate");
    expect(stdout).toContain("USAGE");
  });

  test("bare akm help prints the same sectioned overview and exits 0", () => {
    const { status, stdout } = spawnCli(["help"], { cwd: repoRoot });
    expect(status).toBe(0);
    expect(stdout).toContain("AGENT LOOP");
    expect(stdout).toContain("Run `akm help <command>`");
  });

  test.each(["bundle", "env", "task"])("akm help %s renders that command's usage", (command) => {
    const { status, stdout, stderr } = spawnCli(["help", command], { cwd: repoRoot });
    expect(status).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain(`akm ${command}`);
    expect(stdout).toContain("USAGE");
  });

  test("akm bundle add --help lists every registry adapter id in --adapter's description (#909)", () => {
    // Regression: there was no way to discover the valid `bundles.<name>.adapter`
    // names from the CLI at all (`akm bundle add --help` named no `--adapter`
    // flag, let alone a registry listing). RED on old code: no `--adapter` flag
    // existed, so none of these assertions held.
    const { status, stdout, stderr } = spawnCli(["bundle", "add", "--help"], { cwd: repoRoot });
    expect(status).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("--adapter");
    for (const id of adapterIds()) {
      expect(stdout).toContain(id);
    }
    expect(stdout).toContain("--credential");
    expect(stdout).toContain("secrets/name");
  });

  test("akm bundle update --help documents scheduling and lock-aware automation (#967/#976)", () => {
    const { status, stdout, stderr } = spawnCli(["bundle", "update", "--help"], { cwd: repoRoot });
    expect(status).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("--skip-if-locked");
    expect(stdout).toContain("schedule this command");
    // #1096: --yes stays accepted (no UNKNOWN_FLAG for existing scripts) but does nothing.
    expect(stdout).toContain("--yes");
    expect(stdout).toContain("Deprecated, no effect");
  });

  test("akm task --help says how to list tasks and read one, which `akm task` has no subcommand for", () => {
    const { stdout } = spawnCli(["task", "--help"], { cwd: repoRoot });
    expect(stdout).toContain("akm search --type task");
    expect(stdout).toContain("akm show tasks/<id>");
  });

  test("akm task run --help includes the akm prefix on nested USAGE lines", () => {
    const { stdout } = spawnCli(["task", "run", "--help"], { cwd: repoRoot });
    expect(stdout).toContain("akm task run");
  });
});

// R-051: five TERMINAL leaf commands (akm health, akm index, akm lint, the
// former akm log tail, and akm hints) were declared via a raw
// `defineCommand`/inline `runWithJsonErrors` rather than `defineJsonCommand`,
// so they did not automatically inherit `GLOBAL_OUTPUT_ARGS`
// (src/cli/shared.ts) the way every `defineJsonCommand` leaf does. All five
// already PARSED `--format`/`--detail`/`--shape`/`--output` correctly (none
// declares a positional a stray value could fall into), so this was a
// `--help` visibility / consistency gap, not a live parsing defect. This
// package (PKG-8) owns and fixed three of the five (`health`/`index`/
// `lint`); the other two (`log tail`, `hints`) lived in
// src/commands/observability-cli.ts, owned by a different package at the
// time — `hints` is format-exempt (see
// `formatExemptSurfaces()` below), and `log tail` was the last one, fixed by
// the W3-A backlog package. All six leaves now declare the flags, so the
// allowlist this comment used to describe is gone: the guard below simply
// fails loudly on any leaf that doesn't declare them. The config file selector
// is intentionally omitted on dynamic input commands: their --config remains
// an asset input, while a root-prefix --config still selects the AKM file.
//
// Scope note: this walk only considers TERMINAL leaves — commands with a
// `run` and no `subCommands` of their own. `defineGroupCommand`-based
// dispatch groups (`akm graph`, `akm task`, `akm proposal`, …) also have a
// `run` (their subcommand-routing + bare-invocation guard), but whether
// their OWN bare-invocation behavior needs `GLOBAL_OUTPUT_ARGS` is a
// separate, broader question this triage item didn't scope or fix. Note: as
// of 0.9.0 (owner ruling 12) the canonical bare-group behavior is a usage
// error (exit 2) via `defineGroupCommand`'s shared default, not a
// command-specific `output()` call — `akm graph`'s bare invocation used to
// call `output()` directly (the gap this comment originally flagged) but no
// longer does. Some other groups may still carry a similar gap where
// `defaultRun` remains an explicit override; touching those means editing
// files this package does not own.
describe("GLOBAL_OUTPUT_ARGS coverage guard (R-051)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: walking citty's dynamically-shaped command tree
  type AnyCittyCommandForTest = Record<string, any>;

  interface RunnableCommand {
    /** Space-joined path, e.g. "log tail". */
    path: string;
    args: Record<string, unknown>;
    /** The command or one above it is declared `formatExempt`. */
    formatExempt: boolean;
    /** The command owns `--config` as a dynamic input (`configFile: false`). */
    ownsConfigInput: boolean;
  }

  /**
   * Walk the full `main` command tree and collect every TERMINAL leaf — a
   * node with its own `run` and no `subCommands` of its own — at every
   * depth. Excludes both pure routing groups with no `run` at all (never
   * render output on their own) and `defineGroupCommand` dispatch groups
   * that have both a `run` AND `subCommands` (out of scope — see the
   * describe-block comment above). 0.9.0 CLI overhaul (S3): `akm log` was
   * one such pure routing group (`list`/`tail` subcommands); it is now
   * itself a terminal leaf (the `tail` subcommand was dropped) and so is
   * swept up by this walk like any other leaf. `akm lessons` (the other
   * former example here) was dropped entirely.
   */
  function collectTerminalLeafCommands(
    cmd: AnyCittyCommandForTest,
    parentPath: readonly string[] = [],
    inheritedExempt = false,
  ): RunnableCommand[] {
    const formatExempt = inheritedExempt || cmd.formatExempt === true;
    const results: RunnableCommand[] = [];
    const subCommands = cmd.subCommands as Record<string, AnyCittyCommandForTest> | undefined;
    const hasSubCommands = !!subCommands && Object.keys(subCommands).length > 0;
    if (typeof cmd.run === "function" && parentPath.length > 0 && !hasSubCommands) {
      results.push({
        path: parentPath.join(" "),
        args: (cmd.args ?? {}) as Record<string, unknown>,
        formatExempt,
        ownsConfigInput: cmd.configFile === false,
      });
    }
    if (subCommands) {
      for (const [key, sub] of Object.entries(subCommands)) {
        results.push(...collectTerminalLeafCommands(sub, [...parentPath, key], formatExempt));
      }
    }
    return results;
  }

  test("every non-format-exempt terminal leaf declares GLOBAL_OUTPUT_ARGS", () => {
    const requiredKeys = Object.keys(GLOBAL_OUTPUT_ARGS);
    const leaves = collectTerminalLeafCommands(main as unknown as AnyCittyCommandForTest);
    expect(leaves.length).toBeGreaterThan(20); // sanity: the walk actually found the tree

    const missing: string[] = [];
    for (const { path, args, formatExempt, ownsConfigInput } of leaves) {
      if (formatExempt) continue;
      const argKeys = new Set(Object.keys(args));
      const hasAll = requiredKeys.every((key) => (key === "config" && ownsConfigInput) || argKeys.has(key));
      if (!hasAll) missing.push(`akm ${path}`);
    }
    expect(missing).toEqual([]);
  });

  test("the three PKG-8-owned sites (health, index, lint) declare GLOBAL_OUTPUT_ARGS", () => {
    const requiredKeys = Object.keys(GLOBAL_OUTPUT_ARGS);
    const leaves = collectTerminalLeafCommands(main as unknown as AnyCittyCommandForTest);
    for (const path of ["health", "index", "lint"]) {
      const leaf = leaves.find((entry) => entry.path === path);
      expect(leaf).toBeDefined();
      const argKeys = new Set(Object.keys(leaf?.args ?? {}));
      for (const key of requiredKeys) {
        expect(argKeys.has(key)).toBe(true);
      }
    }
  });
});
