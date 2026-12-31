// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { deprecatedMount } from "../cli/command";
import { withTraits } from "../cli/command-traits";

/**
 * The Deprecated top-level forms of `akm doctor`'s subcommands, each imported when it is typed. `info`, `judge` and
 * `backups` mount the very definitions `akm doctor` mounts, so only these mounts are marked Deprecated. Each mount
 * names the `akm doctor` path usage records it under; `backups` is listed in no help section.
 */
export const DOCTOR_ALIASES = {
  health: async () =>
    withTraits((await import("./health-cli")).healthCommand, {
      help: { section: "SYSTEM", order: 50 },
      doctorPath: ["doctor"],
    }),
  metrics: async () =>
    withTraits((await import("./metrics/metrics-cli")).metricsCommand, {
      help: { section: "SYSTEM", order: 60 },
      doctorPath: ["doctor", "metrics"],
    }),
  info: async () =>
    withTraits(deprecatedMount((await import("./sources/stash-cli")).infoCommand, "`akm doctor info`"), {
      help: { section: "SYSTEM", order: 100 },
      doctorPath: ["doctor", "info"],
    }),
  log: async () =>
    withTraits((await import("./observability-cli")).logCommand, {
      help: { section: "SYSTEM", order: 110 },
      doctorPath: ["doctor", "log"],
    }),
  judge: async () =>
    withTraits(deprecatedMount((await import("./judge-cli")).judgeCommand, "`akm doctor judge`"), {
      help: { section: "AUTOMATION", order: 40 },
      doctorPath: ["doctor", "judge"],
    }),
  backups: async () =>
    withTraits(deprecatedMount((await import("./backups-cli")).backupsCommand, "`akm doctor backups prune`"), {
      doctorPath: ["doctor", "backups"],
    }),
};
