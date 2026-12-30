#!/usr/bin/env bun
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Runtime guard: the akm-cli npm package bootstraps with Node.js >= 22.15
// (#465, #560), then its launcher prefers a working Bun >= 1.0 when available.
// The runtime boundary (src/runtime.ts, src/storage/database.ts) supports both.
// Under Node the CLI must be launched via the
// `dist/cli-node.mjs` wrapper, which registers the text-import loader hook
// before this module graph loads; running `node dist/cli.js` directly still
// works for code paths that touch no embedded text asset, but the wrapper is
// the supported entry. The hard floor is Node 22.15 (`process.execve`; `@clack/core` imports
// `node:util`'s `styleText` (added in Node 20.12) — Node 18 (EOL) throws at import.
{
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  if (!isBun) {
    const [major = 0, minor = 0] = (process.versions.node ?? "0")
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
    const nodeOk = major > 22 || (major === 22 && minor >= 15);
    if (!nodeOk) {
      console.error(
        "\n  ERROR: the akm-cli npm package requires Node.js >= 22.15.\n" +
          `  Detected Node.js ${process.versions.node ?? "unknown"}.\n` +
          "  Bun >= 1.0 is optional for execution; it does not replace the Node.js bootstrap.\n" +
          "  Upgrade Node.js (https://nodejs.org), or install the runtime-free standalone binary:\n" +
          "    curl -fsSL https://github.com/itlackey/akm/releases/latest/download/install.sh | bash\n",
      );
      process.exit(1);
    }
  }
}

// Global error handlers (#478) — route any async work outside the
// `runWithJsonErrors` envelope through the same JSON shape so users never see
// a raw stack trace. Background timers, fire-and-forget appendEvent writes,
// and lazy `import()` failures are the typical sources. Registered before
// any other top-level work so the startup IIFE banner and the stale-DB
// cleanup are also covered.
// A reader that closed early (`akm search … | head`) is not a failure of the work: the command keeps
// running, its remaining output goes nowhere, and the process ends with the code the work earned.
// Only our own stdio is forgiven: an EPIPE from a socket (an embedding or LLM call) is still a failure.
installCrashHandlers();

import fs from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { type ArgsDef, type CommandDef, parseArgs, renderUsage, runCommand } from "citty";
import {
  defineGroupCommand,
  EXIT_CODES,
  emitJsonError,
  GLOBAL_OUTPUT_ARGS,
  runWithJsonErrors,
  withoutHelpHiddenArgs,
} from "./cli/command";
import {
  commandsOnPath,
  defineCommand,
  HELP_SECTIONS,
  loadSubCommand,
  loadSubCommands,
  subCommandOf,
  subCommandsOf,
} from "./cli/command-traits";
import { installCrashHandlers } from "./cli/crash-handlers";
import { warnDeprecatedUse } from "./cli/deprecations";
import {
  type CittyArgsDefinitionForScan,
  findCittyTopLevelCommandIndex,
  resolveHelpMigrateVersionArg,
} from "./cli/invocation";
import { isUnresolvedScheduledRun, runPassthroughFrom, setRunTarget } from "./cli/run-target";
import {
  assertKnownFlags,
  assertNoStrayPositionals,
  consumeConfigFileFlag,
  type FlagScanCommand,
} from "./cli/unknown-flags";
import { startUsage, type UsageCommand, usageCaptureOff } from "./cli/usage";
import { DOCTOR_ALIASES } from "./commands/doctor-aliases";
import { closestMatch } from "./core/closest-match";
import type { AkmConfig } from "./core/config/config";
import { UsageError, type UsageErrorCode } from "./core/errors";
import { createParsedInvocation, type ParsedInvocation, setParsedInvocation } from "./core/invocation";
import { getConfigPath } from "./core/paths";
import { hasPendingEmbeddings } from "./core/pending-embeddings";
import { isTerminal, stdout } from "./core/stdio";
import { plainize, shouldDecorate } from "./core/tty";
import { info, setQuiet, setVerbose, warn } from "./core/warn";
import { initOutputMode } from "./output/context";
import { consumeSchedulerContextArg } from "./tasks/scheduler-invocation";
import { pkgVersion } from "./version";

/** `--quiet` and `--verbose` among the invocation's own tokens. */
export function applyEarlyStderrFlags(invocation: ParsedInvocation): void {
  if (invocation.ownArgs.includes("--quiet") || invocation.ownArgs.includes("-q")) {
    setQuiet(true);
  }
  if (invocation.ownArgs.includes("--verbose")) {
    setVerbose(true);
  }
}

/**
 * Module Naming:
 * - sources/*           : Asset operations (search, show, add, clone)
 * - sources/providers/* : Runtime data source providers (filesystem, git, website, npm)
 * - registry/*          : Discovery from remote registries (npm, GitHub)
 * - installed-stashes   : Unified source operations (list, remove, update)
 */

const completionsCommand = defineCommand({
  help: { section: "SYSTEM", order: 160 },
  formatExempt: true,
  meta: {
    name: "completions",
    description: "Generate or install shell completion script",
  },
  args: {
    install: {
      type: "boolean",
      description: "Install completions to the appropriate directory",
      default: false,
    },
    shell: {
      type: "string",
      description: "Shell type (bash)",
      default: "bash",
    },
  },
  run({ args }) {
    // An unsupported `--shell` value must reach the standard JSON envelope as
    // the classified exit-2 usage error, not escape to citty's top-level error
    // handling as a raw stack trace (`completions` is format-exempt, so it
    // stays a raw `defineCommand` rather than `defineJsonCommand`, but still
    // needs the same error-classification wrapper other bare `defineCommand`s
    // in this file use, e.g. `help migrate` below).
    return runWithJsonErrors(async () => {
      if (args.shell !== "bash") {
        throw new UsageError(`Unsupported shell: ${args.shell}. Only bash is supported.`);
      }
      const { generateBashCompletions, installBashCompletions } = await import("./commands/completions");
      await loadSubCommands(main);
      const script = generateBashCompletions(main);
      if (args.install) {
        const dest = installBashCompletions(script);
        info(`Completions installed to ${dest}`);
        info(`Restart your shell or run:  source ${dest}`);
      } else {
        stdout().write(script);
      }
    });
  },
});

/**
 * The top-level commands. Each is imported when it is typed ({@link loadInvokedCommand}), so a command loads its own
 * code and no other's; the command overview and completions, which read them all, import them all.
 */
const commands = {
  setup: () => import("./commands/setup-cli").then((m) => m.setupCommand),
  index: () => import("./commands/sources/stash-cli").then((m) => m.indexCommand),
  doctor: () => import("./commands/health-cli").then((m) => m.doctorCommand),
  ...DOCTOR_ALIASES,
  bundle: () => import("./commands/sources/bundle-cli").then((m) => m.bundleCommand),
  upgrade: () => import("./commands/sources/sources-cli").then((m) => m.upgradeCommand),
  search: () => import("./commands/read/search-cli").then((m) => m.searchCommand),
  curate: () => import("./commands/read/search-cli").then((m) => m.curateCommand),
  show: () => import("./commands/read/search-cli").then((m) => m.showCommand),
  rules: () => import("./commands/read/rules-cli").then((m) => m.rulesCommand),
  run: () => import("./commands/run-cli").then((m) => m.runAssetCommand),
  exec: () => import("./commands/exec-cli").then((m) => m.execCommand),
  workflow: () => import("./commands/workflow-cli").then((m) => m.workflowCommand),
  remember: () => import("./commands/read/remember-cli").then((m) => m.rememberCommand),
  import: () => import("./commands/sources/stash-cli").then((m) => m.importKnowledgeCommand),
  sync: () => import("./commands/sources/sources-cli").then((m) => m.syncCommand),
  clone: () => import("./commands/sources/sources-cli").then((m) => m.cloneCommand),
  registry: () => import("./commands/registry-cli").then((m) => m.registryCommand),
  migrate: () => import("./commands/migrate-cli").then((m) => m.migrateCommand),
  config: () => import("./commands/config-cli").then((m) => m.configCommand),
  models: () => import("./commands/models-cli").then((m) => m.modelsCommand),
  feedback: () => import("./commands/feedback-cli").then((m) => m.feedbackCommand),
  agent: () => import("./commands/agent/contribute-cli").then((m) => m.agentCommand),
  command: () => import("./commands/command/command-cli").then((m) => m.commandCommand),
  lint: () => import("./commands/agent/contribute-cli").then((m) => m.lintCommand),
  improve: () => import("./commands/improve/improve-cli").then((m) => m.improveCommand),
  proposal: () => import("./commands/proposal/proposal-cli").then((m) => m.proposalCommand),
  completions: completionsCommand,
  env: () => import("./commands/env/env-cli").then((m) => m.envCommand),
  secret: () => import("./commands/env/secret-cli").then((m) => m.secretCommand),
  task: () => import("./commands/tasks/tasks-cli").then((m) => m.taskCommand),
  hints: () => import("./commands/hints-cli").then((m) => m.hintsCommand),
};

/** Help as every akm output is: citty colors it, and the color stays only where akm's one color rule (`shouldDecorate`) allows it. */
function helpText(text: string): string {
  return shouldDecorate() ? text : stripVTControlCharacters(text);
}

/** Leaf `--help`: usage without the hidden args and the shared global flags, then one pointer line. */
async function showCommandUsage(command: AnyCittyCommand, path: readonly string[]): Promise<void> {
  console.log(
    `${helpText(await renderUsage(withoutHelpHiddenArgs(command) as CommandDef, buildUsageParentForPath(path) as CommandDef))}\n`,
  );
  console.log("Global flags: --format, --detail, --output, -q/--quiet, --verbose (see `akm --help`)");
}

function commandHelpTopic(name: string): AnyCittyCommand {
  return defineCommand({
    meta: { name, description: `Print help for akm ${name}` },
    async run() {
      await showCommandUsage((await loadSubCommand(main as AnyCittyCommand, name)) as AnyCittyCommand, [name]);
    },
  });
}

// `migrate` is excluded here even though it's a normal, now-visible SYSTEM
// command (see `renderCommandSections` below): `help`'s own `migrate` subcommand
// (registered below) intentionally shadows this generic command-usage
// renderer with release-notes lookup instead — `akm help migrate <version>`
// prints migration guidance, not `migrate`'s own `--help` usage block. That
// usage block is still reachable directly via `akm migrate --help`.
const commandHelpTopics = Object.fromEntries(
  Object.keys(commands)
    .filter((name) => name !== "migrate")
    .map((name) => [name, commandHelpTopic(name)]),
);

const helpCommand = defineGroupCommand({
  help: { section: "SYSTEM", order: 130 },
  bypassConfig: true,
  formatExempt: true,
  meta: {
    name: "help",
    description:
      "Print the command overview, detailed help for a command, agent instructions, or a release's migration guidance",
  },
  subCommands: {
    ...commandHelpTopics,
    migrate: defineCommand({
      meta: {
        name: "migrate",
        description:
          "Print release notes and migration guidance for a version. Bundled notes live in docs/migration/release-notes/<version>.md; an unknown version lists what's available.",
      },
      args: {
        version: {
          type: "positional",
          description: "Version to review (for example 0.6.0, v0.6.0, 0.6.0-rc1, or latest)",
          required: false,
        },
      },
      run({ args }) {
        return runWithJsonErrors(async () => {
          const version = resolveHelpMigrateVersionArg(typeof args.version === "string" ? args.version : undefined);
          if (!version?.trim()) {
            throw new UsageError(
              "Usage: akm help migrate <version>.",
              "MISSING_REQUIRED_ARGUMENT",
              "Pass a version like `0.6.0`, `v0.6.0`, `0.6.0-rc1`, or `latest`.",
            );
          }
          const { renderMigrationHelp } = await import("./commands/sources/migration-help");
          stdout().write(renderMigrationHelp(version));
        });
      },
    }),
  },
  async defaultRun() {
    stdout().write(`${await renderSectionedRootHelp()}\n`);
  },
});

// Root `--help` text for the exit-code table. `EXIT_CODES` (src/cli/command.ts)
// is the single source of the numbers; this only supplies the prose next to
// each one, so there is no third, independently-drifting copy of the table
// (the other copy is errors.ts's doc comment, which documents by reference
// instead of repeating the numbers).
const EXIT_CODE_DESCRIPTIONS: ReadonlyArray<readonly [number, string]> = [
  [EXIT_CODES.SUCCESS, "success"],
  [EXIT_CODES.GENERAL, "not found / command-reported failure"],
  [EXIT_CODES.USAGE, "usage error"],
  [EXIT_CODES.HEALTH_WARN, "health warn (akm doctor)"],
  [EXIT_CODES.INTERNAL, "internal / unclassified error"],
  [
    EXIT_CODES.TEMPFAIL,
    "transient (retry shortly — another akm process holds a lock or is writing state.db or index.db)",
  ],
  [EXIT_CODES.CONFIG, "config error"],
];

function renderExitCodesHelp(): string {
  return EXIT_CODE_DESCRIPTIONS.map(([code, description]) => `  ${String(code).padEnd(4)}${description}`).join("\n");
}

export const main = defineCommand({
  meta: {
    name: "akm",
    version: pkgVersion,
    description:
      "Agent Knowledge Manager — search, show, and manage assets from your bundle.\n\n" +
      `Exit codes:\n${renderExitCodesHelp()}`,
  },
  args: {
    // Single-sourced from GLOBAL_OUTPUT_ARGS (src/cli/command.ts) so root help
    // and leaf help state identical text. format/detail get their `default`
    // added here only — the description text itself is never redeclared.
    ...GLOBAL_OUTPUT_ARGS,
    format: { ...GLOBAL_OUTPUT_ARGS.format, default: "json" },
    detail: { ...GLOBAL_OUTPUT_ARGS.detail, default: "brief" },
  },
  // No prototype: citty takes any name `in` this for a command, and `akm constructor` is none.
  subCommands: Object.assign(Object.create(null), commands, { help: helpCommand }),
});

const MAIN_TOP_LEVEL_ARGS = main.args as ArgsDef;

/**
 * Exported so `akm task run`'s input-flags coverage can pin that an undeclared,
 * per-task dynamic flag (e.g. `--scope all`) does not change this
 * classification — it parses only `args.id` off the declared args and
 * tolerates extra tokens (citty's non-strict `parseArgs`).
 */
export function isTaskRunWithId(argv: readonly string[]): boolean {
  const args = argv.slice(2);
  const taskIndex = findCittyTopLevelCommandIndex(args, MAIN_TOP_LEVEL_ARGS);
  if (args[taskIndex] !== "task" || args[taskIndex + 1] !== "run") return false;
  const [, run] = commandsOnPath(main as AnyCittyCommand, ["task", "run"]);
  try {
    const { id }: Record<string, unknown> = parseArgs(args.slice(taskIndex + 2), run?.args as ArgsDef);
    return typeof id === "string" && id.length > 0;
  } catch {
    return false;
  }
}

/** Recovery/setup surfaces must remain reachable when config.json is invalid. */
export function shouldBypassConfigStartup(invocation: ParsedInvocation): boolean {
  const args = invocation.ownArgs;
  if (args.includes("--help") || args.includes("-h") || args.includes("--version") || args.includes("-v")) return true;
  // Bare `akm` (no subcommand at all) renders the same sectioned root-help
  // text as `akm help` — never touches config either.
  if (args.length === 0) return true;
  if (isTaskRunWithId(invocation.argv) || isUnresolvedScheduledRun()) return true;
  return commandsOnPath(main, resolveCittyCommandPath(main, args)).some((command) => command.bypassConfig);
}

/**
 * Whether `argv` resolves to `info` or `doctor info` — used by
 * `runCli` (and mirrored in `tests/_helpers/cli.ts`) to scope the startup
 * config read's best-effort fallback to `info` alone. `info` is NOT on
 * {@link shouldBypassConfigStartup}'s allowlist: unlike a bare bypass, it
 * still reads a valid config's `output.format`/`output.detail` like any
 * other command, it just must not be aborted by one it cannot read (see
 * `assembleInfo`'s doc comment, src/commands/sources/info.ts, for why).
 * Every other command reads config exactly as before — a broken config
 * throws here and the command never runs.
 */
export function isInfoCommand(invocation: ParsedInvocation): boolean {
  return ["info", "doctor info"].includes(resolveCittyCommandPath(main, invocation.ownArgs).join(" "));
}

// ── Top-level driver (replaces citty's `runMain`) ───────────────────────────
//
// citty's own `runMain` catches EVERY error escaping `runCommand` —
// including its unexported `CLIError`, thrown for "Unknown command …", "No
// command specified.", "Missing required argument/positional …", and invalid
// enum values — and unconditionally calls `process.exit(1)`, regardless of
// error kind (node_modules/citty/dist/index.mjs). That collapsed usage
// mistakes (`akm totally-bogus`, `akm wiki list`, bare `akm log`) onto exit
// code 1 instead of the documented usage-error code 2 (STABILITY.md's
// exit-code table), and there is no way to override it from outside
// `runMain`'s own call frame: once it calls `process.exit`, nothing run
// afterward — including a `finally` further up the stack — gets a chance to
// execute. So the CLI drives citty's exported `runCommand` directly instead
// of `runMain`, replicating `runMain`'s `--help` / `--version`
// short-circuits and its CLIError → usage-banner rendering, but classifying
// a CLIError as USAGE (2) instead of GENERAL (1). Every other error escaping
// this boundary keeps the GENERAL (1) mapping — this only
// reclassifies the one error family citty itself throws before any of our
// own command bodies (and their `runWithJsonErrors` / `emitJsonError`
// classification) ever run.

const HELP_FLAGS = ["--help", "-h"];
const VERSION_FLAGS = ["--version", "-v"];

// biome-ignore lint/suspicious/noExplicitAny: citty command tree uses dynamic shapes (same precedent as src/commands/completions.ts and defineGroupCommand in src/cli/command.ts)
type AnyCittyCommand = CommandDef<any>;

/**
 * Duck-types citty's internal, unexported `CLIError`
 * (node_modules/citty/dist/index.mjs) — the class `runCommand` throws for
 * "Unknown command …", "No command specified.", "Missing required
 * argument/positional …", and invalid enum values. citty does not export
 * this class, so `instanceof` isn't available; `name` is set in its
 * constructor (`this.name = "CLIError"`) and is stable across the pinned
 * `citty@^0.2.2` dependency.
 */
function isCittyCliError(error: unknown): error is Error {
  return error instanceof Error && error.name === "CLIError";
}

/**
 * Re-implementation of citty's own (unexported) `resolveSubCommand`: walks
 * `rawArgs` down the subcommand tree the same way its private
 * `findSubCommandIndex` / `_findSubCommand` do, so an explicit `--help`
 * renders the deepest command the user was actually invoking, matching what
 * citty's own `runMain` would have shown.
 */
function resolveDeepestCittyCommand(cmd: AnyCittyCommand, rawArgs: readonly string[]): AnyCittyCommand {
  return (commandsOnPath(cmd, resolveCittyCommandPath(cmd, rawArgs)).at(-1) as AnyCittyCommand | undefined) ?? cmd;
}

function resolveCittyCommandPath(
  cmd: AnyCittyCommand,
  rawArgs: readonly string[],
  path: readonly string[] = [],
): string[] {
  if (!cmd.subCommands) return [...path];
  const index = findCittyTopLevelCommandIndex(rawArgs, (cmd.args ?? {}) as CittyArgsDefinitionForScan);
  const name = index >= 0 ? rawArgs[index] : undefined;
  const sub = name === undefined ? undefined : subCommandOf(cmd, name);
  if (name === undefined || !sub) return [...path];
  return resolveCittyCommandPath(sub, rawArgs.slice(index + 1), [...path, name]);
}

/**
 * `showUsage`/`renderUsage` (citty) render a subcommand's own USAGE line as
 * `${parentMeta.name} ${cmdMeta.name}` using only the DIRECT parent — for a
 * two-deep command (`akm task run`) that renders `task run`, silently
 * dropping the `akm ` root prefix every top-level command's `--help` already
 * shows. Building a synthetic parent whose `meta.name` is the full prefix
 * (`akm task`) fixes it for any depth without patching the vendored
 * dependency.
 */
function buildUsageParentForPath(path: readonly string[]): AnyCittyCommand {
  // `version` carries through too — citty's renderUsage falls back to
  // `parentMeta.version` when the resolved command itself declares none
  // (true of every subcommand here), and the real parent it substitutes for
  // always resolves to `main`, which does declare one.
  return {
    meta: {
      name: ["akm", ...path.slice(0, -1)].join(" "),
      version: pkgVersion,
    },
  };
}

// ── Sectioned root help ────────────────────────────────────────────────
//
// citty's own generated COMMANDS list is a flat, unordered dump of every
// top-level command — fine for a handful of commands, not for the ~28 this
// CLI has grown to. Groups them instead under fixed sections mirroring
// how they're actually used, reusing citty's own `renderUsage` for the
// banner/USAGE/OPTIONS portion (so it stays byte-identical to every
// subcommand's own `--help`) and replacing only the COMMANDS section.

/** Abbreviations whose trailing period does not end a sentence. */
const NON_TERMINAL_ABBREVIATIONS = ["e.g.", "i.e.", "etc.", "vs."];

/**
 * First sentence of a description, for the root command list.
 *
 * Several commands carry multi-paragraph descriptions that are correct on
 * `akm <cmd> --help` but turn the root listing back into the undifferentiated
 * wall this section replaced (a single command's description ran past 1k
 * characters on one row).
 */
function firstSentence(text: string): string {
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== "." && line[i] !== "!" && line[i] !== "?") continue;
    const candidate = line.slice(0, i + 1);
    const next = line[i + 1];
    if (next !== undefined && next !== " ") continue;
    if (NON_TERMINAL_ABBREVIATIONS.some((abbr) => candidate.toLowerCase().endsWith(abbr))) continue;
    return candidate;
  }
  return line;
}

function topLevelCommandDescription(name: string): string {
  const sub = subCommandOf(main as AnyCittyCommand, name);
  return firstSentence((sub?.meta as { description?: string } | undefined)?.description ?? "");
}

function formatCommandRows(names: readonly string[]): string {
  const width = Math.max(...names.map((name) => name.length));
  return names.map((name) => `  ${name.padEnd(width)}  ${topLevelCommandDescription(name)}`).join("\n");
}

function renderCommandSections(): string {
  const listed = subCommandsOf(main as AnyCittyCommand).flatMap(([name, { help }]) =>
    help ? [{ name, ...help }] : [],
  );
  return HELP_SECTIONS.map((title) => {
    const rows = listed.filter(({ section }) => section === title).sort((a, b) => a.order - b.order);
    return `${title}\n${formatCommandRows(rows.map(({ name }) => name))}`;
  }).join("\n\n");
}

/**
 * Sectioned replacement for citty's root COMMANDS list. Reuses
 * `renderUsage(main)` for the banner + exit-code table (kept verbatim) +
 * USAGE line + global OPTIONS, then cuts the string before citty's own
 * "COMMANDS" heading (present because `main` has `subCommands`) and appends
 * the grouped sections plus a one-line bundle/ref-grammar tagline and the
 * `akm hints` pointer. Every root-help site prints this, in the color `helpText` allows.
 */
async function renderSectionedRootHelp(): Promise<string> {
  await loadSubCommands(main);
  const base = await renderUsage(main as CommandDef, undefined);
  const commandsHeadingIndex = base.indexOf("COMMANDS");
  // Cut at the START of the heading's own line, not the word itself — the
  // word is preceded by citty's own ANSI bold/underline escape codes, and
  // slicing mid-line would leave a dangling open escape sequence.
  const cutIndex = commandsHeadingIndex === -1 ? -1 : base.lastIndexOf("\n", commandsHeadingIndex);
  const head = (cutIndex === -1 ? base : base.slice(0, cutIndex)).replace(/\n+$/, "");
  const epilogue = [
    'A "bundle" is your managed directory of assets (skills, agents, memories, workflows, ...). Refs use the ' +
      "grammar [bundle//]conceptId[#fragment], where the concept id is the bundle's own path for the asset — " +
      "e.g. `akm show skills/deploy`, or `akm show work//skills/deploy` for a named bundle. Copy ids from " +
      "`akm search` output rather than synthesizing them.",
    "",
    "Run `akm help <command>` or `akm <command> --help` for details on any command.",
    "Agents: run `akm hints` for the guide.",
  ].join("\n");
  return helpText([head, "", renderCommandSections(), "", epilogue].join("\n"));
}

/**
 * Walk down the subcommand tree the same way {@link resolveDeepestCittyCommand}
 * does, but stop and report the first token that fails to resolve instead of
 * silently giving up — the attempted spelling plus its sibling candidate set,
 * for the did-you-mean suggestion below. Returns undefined when every token
 * resolved (e.g. "no command specified", or a missing positional/flag on an
 * otherwise-valid command) — there is no unknown NAME to suggest a fix for.
 */
function findUnknownCommandAttempt(
  rawArgs: readonly string[],
): { attempted: string; candidates: string[]; parentPath: string[] } | undefined {
  let cmd: AnyCittyCommand = main as AnyCittyCommand;
  let args = rawArgs;
  const parentPath: string[] = [];
  for (;;) {
    if (!cmd.subCommands) return undefined;
    const idx = findCittyTopLevelCommandIndex(args, (cmd.args ?? {}) as CittyArgsDefinitionForScan);
    const token = idx >= 0 ? args[idx] : undefined;
    if (token === undefined) return undefined;
    const sub = subCommandOf(cmd, token);
    if (!sub)
      return {
        attempted: token,
        candidates: Object.keys(cmd.subCommands),
        parentPath,
      };
    parentPath.push(token);
    cmd = sub;
    args = args.slice(idx + 1);
  }
}

/** Closest command within a length-scaled distance threshold (shared DP in cli/unknown-flags.ts). */
function closestCommandMatch(attempted: string, candidates: readonly string[]): string | undefined {
  return closestMatch(attempted, candidates, Math.floor(attempted.length / 3));
}

/**
 * citty's `CLIError` carries its own stable `.code` (not exported in its
 * types, but present on every instance — see {@link isCittyCliError}'s doc
 * comment): `E_UNKNOWN_COMMAND` for an unrecognized command/subcommand name,
 * `EARG`/`E_NO_COMMAND` for a missing required argument/positional or a bare
 * group with no `run`. Maps that to one of this CLI's own stable
 * `UsageErrorCode`s so the reclassified error (below) carries a real code
 * instead of the generic fallback.
 */
function cittyCliErrorUsageCode(error: Error & { code?: string }): UsageErrorCode {
  switch (error.code) {
    case "E_UNKNOWN_COMMAND":
      return "UNKNOWN_COMMAND";
    case "EARG":
    case "E_NO_COMMAND":
      return "MISSING_REQUIRED_ARGUMENT";
    default:
      return "INVALID_FLAG_VALUE";
  }
}

/**
 * Route a citty `CLIError` through the standard JSON envelope instead of
 * citty's own usage-banner + raw `console.error(message)`: the
 * one-line diagnosis is the error's own message (e.g. "Unknown command
 * foo"), and the hint is a short pointer — with a did-you-mean suggestion
 * prepended when the unresolved token is close to a real sibling command —
 * rather than the full ~46KB usage dump citty would otherwise print.
 */
function toUsageErrorFromCliError(error: Error, rawArgs: readonly string[]): UsageError {
  const code = cittyCliErrorUsageCode(error as Error & { code?: string });
  const attempt = code === "UNKNOWN_COMMAND" ? findUnknownCommandAttempt(rawArgs) : undefined;
  const suggestion = attempt ? closestCommandMatch(attempt.attempted, attempt.candidates) : undefined;
  const helpPointer = `Run \`${["akm", ...resolveCittyCommandPath(main, rawArgs), "--help"].join(" ")}\` for usage.`;
  const hint = suggestion ? `Did you mean \`${suggestion}\`? ${helpPointer}` : helpPointer;
  // citty colorizes error.message with ANSI escapes even when stdout/stderr
  // is not a TTY. Strip them so the JSON envelope's `error` field is plain
  // text instead of embedding raw escape sequences.
  const message = stripVTControlCharacters(error.message);
  return new UsageError(message, code, hint);
}

/** Normalize citty's private CLIError for the real entrypoint and in-process test harness. */
export function normalizeCittyCliError(error: unknown, rawArgs: readonly string[]): unknown {
  return isCittyCliError(error) ? toUsageErrorFromCliError(error, rawArgs) : error;
}

/**
 * Splice `list` after a bare group that has a `list` subcommand (`akm <group>` is `akm <group> list`, #1485; the
 * other groups keep the usage error) so its flags parse exactly as on `akm <group> list`. Help requests are left alone.
 */
export function insertBareListSubcommand(argv: string[]): string[] {
  const rawArgs = argv.slice(2);
  if (requestsHelp(createParsedInvocation(argv))) return argv;
  const index = findCittyTopLevelCommandIndex(rawArgs, (main.args ?? {}) as CittyArgsDefinitionForScan);
  const group = index >= 0 ? rawArgs[index] : undefined;
  if (group === undefined) return argv;
  const path = resolveCittyCommandPath(main, rawArgs);
  const groupCommand = commandsOnPath(main, path)[0];
  if (path.length !== 1 || !Object.hasOwn((groupCommand?.subCommands ?? {}) as object, "list")) return argv;
  // A word right after the group is an attempted (unknown) subcommand: let citty report it.
  const next = rawArgs[index + 1];
  if (next !== undefined && !next.startsWith("-")) return argv;
  return [...argv.slice(0, index + 3), "list", ...argv.slice(index + 3)];
}

/**
 * Import the command `argv` names and put it in the tree, for every reader of the tree that follows. A word that is
 * no command imports nothing here: citty reports it. A scheduler row of an earlier release may start with
 * `--scheduler-context <file>`, which is no declared flag, so the command is the word after its value where one reader
 * looks and that value where another does: both are imported.
 */
export async function loadInvokedCommand(argv: readonly string[]): Promise<void> {
  const args = argv.slice(2);
  for (const declared of [MAIN_TOP_LEVEL_ARGS, { ...MAIN_TOP_LEVEL_ARGS, "scheduler-context": { type: "string" } }]) {
    const name = args[findCittyTopLevelCommandIndex(args, declared as ArgsDef)];
    if (name !== undefined) await loadSubCommand(main as AnyCittyCommand, name);
  }
}

/**
 * The CLI's real startup sequence, extracted into a function so error paths
 * can `return` early — top-level `return` is a syntax error in an ES module.
 * `emitJsonError` (src/cli/command.ts) only records `process.exitCode` and
 * returns, so every direct call site here needs its own explicit `return;` to
 * stop the rest of startup from running after a fatal early error.
 */
export async function runCli(): Promise<void> {
  const originalArgs = process.argv.slice(2);
  let schedulerError: unknown;
  await loadInvokedCommand(process.argv);
  try {
    process.argv = consumeSchedulerContextArg(process.argv, process.env, provisionalInvocation(process.argv));
  } catch (error) {
    schedulerError = error;
  }
  // Select the config file first, so usage capture can read its `usage.capture` key.
  // A selection error is reported below, after usage capture starts, as before.
  let selectionError: unknown;
  try {
    // so --quiet silences the empty-AKM_CONFIG_FILE warning
    applyEarlyStderrFlags(provisionalInvocation(process.argv));
    selectConfigFile();
  } catch (error) {
    selectionError = error;
  }
  let invocation: ParsedInvocation;
  if (schedulerError === undefined && selectionError === undefined) {
    process.argv = insertBareListSubcommand(process.argv);
    invocation = await mintInvocation(process.argv);
  } else {
    invocation = provisionalInvocation(process.argv);
  }
  // Usage describes the line as typed, `--config` included, up to the same boundary as the invocation.
  const usageArgs = originalArgs.slice(
    0,
    originalArgs.length - (invocation.userArgs.length - invocation.ownArgs.length),
  );
  const finishUsage = await startUsage(
    main as UsageCommand,
    usageArgs,
    invocation.passthroughArgs().length,
    pkgVersion,
  );
  try {
    if (schedulerError !== undefined) {
      emitJsonError(schedulerError);
      return;
    }
    if (selectionError !== undefined) {
      emitJsonError(selectionError);
      return;
    }
    await runCliInvocation(invocation);
  } finally {
    // Deliver catchable signals queued during synchronous child execution.
    await new Promise<void>((resolve) => setImmediate(resolve));
    // After the command's own work; never changes output or exit code (see src/cli/usage-report.ts). At most one
    // command a day has a report to send, so no other loads it. The command itself may have turned capture off.
    if (finishUsage() && !usageCaptureOff(main as UsageCommand, usageArgs)) {
      const { reportUsageIfDue } = await import("./cli/usage-report");
      await reportUsageIfDue({ surface: "cli", version: pkgVersion, commands: main as UsageCommand });
    }
  }
}

/** Apply `--config <file>` (stripping it from argv) and normalise `AKM_CONFIG_FILE` to an absolute path. */
function selectConfigFile(): void {
  const configFile = consumeConfigFileFlag(main as FlagScanCommand, provisionalInvocation(process.argv));
  if (configFile.file !== undefined) process.env.AKM_CONFIG_FILE = configFile.file;
  process.argv = [...process.argv.slice(0, 2), ...configFile.args];
  // An empty AKM_CONFIG_FILE is ignored (warned once by getConfigPath), not turned into the default path.
  if (process.env.AKM_CONFIG_FILE?.trim()) process.env.AKM_CONFIG_FILE = getConfigPath();
  else if (process.env.AKM_CONFIG_FILE !== undefined) {
    getConfigPath();
    delete process.env.AKM_CONFIG_FILE;
  }
}

/** Where a top-level `run`'s ref sits in `userArgs`; `undefined` for any other command. */
function findRunCommand(userArgs: readonly string[]): { commandIndex: number; refIndex: number } | undefined {
  const commandIndex = findCittyTopLevelCommandIndex(userArgs, MAIN_TOP_LEVEL_ARGS);
  if (userArgs[commandIndex] !== "run") return undefined;
  const run = subCommandOf(main as AnyCittyCommand, "run");
  return {
    commandIndex,
    refIndex: findCittyTopLevelCommandIndex(userArgs.slice(commandIndex + 1), run?.args as ArgsDef),
  };
}

/**
 * The invocation as far as it is known before a `run` ref resolves: the tokens after the ref are not akm's
 * for every ref type but a script, so only those before it are read.
 */
function provisionalInvocation(argv: readonly string[]): ParsedInvocation {
  const run = findRunCommand(argv.slice(2));
  return setParsedInvocation(
    argv,
    run !== undefined && run.refIndex >= 0 ? { passthroughFrom: run.commandIndex + 1 + run.refIndex + 1 } : {},
  );
}

/**
 * Mint the process-wide {@link ParsedInvocation} for `argv`, the ONE place argv is parsed for the whole process.
 * For `akm run` this resolves the ref once (kept for the `run` command) and so learns whether the tokens after it
 * are akm's or a script's. Shared by `runCli` and the in-process test harness.
 */
export async function mintInvocation(argv: readonly string[]): Promise<ParsedInvocation> {
  const provisional = provisionalInvocation(argv);
  const run = findRunCommand(provisional.userArgs);
  if (run === undefined) {
    setRunTarget(undefined);
    return provisional;
  }
  // Resolving loads the config, which warns: `--quiet` before the ref already holds.
  applyEarlyStderrFlags(provisional);
  const { resolveRunTarget } = await import("./commands/run-cli");
  const target = await resolveRunTarget(provisional.userArgs.slice(run.commandIndex + 1));
  setRunTarget(target);
  const from = runPassthroughFrom(target);
  return setParsedInvocation(argv, from === undefined ? {} : { passthroughFrom: run.commandIndex + 1 + from });
}

/** Whether akm's own tokens ask for help. */
export function requestsHelp(invocation: ParsedInvocation): boolean {
  return HELP_FLAGS.some((flag) => invocation.ownArgs.includes(flag));
}

async function runCliInvocation(invocation: ParsedInvocation): Promise<void> {
  // Resolve output mode once at startup from the invocation's own tokens and persisted
  // config. All subsequent output() calls read from this in-memory singleton.
  // `initOutputMode` can throw a UsageError when --format/--detail values are
  // invalid; surface it through the same JSON-error path the rest of the CLI uses
  // rather than letting the raw exception escape with a stack trace.
  try {
    applyEarlyStderrFlags(invocation);
    // Off the bypass allowlist, every command reads config here exactly as
    // it always has: an invalid config.json throws, `emitJsonError` reports
    // it, and the command never runs — no side effect of its own body ever
    // happens (a lock taken, a network call made, a database opened
    // read-write). `akm info` is the ONE exception (see `assembleInfo`'s
    // doc comment, src/commands/sources/info.ts): only ITS read is
    // best-effort, falling back to the built-in defaults instead of
    // throwing. Scoped narrowly on purpose — an earlier version of this fix
    // made the read best-effort for every command, which silently changed
    // outcomes across the CLI (some commands that should refuse at exit 78
    // ran anyway; `health`/`index`/`config set`/`feedback` still failed,
    // but only after already taking a lock, opening a database read-write,
    // or making a network call).
    let outputDefaults: AkmConfig["output"];
    if (!shouldBypassConfigStartup(invocation)) {
      const { loadConfig } = await import("./core/config/config");
      try {
        outputDefaults = loadConfig().output;
      } catch (error) {
        if (!isInfoCommand(invocation)) throw error;
      }
    }
    initOutputMode(invocation.ownArgs, outputDefaults);
  } catch (error: unknown) {
    emitJsonError(error);
    return;
  }

  const commandPath = resolveCittyCommandPath(main, invocation.cittyArgs);

  // Every command that renders through output() honours all five --format
  // values. The commands declared `formatExempt` do not
  // render an envelope at all, so warn rather than pretend: silently ignoring
  // the flag makes the behaviour hard to discover. A warning, not an error, because the flag is harmless here and scripts that
  // pass --format globally to a mixed batch of commands should still work.
  if (
    (invocation.hasFlag("--format") || invocation.getFlagValue("--format") !== undefined) &&
    commandsOnPath(main, commandPath).some((command) => command.formatExempt)
  ) {
    warn(`[output] '--format' has no effect on 'akm ${commandPath.join(" ")}' — its output is not a result envelope.`);
  }

  warnDeprecatedUse(
    commandPath,
    invocation,
    resolveDeepestCittyCommand(main as AnyCittyCommand, invocation.cittyArgs).args as ArgsDef | undefined,
  );

  // First-time-user breadcrumb: when run with no subcommand AND no config
  // exists yet AND stderr is a TTY, print a friendly pointer to `akm setup`
  // above citty's auto-generated usage block. Triggers only when stdin/stderr
  // are interactive (so JSON-output users / CI consumers see nothing extra)
  // and stays silent for any flag-only invocation citty would handle itself
  // (--help, --version).
  (function maybePrintFirstTimeBanner(): void {
    // Fire only on completely bare `akm` invocation. Any explicit flag or
    // subcommand means the user knows what they want.
    if (invocation.userArgs.length > 0) return;
    if (!isTerminal(2)) return;
    try {
      // asset-io: config
      if (fs.existsSync(getConfigPath())) return;
    } catch {
      // If we can't resolve the config path, assume non-fresh and stay silent.
      return;
    }
    console.error(
      plainize(
        "👋 First time with akm? Run `akm setup` to get started.\n   Docs: https://github.com/itlackey/akm#readme\n",
      ),
    );
  })();

  const rawArgs = invocation.cittyArgs;
  let disposeLlmUsageSink = () => {};
  try {
    if (invocation.userArgs.length === 0) {
      stdout().write(`${await renderSectionedRootHelp()}\n`);
      return;
    }
    // Mirrors citty's own builtin-flag short-circuit in `runMain` (main's own
    // args never declare `help`/`h`/`version`/`v`, so both stay the fixed
    // defaults citty would have computed too).
    //
    // Scan only akm's OWN arguments: everything after the boundary belongs to
    // the child process or script (`akm env run <ref> -- tool --help`, `akm run
    // scripts/x --help`). Scanning the tail printed akm's usage and returned
    // without ever launching the requested command.
    if (requestsHelp(invocation)) {
      const resolved = resolveDeepestCittyCommand(main, rawArgs);
      if (resolved === (main as AnyCittyCommand)) {
        // Root `--help`: the sectioned overview, not citty's
        // flat COMMANDS dump.
        stdout().write(`${await renderSectionedRootHelp()}\n`);
      } else {
        const path = resolveCittyCommandPath(main, rawArgs);
        await showCommandUsage(resolved, path);
      }
      return;
    }
    if (invocation.userArgs.length === 1 && VERSION_FLAGS.includes(invocation.userArgs[0] as string)) {
      console.log(pkgVersion);
      return;
    }
    // citty's parseArgs (strict: false) silently ignores undeclared flags, so
    // a typo would otherwise run the command with defaults and exit 0. Checked
    // here, after --help and --version, so those keep working on any command.
    // An undeclared positional is ignored the same way.
    assertKnownFlags(main as FlagScanCommand, invocation.ownArgs, { untilTarget: true });
    assertNoStrayPositionals(main as FlagScanCommand, rawArgs);
    // Persist LLM usage for every command, not only `improve` and `proposal
    // drain`. A per-run sink installed inside a command layers over this one and
    // restores it on dispose. `hints` and `help` print text akm carries and call no model.
    if (!commandsOnPath(main, commandPath).some((command) => command.bypassConfig && command.formatExempt)) {
      const { installLlmUsagePersistenceIfAbsent } = await import("./llm/usage-persist");
      disposeLlmUsageSink = installLlmUsagePersistenceIfAbsent();
    }
    await runCommand(main, { rawArgs: [...rawArgs] });
  } catch (error) {
    if (isCittyCliError(error)) {
      // Reclassify citty's own "unknown command" / "no command
      // specified" / "missing required argument" family as USAGE (2) and
      // route it through the SAME JSON envelope every other command's
      // failure uses (`emitJsonError`), rather than citty's own usage-banner
      // + raw `console.error(message)` — a one-line diagnosis plus a short
      // hint (with a did-you-mean suggestion when applicable), not a ~46KB
      // usage dump.
      emitJsonError(normalizeCittyCliError(error, rawArgs));
      return;
    }
    // Anything else escaping here is a genuinely unexpected failure outside
    // any command's own error handling — every command wraps its body in
    // `runWithJsonErrors`, `defineJsonCommand`, or `defineGroupCommand`, all
    // three of which route thrown errors through `emitJsonError` before they
    // could ever reach this boundary. Route it the same way rather than
    // hard-coding GENERAL(1): the CLI contract reserves 1 for general/not-found
    // and requires a non-`AkmError` throw to render the JSON failure envelope
    // with INTERNAL(70), which is what lets
    // automation tell an internal defect apart from an ordinary failure.
    // `emitJsonError` classifies and sets `process.exitCode` itself.
    emitJsonError(error);
  } finally {
    disposeLlmUsageSink();
    // The vectors of the rows this command's writes recorded (fail-open); a write that awaits its own has none left.
    if (hasPendingEmbeddings()) {
      const { embedPendingWrites } = await import("./core/assets/type");
      await embedPendingWrites();
    }
  }
}

// Only run the CLI when this module is the direct entry point. When it is
// imported (e.g. by the in-process test harness in tests/_helpers/cli.ts),
// `import.meta.main` is false and we skip all startup side effects (argv
// mutation, output-mode init, index cleanup, banner, command dispatch) so
// importers can drive the `main` command themselves without the process
// exiting.
//
// Node path: this module carries a `#!/usr/bin/env bun` shebang and is launched
// under Node via the `dist/cli-node.mjs` wrapper, which `import()`s this file
// (so `import.meta.main` is false here even though the CLI is the real entry).
// The wrapper sets `AKM_NODE_ENTRY=1` to opt into the startup block. Compiled
// standalone binaries are the same shape: their entry is
// `scripts/akm-standalone.ts` (which also embeds the akm-migrate tool), and it
// sets `AKM_STANDALONE_ENTRY=1` before importing this file. The test harness
// sets neither, so importing cli.ts under Bun stays inert as before.
if (import.meta.main || process.env.AKM_NODE_ENTRY === "1" || process.env.AKM_STANDALONE_ENTRY === "1") {
  await runCli();
}
