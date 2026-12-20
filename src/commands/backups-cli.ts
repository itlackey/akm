// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { confirmDestructive } from "../cli/confirm";
import { defineGroupCommand, defineJsonCommand, output } from "../cli/shared";
import { getDataDir } from "../core/paths";
import { stderr } from "../core/stdio";
import { DEFAULT_BACKUP_AGE, pruneBackups } from "./backups";

const backupsPruneCommand = defineJsonCommand({
  meta: {
    name: "prune",
    description:
      "Remove old backups under the data directory's backups/ folder, the copies `akm migrate apply` makes before it " +
      "rewrites files. Removes entries older than --older-than (default 30d) and always keeps the newest entry of " +
      "each folder, so the latest rollback point survives. --dry-run reports what would be removed. Reports the " +
      "count and bytes per folder.",
  },
  args: {
    "older-than": {
      type: "string",
      description: `Remove backups older than this duration, such as 30d, 12h or 3M (default ${DEFAULT_BACKUP_AGE})`,
    },
    "dry-run": { type: "boolean", description: "Report what would be removed without removing it", default: false },
    yes: {
      type: "boolean",
      alias: "y",
      description: "Skip the confirmation prompt (required in non-interactive mode)",
      default: false,
    },
  },
  async run({ args }) {
    const options = {
      dataDir: getDataDir(),
      ...(typeof args["older-than"] === "string" ? { olderThan: args["older-than"] } : {}),
    };
    // The preview also validates --older-than before anything is asked or removed.
    const preview = pruneBackups({ ...options, dryRun: true });
    if (args["dry-run"] === true || preview.count === 0) {
      output("backups-prune", { ...preview, dryRun: args["dry-run"] === true });
      return;
    }
    const confirmed = await confirmDestructive(
      `Remove ${preview.count} backups older than ${preview.olderThan} from ${path.join(options.dataDir, "backups")}? This cannot be undone.`,
      { yes: args.yes === true },
    );
    if (!confirmed) {
      stderr().write("Aborted.\n");
      return;
    }
    output("backups-prune", pruneBackups(options));
  },
});

export const backupsCommand = defineGroupCommand({
  meta: { name: "backups", description: "Manage the backups akm keeps in its data directory" },
  subCommands: { prune: backupsPruneCommand },
});
