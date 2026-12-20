#!/usr/bin/env bun
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, you can obtain one at https://mozilla.org/MPL/2.0/.

import { exportWorkflowHistory } from "../src/migrate/steps/workflow-history/export";

const [stateDb, output, ...extra] = process.argv.slice(2);

if (!stateDb || !output || extra.length > 0) {
  console.error("Usage: bun scripts/export-workflow-history.ts <state.db> <archive.sqlite>");
  process.exitCode = 1;
} else {
  try {
    console.log(JSON.stringify(await exportWorkflowHistory(stateDb, output)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
