// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Facts about a command that other parts of the CLI act on, declared on the command's own definition and read by
 * walking the command tree, so removing a command removes its facts with it. Usage capture and completions read the
 * tree the same way.
 */

import { type ArgsDef, type CommandDef, defineCommand as cittyDefineCommand } from "citty";

/** The sections of `akm --help`, in the order it prints them. */
export const HELP_SECTIONS = ["AGENT LOOP", "ASSETS", "AUTOMATION", "SYSTEM"] as const;
export type HelpSection = (typeof HELP_SECTIONS)[number];

export interface CommandTraits {
  /**
   * Where a top-level command is listed in `akm --help`: its section and its place in it (spaced by 10). Only a
   * Deprecated command may leave it out.
   */
  readonly help?: { readonly section: HelpSection; readonly order: number };
  /** The command and its subcommands run when `config.json` cannot be read: the recovery and pure-text surfaces. */
  readonly bypassConfig?: true;
  /** The command and its subcommands print no result envelope, so `--format` has no effect on them. */
  readonly formatExempt?: true;
  /** A Deprecated top-level form of an `akm doctor` command: the `akm doctor` path usage records it under. */
  readonly doctorPath?: readonly string[];
  /**
   * `false` when the command owns a dynamic namespace of named inputs (a workflow's parameters, a task's inputs),
   * which may include `config`: `--config` after the command is then an input, not the file selector, and its long
   * options are not rejected by the generic flag scan. The command checks them against the frozen plan or task
   * source's own contract from inside its body, where `runWithJsonErrors` renders the JSON envelope.
   */
  readonly configFile?: false;
  /** An unknown flag or stray positional is warned about, never refused. */
  readonly tolerantFlags?: true;
  /** The handler reads its positionals itself, so the generic positional check stands down. */
  readonly ownPositionals?: true;
  /** The tokens after `--` are the child command to run, not positionals of the command. */
  readonly childCommandTail?: true;
  /** The command checks the flags after its target (a ref or a task id) itself, which knows what that target declares. */
  readonly checksOwnFlags?: true;
  /** The flag that takes the value when a stray positional is an easy mistake for it. */
  readonly positionalFlag?: string;
}

/**
 * citty's `defineCommand`, accepting the traits of a command declared inline. citty takes any name `in` the
 * subcommands for one of them, so they get no prototype: `toString` and `constructor` are not commands.
 */
export function defineCommand<const T extends ArgsDef = ArgsDef>(
  definition: CommandDef<T> & CommandTraits,
): CommandDef<T> {
  if (definition.subCommands === undefined) return cittyDefineCommand(definition);
  return cittyDefineCommand({
    ...definition,
    subCommands: Object.assign(Object.create(null), definition.subCommands),
  });
}

/** A command with its traits added: for a mount of a definition that is shared. */
export function withTraits<T extends object>(command: T, traits: CommandTraits): T {
  return { ...command, ...traits };
}

/** The structural part of a citty command the tree walk reads. */
interface CommandNode {
  readonly subCommands?: unknown;
}

/** A group's subcommands as they stand in the tree: each its definition, or the function that imports it (citty calls it on dispatch). */
type Mounted<T> = Record<string, T | (() => Promise<T>)>;

function mounted<T extends CommandNode>(group: T): Mounted<T> {
  return (group.subCommands ?? {}) as Mounted<T>;
}

/** The subcommand `name` of `group`, imported if it was not yet and put in the tree; `undefined` when there is none. */
export async function loadSubCommand<T extends CommandNode>(
  group: T,
  name: string,
): Promise<(T & CommandTraits) | undefined> {
  const commands = mounted(group);
  if (!Object.hasOwn(commands, name)) return undefined;
  const command = commands[name] as T | (() => Promise<T>);
  const loaded = typeof command === "function" ? await command() : command;
  commands[name] = loaded;
  return loaded;
}

/** Import every subcommand of `group`: for what reads them all, such as the command overview and completions. */
export async function loadSubCommands(group: CommandNode): Promise<void> {
  for (const name of Object.keys(mounted(group))) await loadSubCommand(group, name);
}

/**
 * The subcommand `name` of `group`; `undefined` when there is none. It must have been imported: a reader that took a
 * command still to import for one without args or traits would be wrong in silence.
 */
export function subCommandOf<T extends CommandNode>(group: T, name: string): (T & CommandTraits) | undefined {
  const commands = mounted(group);
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (typeof command === "function") throw new Error(`The command "${name}" was read before it was imported.`);
  return command;
}

/** Every subcommand of `group` by name; each must have been imported ({@link loadSubCommands}). */
export function subCommandsOf<T extends CommandNode>(group: T): [string, T & CommandTraits][] {
  return Object.keys(mounted(group)).map((name) => [name, subCommandOf(group, name) as T & CommandTraits]);
}

/**
 * The commands `path` names, from its first token to its last. A fact that holds for a whole subtree is read from any
 * of them; one about the command itself, from the last.
 */
export function commandsOnPath<T extends CommandNode>(root: T, path: readonly string[]): (T & CommandTraits)[] {
  const found: (T & CommandTraits)[] = [];
  let node = root;
  for (const token of path) {
    const next = subCommandOf(node, token);
    if (!next) break;
    found.push(next);
    node = next;
  }
  return found;
}
