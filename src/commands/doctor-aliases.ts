// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { withTraits } from "../cli/command-traits";
import { deprecatedMount } from "../cli/shared";
import { backupsCommand } from "./backups-cli";
import { judgeCommand } from "./judge-cli";
import { metricsCommand } from "./metrics/metrics-cli";
import { logCommand } from "./observability-cli";
import { infoCommand } from "./sources/stash-cli";

/**
 * The Deprecated top-level forms of `akm doctor`'s subcommands (`akm health` is defined with `akm doctor`). `info`,
 * `judge` and `backups` mount the very definitions `akm doctor` mounts, so only these mounts are marked Deprecated.
 * Each mount names the `akm doctor` path usage records it under; `backups` is listed in no help section.
 */
export const DOCTOR_ALIASES = {
  metrics: withTraits(metricsCommand, {
    help: { section: "SYSTEM", order: 60 },
    doctorPath: ["doctor", "metrics"],
  }),
  info: withTraits(deprecatedMount(infoCommand, "`akm doctor info`"), {
    help: { section: "SYSTEM", order: 100 },
    doctorPath: ["doctor", "info"],
  }),
  log: withTraits(logCommand, { help: { section: "SYSTEM", order: 110 }, doctorPath: ["doctor", "log"] }),
  judge: withTraits(deprecatedMount(judgeCommand, "`akm doctor judge`"), {
    help: { section: "AUTOMATION", order: 40 },
    doctorPath: ["doctor", "judge"],
  }),
  backups: withTraits(deprecatedMount(backupsCommand, "`akm doctor backups prune`"), {
    doctorPath: ["doctor", "backups"],
  }),
};
