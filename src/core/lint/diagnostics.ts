// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Diagnostic } from "./diagnostic";
import { LINT_RULES, type LintIssue, type LintIssueType } from "./types";

/**
 * Map one adapter {@link Diagnostic} onto a {@link LintIssue}: a code that is a lint rule stays that rule, and any
 * other folds onto `"adapter-diagnostic"` (see `types.ts`'s doc comment on that member) rather than being dropped.
 */
export function diagnosticToLintIssue({ ref, ...diag }: Diagnostic): LintIssue {
  const issue = { ...diag, file: diag.file ?? ref };
  const rule = issue.issue as LintIssueType;
  if (LINT_RULES.includes(rule)) return { ...issue, issue: rule };
  return { ...issue, issue: "adapter-diagnostic", detail: `[${issue.issue}] ${issue.detail}` };
}

/** The key two findings share when they are the same finding reported twice. */
export function lintIssueDedupeKey(issue: LintIssue): string {
  return `${issue.file} ${issue.issue} ${issue.detail}`;
}
