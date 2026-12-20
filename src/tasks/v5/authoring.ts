// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { stringify as yamlStringify } from "yaml";
import { TASK_SOURCE_V5_VERSION } from "./source";

/** Start a manual task with one shell command in the current task source grammar. */
export function renderTaskYaml(command: string): string {
  return yamlStringify({ version: TASK_SOURCE_V5_VERSION, exec: command });
}
