#!/usr/bin/env bun

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// FLOOR(0.11.0): the entry the `akm upgrade` of 0.9.15 to 0.10.x spawns as dist/scripts/akm-migrate.js after it
// installs. Delete this file and scripts/akm-migrate/ when the floor reaches 0.11.0.

import { fileURLToPath, pathToFileURL } from "node:url";
import { adoptPackageLauncher, main, runMain } from "./akm-migrate/main";

export { main };

const isMain =
  (import.meta as ImportMeta & { main?: boolean }).main === true ||
  (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url);
if (isMain) {
  adoptPackageLauncher(fileURLToPath(import.meta.url));
  await runMain();
}
