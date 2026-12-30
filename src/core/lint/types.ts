// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SearchSource } from "../../indexer/search/search-source";
import type { StalePathFields } from "../asset/stale-path";
import type { Asset } from "../assets/read";
import type { AkmConfig } from "../config/config";
import type { MovedRefs, ReadMoves } from "./moved-refs";

/** What is known about one lint rule; every field is optional and absent means "no". */
export interface LintRuleFacts {
  /** A non-akm adapter `validate()` may emit this rule; any other adapter code folds onto `adapter-diagnostic`. */
  readonly adapter?: true;
  /** Findings of this rule are ADVISORY: see {@link ADVISORY_LINT_ISSUES}. */
  readonly advisory?: true;
  /** Whether `--fix` repairs this rule's findings, and the one-line way to fix them otherwise. */
  readonly help?: { readonly fix: boolean; readonly how: string };
}

/** Every rule `akm lint` reports, with what is known about it; a rule name in `lint.skip` or `--rule` is one of these keys. */
export const LINT_RULE_FACTS = {
  "unquoted-colon": { adapter: true, help: { fix: true, how: "quote the description value" } },
  "missing-updated": { adapter: true, help: { fix: true, how: "add `updated: YYYY-MM-DD` to the frontmatter" } },
  "orphaned-stub": { help: { fix: true, how: "write the stub's derived file or delete the stub" } },
  "placeholder-stub": { help: { fix: true, how: "replace the placeholder text or delete the file" } },
  "missing-name-or-type": {
    adapter: true,
    help: { fix: false, how: "add the missing `name` or `type` to the frontmatter" },
  },
  "missing-type": { adapter: true, help: { fix: false, how: "add `type` to the frontmatter" } },
  "stale-path": {
    adapter: true,
    help: {
      fix: false,
      how: 'correct the path; if the line records the past or an example, say so on the line ("formerly", "for example") or put it under a History/Examples heading',
    },
  },
  "missing-skill-md": { adapter: true, help: { fix: false, how: "add a SKILL.md to the skill directory" } },
  // The `akm-task` adapter's own code, reported by `akm lint` for a
  // malformed or misnamed task file; without `adapter` here, a genuine
  // task finding would arrive folded onto `adapter-diagnostic`.
  "invalid-task-yaml": { adapter: true, help: { fix: false, how: "use the .yml extension and valid task YAML" } },
  "missing-ref": { adapter: true, help: { fix: false, how: "correct the ref or create the asset it names" } },
  "redacted-content": { help: { fix: false, how: "restore the original text from version history" } },
  "dangerous-env-key": { adapter: true, help: { fix: false, how: "remove the key from the env file" } },
  "tracked-secrets": {
    help: { fix: false, how: "`git rm --cached` the file, or list its path under `lint.skip.tracked-secrets`" },
  },
  "invalid-workflow-structure": { adapter: true, help: { fix: false, how: "correct the workflow as the detail says" } },
  "missing-category": { help: { fix: false, how: "add the fact's `category`" } },
  /**
   * A file the sweep reached but could not finish checking — the per-file
   * dispatch threw (unreadable mid-run, a `--fix` write that failed in a way
   * the fixer could not absorb). Reported in-band so a partial sweep is
   * VISIBLE: before this code existed the throw escaped `akmLint()` entirely
   * and the caller learned neither which file failed nor which fixes had
   * already landed on disk (issue #761).
   */
  "lint-failed": {},
  // ── non-akm adapter `validate()` codes (akm) ──
  //
  // These four are `llm-wiki`'s native structural checks
  // (`core/adapter/adapters/llm-wiki-adapter.ts`), reachable now that `akm lint`
  // dispatches every non-akm bundle through its OWN adapter's `validate()`
  // instead of the akm-shaped per-file sweep. `missing-type` / `missing-ref`
  // above are shared with `okf` (already closed members of this union).
  "uncited-raw": { adapter: true },
  "missing-description": { adapter: true },
  "broken-xref": { adapter: true },
  "broken-source": { adapter: true },
  /** A concept stored under more than one spelling: the first is used and the others ignored (`BundleAdapter.read`). */
  "shadowed-spelling": { adapter: true },
  /** An akm asset whose content suggests another type than its path gives: akm goes by the path. */
  "type-from-content": { adapter: true },
  /**
   * Non-fatal workflow compile ADVISORY (`compileWorkflowPlan().warnings` —
   * e.g. a step with no `output:` schema, or a `params.<name>` reference to an
   * undeclared param). Routed into `AkmLintResult.warnings`, never `flagged`,
   * so `--fail-on-flagged` ignores it (see
   * `core/adapter/adapters/akm-lint.ts#workflowFrontendDiagnostics`).
   */
  "workflow-warning": { adapter: true, advisory: true },
  /**
   * Fallback for a `Diagnostic.issue` code this union does not (yet) name.
   * `Diagnostic.issue` (`core/adapter/types.ts`) is deliberately an OPEN
   * `string` — any current or future `BundleAdapter.validate()` may emit a
   * code this closed lint-command union has never heard of. Rather than
   * silently dropping that finding (or throwing at the CLI boundary), the
   * lint→adapter mapping (`core/lint/diagnostics.ts#diagnosticToLintIssue`)
   * folds an unrecognized code onto this member and preserves the ORIGINAL
   * code in `detail` (prefixed `[<issue>] `) so nothing an adapter reports is
   * ever lost, even though the closed union can't type it precisely.
   */
  "adapter-diagnostic": {},
} as const satisfies Record<string, LintRuleFacts>;

export type LintIssueType = keyof typeof LINT_RULE_FACTS;

/** Every rule `akm lint` reports, in the order of {@link LINT_RULE_FACTS}. */
export const LINT_RULES = Object.keys(LINT_RULE_FACTS) as readonly LintIssueType[];

/**
 * The issue codes that are ADVISORY: surfaced in lint output but never routed
 * into `flagged`, so `--fail-on-flagged` cannot fail a run over one.
 *
 * ONE home for that decision. EVERY routing point consults it — the adapter
 * path (`adapters/akm-lint-run.ts`), the sweep's per-file loop, and the
 * sweep's workflow-frontend pass — so a new advisory code cannot be classified
 * correctly in one place and land in `flagged` (exit 1) in another; a finding
 * is never filed by which producer emitted it. A rule is declared once, in
 * {@link LINT_RULE_FACTS}; `advisory: true` on its entry puts it in this set.
 * An unrecognized code is folded onto `adapter-diagnostic` at the adapter
 * boundary, which is deliberately NOT advisory, so a code with no entry in
 * the table cannot be routed by this set.
 *
 * Advisory-ness is deliberately NOT a field on {@link LintIssue}: issues are
 * serialized verbatim by `--format json`, and a new key on every advisory
 * would change every consumer's output to restate what `issue` already says.
 */
export const ADVISORY_LINT_ISSUES: ReadonlySet<string> = new Set(
  Object.entries<LintRuleFacts>(LINT_RULE_FACTS)
    .filter(([, facts]) => facts.advisory)
    .map(([rule]) => rule),
);

/** True when `issue` belongs to the advisory channel — see {@link ADVISORY_LINT_ISSUES}. */
export function isAdvisoryLintIssue(issue: { issue: string }): boolean {
  return ADVISORY_LINT_ISSUES.has(issue.issue);
}

export interface LintIssue extends Partial<StalePathFields> {
  /** The asset ref `akm show` takes, when the finding is about one asset of the linted bundle. */
  ref?: string;
  /** A `missing-ref` to an asset the index recorded as moved: the link as written, and the ref the asset has now. */
  movedFrom?: string;
  movedTo?: string;
  file: string;
  issue: LintIssueType;
  detail: string;
  /** `true` = fix applied; `false` = not fixable or no fix requested; `"failed"` = no safe replacement was produced or written. */
  fixed: boolean | "failed";
  /**
   * 1-indexed line in `file`, when the producing check knows one — the same
   * optional field `Diagnostic.line` carries (`core/adapter/types.ts`), kept
   * OPTIONAL because most lint checks are whole-file and have no location.
   * Workflow parse/compile findings are line-anchored
   * (`WorkflowError.line`), so `akm lint` renders them as `file:line` in text
   * output and emits `"line": <n>` in `--format json`.
   */
  line?: number;
}

export interface LintContext {
  filePath: string;
  relPath: string;
  raw: string;
  data: Record<string, unknown>;
  body: string;
  frontmatter: string | null;
  /** File line the body starts on (frontmatter findings sit on lines from 2). */
  bodyStartLine: number;
  fix: boolean;
  /** #884: opt-in dangling belief-edge repair. Independent of `fix`. */
  pruneDanglingEdges?: boolean;
  stashRoot: string;
  /** Roots that make an absolute path judgeable for `stale-path`; see `stalePathRoots`. */
  stalePathRoots: string[];
  /** Additional stash roots (secondary sources) for cross-stash ref resolution. */
  extraStashRoots?: string[];
  /** Issue types to skip for this file: the bundle's `lint.skip` rules that match its path, plus the run's own. */
  lintSkip?: readonly string[];
  /** The refs the index recorded as moved; a `missing-ref` to one carries the new ref. */
  moves?: MovedRefs;
  /** Bundle id to root, so a qualified ref is checked in the bundle it names. */
  bundleRoots?: ReadonlyMap<string, string[]>;
  /** Rewrite the links to moved refs only (`fix` rewrites them too, with every other fix). */
  fixMovedRefs?: boolean;
  /** When the asset last changed: the date a `missing-updated` fix stamps. */
  modified?: () => Date;
  /** Save the fixed text of the asset (a fix asks for it; it throws when the text cannot be saved). */
  write?: (raw: string) => void;
  /** Delete the asset (the fix of a stub; it throws when it cannot be deleted). */
  remove?: () => void;
}

/** What a lint pass found, before skips, refs and the per-rule summary are applied. */
export interface LintFindings {
  fixed: LintIssue[];
  flagged: LintIssue[];
  warnings: LintIssue[];
}

export interface AkmLintOptions {
  fix?: boolean;
  /**
   * #884 opt-in repair: drop belief-channel entries whose target resolves to
   * neither a live file nor a prune tombstone. Independent of `fix` — see the
   * flag's rationale in `commands/agent/contribute-cli.ts`.
   */
  pruneDanglingEdges?: boolean;
  /**
   * Rewrite the links to refs the index recorded as moved, and nothing else (`fix` rewrites them too). Not a command
   * flag: the workspace's "update links" is this.
   */
  fixMovedRefs?: boolean;
  dir?: string;
  config?: AkmConfig;
  typeFilter?: string;
  /** Only report this rule's findings (listing only: it cannot combine with a fix). */
  rule?: string;
  /** Lint this one file instead of a whole bundle (`akm lint <file>`). */
  file?: string;
  /**
   * How the recorded moves are read, asked only when a ref did not resolve. A caller that holds its own connection to
   * state.db (the improve dry run's snapshot) passes it; otherwise they are read through the ordinary read-only one.
   */
  readMoves?: ReadMoves;
  /** The bundle's assets, from a caller that has just listed them. A pass that fixes lists them itself afterwards. */
  assets?: Asset[];
  /**
   * Also check the keyrings and vaults among the configured bundles through their adapters (a name akm cannot list, two
   * entries of one name). `akm lint` without `--dir` or a file asks; a store that cannot be reached is skipped.
   */
  stores?: boolean;
}

/** The bundle a lint pass reads: the one the facade holds at `path`. */
export interface LintBundle {
  name: string;
  path: string;
  adapterId?: string;
}

/** What `akm lint` asks of a bundle's adapter: lint the bundle (or, with `file`, one file of it) and report what it found. */
export interface LintRun {
  bundle: LintBundle;
  /** The other configured bundles' roots, for the checks that read across bundles. */
  extraStashRoots: string[];
  sources: SearchSource[];
  cfg: AkmConfig;
  options: AkmLintOptions;
  /** `akm lint <file>`: the file as the user named it and its real path; only its findings are wanted. */
  file?: { given: string; real: string };
}
