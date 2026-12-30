// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import { main } from "../../src/cli";
import { type CommandTraits, commandsOnPath, HELP_SECTIONS, loadSubCommands } from "../../src/cli/command-traits";

// These tests read the whole command tree, whose commands are imported on demand.
await loadSubCommands(main);

type Command = CommandTraits & { meta?: { description?: string } };
const topLevel = Object.entries(main.subCommands as Record<string, Command>);

describe("the help sections of `akm --help`", () => {
  test("every top-level command is in a section, or is Deprecated", () => {
    const unlisted = topLevel
      .filter(([, command]) => !command.help && !command.meta?.description?.startsWith("Deprecated"))
      .map(([name]) => name);
    expect(unlisted).toEqual([]);
  });

  test("no two commands share a place in a section", () => {
    const places = topLevel.flatMap(([, { help }]) => (help ? [`${help.section}:${help.order}`] : []));
    expect(new Set(places).size).toBe(places.length);
  });

  test("a command names a section akm prints", () => {
    for (const [name, { help }] of topLevel) if (help) expect(HELP_SECTIONS, name).toContain(help.section);
  });
});

describe("commandsOnPath", () => {
  test("returns the commands from the first token to the last", () => {
    const path = commandsOnPath(main, ["config", "path"]);
    expect(path).toHaveLength(2);
    expect(path.map((command) => command.bypassConfig)).toEqual([undefined, true]);
  });

  test("a trait declared by a parent holds for its subcommands", () => {
    expect(commandsOnPath(main, ["migrate", "apply"]).some((command) => command.bypassConfig)).toBe(true);
    expect(commandsOnPath(main, ["help", "env"]).some((command) => command.formatExempt)).toBe(true);
  });

  test("stops at the first token that is not a subcommand", () => {
    expect(commandsOnPath(main, ["config", "nope", "path"])).toHaveLength(1);
    expect(commandsOnPath(main, [])).toEqual([]);
  });
});
