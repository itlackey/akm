// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { defineCommand } from "../cli/command-traits";
import { GLOBAL_OUTPUT_ARGS, output, runWithJsonErrors } from "../cli/shared";
import { UsageError } from "../core/errors";
import { isTerminal } from "../core/stdio";
import { plainize } from "../core/tty";
import { isQuiet, warnOnce } from "../core/warn";
import { getOutputMode } from "../output/context";

/**
 * Stderr-only human-friendly hint after a non-interactive `setup` invocation.
 * Default --format is `json`, so a CI or piped consumer sees only the JSON on
 * stdout. But an interactive user running `akm setup --yes` would otherwise
 * see only the JSON blob with no obvious next step. When stderr is a TTY and
 * the JSON went to stdout, print a short summary to stderr telling the user
 * (a) where the stash landed, (b) what runs where, and (c) what to run next.
 *
 * Silent when: stderr is not a TTY (CI, pipes), --format=text/yaml (the user
 * already gets readable output), --quiet, or the result is missing fields.
 */
function printSetupTtyHint(result: {
  bundleDir?: string;
  configPath?: string;
  runs?: { modelCalls: string; agentWork: string; embeddings: string };
}): void {
  if (!isTerminal(2)) return;
  const mode = getOutputMode();
  if (mode.format !== "json" && mode.format !== "jsonl") return;
  if (isQuiet()) return;
  if (!result?.bundleDir) return;
  const runs = result.runs
    ? `  Model calls:  ${result.runs.modelCalls}\n  Agent work:   ${result.runs.agentWork}\n  Embeddings:   ${result.runs.embeddings}\n`
    : "";
  console.error(
    plainize(
      `\n✓ Bundle created at ${result.bundleDir}\n${runs}` +
        '  Next: `akm bundle add <source>`, `akm index`, `akm search "<query>"`, `akm hints`',
    ),
  );
}

export const setupCommand = defineCommand({
  help: { section: "SYSTEM", order: 10 },
  bypassConfig: true,
  positionalFlag: "--dir",
  meta: {
    name: "setup",
    description:
      "Interactive configuration wizard. Enables agent programs (Claude Code, Codex, OpenCode, ...), sets up a model connection and embeddings, and picks bundle sources and registries. Flags answer individual questions; --yes takes the detected default for the rest, for scripting.",
  },
  args: {
    // `setup` is a raw `defineCommand` (not `defineJsonCommand`), so it does
    // not get `GLOBAL_OUTPUT_ARGS` for free. Three of its four run branches
    // call `output()`; spreading this in is a `--help` visibility fix.
    ...GLOBAL_OUTPUT_ARGS,
    endpoint: {
      type: "string",
      description: "OpenAI-compatible endpoint to add or update as a connection, e.g. http://localhost:11434/v1",
    },
    "api-key-env": {
      type: "string",
      description: "Environment variable holding the connection's API key (never passed on the command line)",
    },
    name: {
      type: "string",
      description: "Name for a further connection (with --endpoint); the first connection is named default",
    },
    harness: {
      type: "string",
      description: "Agent programs to enable, comma-separated (claude,codex,opencode,...); the first is the default",
    },
    embedding: {
      type: "string",
      description: "Embeddings: a model the connection serves, `local`, or `off`",
    },
    "embedding-endpoint": {
      type: "string",
      description: "Another endpoint that serves the --embedding model",
    },
    "embedding-api-key-env": {
      type: "string",
      description: "Name of the environment variable holding the embedding endpoint's API key",
    },
    from: {
      type: "string",
      description: "Config file (JSON or YAML) to bootstrap from",
    },
    yes: {
      type: "boolean",
      default: false,
      description: "Take the detected default for every unanswered question; no prompts",
    },
    dir: {
      type: "string",
      description: "Bundle directory path (overrides defaultBundle in config)",
    },
    learning: {
      type: "string",
      description:
        "on|off: turn background learning on or off on this host, for all bundles. Writes improve.enabled and nothing else; alone it needs no --yes",
    },
    // Declared as the POSITIVE name with `default: true` so citty's native
    // `--no-<name>` negation (it strips a leading `--no-` from ANY token and
    // negates the remainder BEFORE consulting the declared-args table) does
    // the work, matching the `sync --push/--no-push` pattern. A flag
    // DECLARED as `no-init` can never be negated: `--no-init` parses as
    // "negate `init`", a name nothing declared, leaving the real key at its
    // default forever.
    init: {
      type: "boolean",
      default: true,
      description: "Scaffold the bundle directory (--no-init skips it)",
    },
    // There is no `--probe`: probing is the default, so only the opt-out is declared. citty parses `--no-probe`
    // as the negation of `probe` whether or not `probe` is declared, so the value is `args.probe === false`;
    // declaring `no-probe` is what puts the flag in `--help` and keeps the unknown-flag check from refusing it.
    "no-probe": {
      type: "boolean",
      description: "Offline run: contact and download nothing",
    },
  },
  async run({ args }) {
    await runWithJsonErrors(async () => {
      const noInit = !args.init;
      const noProbe = (args as { probe?: boolean }).probe === false;
      const { hasSetupFlags, parseSetupFlags } = await import("../setup/setup-flags");
      const flags = parseSetupFlags({
        endpoint: args.endpoint,
        apiKeyEnv: args["api-key-env"],
        name: args.name,
        harness: args.harness,
        embedding: args.embedding,
        embeddingEndpoint: args["embedding-endpoint"],
        embeddingApiKeyEnv: args["embedding-api-key-env"],
      });
      if (args.learning !== undefined) {
        // Alone it is one step: it writes the one switch and nothing else.
        if (args.learning !== "on" && args.learning !== "off")
          throw new UsageError("--learning takes `on` or `off`.", "INVALID_FLAG_VALUE");
        if (hasSetupFlags(flags) || args.from || args.dir)
          throw new UsageError(
            "--learning runs on its own; do not combine it with --endpoint, --harness, --dir or the other answer flags.",
            "INVALID_FLAG_VALUE",
          );
        for (const [given, flag] of [
          [args.yes, "--yes"],
          [noProbe, "--no-probe"],
          [noInit, "--no-init"],
        ] as const)
          if (given) warnOnce(`setup-learning:${flag}`, `[setup] ${flag} is ignored with --learning.`);
        const { setLearning } = await import("../setup/learning");
        output("setup", { learning: setLearning(args.learning === "on") });
        return;
      }
      if (args.from) {
        if (hasSetupFlags(flags) && !args.yes) {
          throw new UsageError(
            "--from takes --endpoint, --harness and the other answer flags only with --yes.",
            "INVALID_FLAG_VALUE",
          );
        }
        // File-based bootstrap. `loadSetupConfigFromFile` expands a leading
        // `~`, resolves relative paths against cwd, picks the YAML or JSON
        // parser based on the file extension, and surfaces any
        // read/parse/shape errors as ConfigError("INVALID_CONFIG_FILE").
        // `runSetupFromConfig` is fully non-interactive; with `--yes` it also
        // fills defaults for keys the file leaves missing.
        const { loadSetupConfigFromFile, runSetupFromConfig } = await import("../setup/setup");
        const loaded = await loadSetupConfigFromFile(args.from);
        const result = await runSetupFromConfig({
          configJson: loaded.configJson,
          dir: args.dir,
          noInit,
          noProbe,
          flags,
          applyDefaults: args.yes,
        });
        output("setup", result);
        printSetupTtyHint(result);
      } else if (args.yes) {
        // Defaults mode — no prompts
        const { runSetupWithDefaults } = await import("../setup/setup");
        const result = await runSetupWithDefaults({ dir: args.dir, noInit, noProbe, flags });
        output("setup", result);
        printSetupTtyHint(result);
      } else {
        // Interactive wizard. Guard the TTY first: the wizard's prompts read
        // from stdin, so a piped/redirected/CI invocation would render the
        // first prompt and then block forever instead of failing — and `akm
        // setup` is the first command users automate.
        if (!isTerminal(0)) {
          throw new UsageError(
            "Interactive setup requires a TTY. Pass --yes to take the detected defaults (flags such as --endpoint answer questions), or --from <file> to configure from a file.",
            "NON_INTERACTIVE_REQUIRES_YES",
          );
        }
        const { runSetupWizard } = await import("../setup/setup");
        await runSetupWizard({ dir: args.dir, noInit, noProbe, flags });
      }
    });
  },
});
