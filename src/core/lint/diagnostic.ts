// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { StalePathFields } from "../asset/stale-path";

/**
 * What `validate` reports. Modeled on `LintIssue` (`src/core/lint/types.ts`) with `issue` generalized to an open
 * string so arbitrary adapters can report their own issue codes. `ref` names the asset; `file` is the display file, absent for an
 * asset that has none.
 */
export interface Diagnostic extends Partial<StalePathFields> {
  /** The asset the finding is about, `<bundle>//<conceptId>`. */
  ref: string;
  /** The file to show for it, when it has one. */
  file?: string;
  issue: string;
  detail: string;
  /** `true` = fix applied; `false` = not fixable or no fix requested; `"failed"` = fix attempted but threw. */
  fixed: boolean | "failed";
  /**
   * 1-indexed line in `file` the finding refers to, when the producing check
   * knows one. OPTIONAL by design: most adapter checks are whole-file
   * (`missing-skill-md`, `orphaned-stub`) and have no line to report. The
   * workflow frontend anchors every parse/compile error to a line
   * (`WorkflowError.line`), and that anchor now travels all the way to
   * `akm lint`'s human and JSON output instead of being dropped at this
   * boundary.
   */
  line?: number;
}
