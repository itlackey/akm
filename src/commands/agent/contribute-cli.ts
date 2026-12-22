// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Contribution command cluster (`akm agent`, `akm lint`) — the asset
 * authoring / validation verbs.
 *
 * These handlers branch on the result and set a non-zero `process.exitCode`
 * conditionally (exit 1 on a failed dispatch, or on `--fail-on-flagged` lint
 * findings) rather than emitting through the thrown-error path, so they keep
 * the inline `runWithJsonErrors` form rather than migrating to
 * `defineJsonCommand` (which is reserved for plain runWithJsonErrors+output
 * handlers). `process.exitCode` (not `process.exit()`) so the process still
 * exits via natural event-loop drain rather than skipping pending cleanup.
 *
 * Asset authoring is `akm proposal new` (src/commands/proposal/propose-cli.ts).
 */

import { defineCommand } from "citty";
import { withTraits } from "../../cli/command-traits";
import { getStringArg } from "../../cli/parse-args";
import { AGENT_RUN_ARGS, executeAgent } from "../../cli/run/agent";
import { failResult, GLOBAL_OUTPUT_ARGS, output, runWithJsonErrors } from "../../cli/shared";
import { getHyphenatedBoolean } from "../../output/context";
import { akmLint } from "../lint/index";

export const agentCommand = withTraits(
  defineCommand({
    meta: {
      name: "agent",
      description:
        "Deprecated, removed in 0.11: use `akm run <ref>` for agent assets, or the agent's own CLI. Dispatch an agent CLI (opencode, claude, …) with an optional agent persona and model defaults. Use --prompt for work; without one the harness starts interactively. Stored commands run through akm command run.",
    },
    args: AGENT_RUN_ARGS,
    run: ({ args }) => runWithJsonErrors(() => executeAgent(args)),
  }),
  { help: { section: "AUTOMATION", order: 50 } },
);

export const lintCommand = withTraits(
  defineCommand({
    meta: {
      name: "lint",
      description:
        "Scan bundle .md files for structural issues (unquoted colons, missing updated field, orphaned stubs, placeholder stubs, missing name/type, stale paths (paths the agent can find and correct; `--rule stale-path` lists them), tracked secrets, broken refs in body text and in refs/xrefs/supersededBy/contradictedBy frontmatter). Takes one file (`akm lint <file>`) or the whole bundle. Use --fix to auto-fix Tier 1 issues. Exits 0 on success regardless of findings; use --fail-on-flagged for CI fail-on-finding behavior.",
    },
    args: {
      // `lint` is a raw `defineCommand` (not `defineJsonCommand`), so it
      // does not get `GLOBAL_OUTPUT_ARGS` for free. `--format`/`--detail`/
      // `--output` already parsed correctly here (this command has no
      // positional for a stray value to fall into), so this is purely a
      // `--help` visibility / consistency fix, not a behavior change.
      ...GLOBAL_OUTPUT_ARGS,
      fix: {
        type: "boolean",
        description: "Apply auto-fixes in place",
        default: false,
      },
      // Declared as its own arg rather than `alias: "auto-fix"`: citty's alias
      // handling (node:util parseArgs `short` options) only supports
      // SINGLE-character aliases. A
      // multi-char alias rendered in help as `-auto-fix` (one dash) and parsed
      // as a pile of junk single-char flags, so BOTH advertised spellings —
      // `-auto-fix` and `--auto-fix` — silently ran a plain lint while claiming
      // to fix. Two real boolean args, OR'd at the call site, work and render.
      "auto-fix": {
        type: "boolean",
        description: "Deprecated: use `--fix`. Apply auto-fixes in place",
        default: false,
      },
      file: {
        type: "positional",
        description:
          "Lint just this file (e.g. `akm lint ./nightly.yml --type tasks`); needs --type when it is outside every bundle",
        required: false,
      },
      dir: { type: "string", description: "Override bundle root directory (default: from config)" },
      "fail-on-flagged": {
        type: "boolean",
        description: "Exit non-zero when summary.flagged > 0 (CI)",
        default: false,
      },
      // #884: NOT folded into `--fix`. Every other auto-fix repairs a structural
      // defect in the file it edits; this one DELETES an assertion the user (or
      // the improve pipeline) made about the belief graph, and it does so in
      // files that are themselves perfectly well-formed. That is a data decision,
      // so it stays opt-in behind its own flag even when `--fix` is present.
      "prune-dangling-edges": {
        type: "boolean",
        description: "Drop supersededBy/contradictedBy entries whose target is gone (modifies memories)",
        default: false,
      },
      type: {
        type: "string",
        description: "Only lint assets of this type (akm bundles only; e.g. skills, tasks); with a file, its type",
        default: undefined,
      },
      rule: {
        type: "string",
        description: "List the findings of this rule grouped by asset (e.g. stale-path); cannot combine with --fix",
        default: undefined,
      },
    },
    async run({ args }) {
      await runWithJsonErrors(async () => {
        const result = await akmLint({
          fix: args.fix === true || getHyphenatedBoolean(args, "auto-fix"),
          dir: getStringArg(args, "dir"),
          file: getStringArg(args, "file"),
          typeFilter: getStringArg(args, "type"),
          rule: getStringArg(args, "rule"),
          pruneDanglingEdges: getHyphenatedBoolean(args, "prune-dangling-edges"),
          stores: getStringArg(args, "dir") === undefined && getStringArg(args, "file") === undefined,
        });
        output("lint", result);
        if (args["fail-on-flagged"] && result.summary.flagged > 0) {
          failResult("LINT_FLAGGED");
          return;
        }
      });
    },
  }),
  { help: { section: "SYSTEM", order: 30 } },
);
