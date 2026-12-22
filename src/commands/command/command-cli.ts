// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { COMMAND_RUN_ARGS, executeCommand } from "../../cli/run/command";
import { defineGroupCommand, defineJsonCommand } from "../../cli/shared";

export const commandRunCommand = defineJsonCommand({
  meta: {
    name: "run",
    description:
      "Resolve a stored command through its bundle adapter, apply portable arguments, and execute one fresh session",
  },
  args: COMMAND_RUN_ARGS,
  run: ({ args }) => executeCommand(args),
});

export const commandCommand = defineGroupCommand({
  help: { section: "AUTOMATION", order: 60 },
  meta: {
    name: "command",
    description:
      "Deprecated, removed in 0.11: use `akm run <ref>`. Run reusable agent prompt templates through AKM's common execution resolver",
  },
  subCommands: { run: commandRunCommand },
});
