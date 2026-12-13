// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Diagnostic } from "../adapter/types";
import { LINT_RULE_FACTS, type LintIssue, type LintIssueType, type LintRuleFacts } from "./types";

/**
 * Every closed {@link LintIssueType} member a current adapter `validate()` can
 * legitimately emit: the entries of `LINT_RULE_FACTS` marked `adapter: true`.
 * Anything outside this set folds onto `"adapter-diagnostic"` (see `types.ts`'s
 * doc comment on that member) rather than being dropped.
 */
const KNOWN_ADAPTER_ISSUE_TYPES: ReadonlySet<string> = new Set(
  Object.entries<LintRuleFacts>(LINT_RULE_FACTS)
    .filter(([, facts]) => facts.adapter)
    .map(([rule]) => rule),
);

/** Map one adapter {@link Diagnostic} onto a {@link LintIssue} — see `types.ts`'s `"adapter-diagnostic"` doc comment for the open→closed reconciliation. */
export function diagnosticToLintIssue({ ref, ...diag }: Diagnostic): LintIssue {
  const issue = { ...diag, file: diag.file ?? ref };
  if (KNOWN_ADAPTER_ISSUE_TYPES.has(issue.issue)) return { ...issue, issue: issue.issue as LintIssueType };
  return { ...issue, issue: "adapter-diagnostic", detail: `[${issue.issue}] ${issue.detail}` };
}

/** The key two findings share when they are the same finding reported twice. */
export function lintIssueDedupeKey(issue: LintIssue): string {
  return `${issue.file} ${issue.issue} ${issue.detail}`;
}
