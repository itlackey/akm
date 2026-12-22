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

/** citty's `defineCommand`, accepting the traits of a command declared inline. */
export function defineCommand<const T extends ArgsDef = ArgsDef>(
  definition: CommandDef<T> & CommandTraits,
): CommandDef<T> {
  return cittyDefineCommand(definition);
}

/** A command with its traits added: for a mount of a definition that is shared. */
export function withTraits<T extends object>(command: T, traits: CommandTraits): T {
  return { ...command, ...traits };
}

/** The structural part of a citty command the tree walk reads. */
interface CommandNode {
  readonly subCommands?: unknown;
}

/**
 * The commands `path` names, from its first token to its last. A fact that holds for a whole subtree is read from any
 * of them; one about the command itself, from the last.
 */
export function commandsOnPath<T extends CommandNode>(root: T, path: readonly string[]): (T & CommandTraits)[] {
  const found: (T & CommandTraits)[] = [];
  let node: CommandNode = root;
  for (const token of path) {
    const subCommands = node.subCommands as Record<string, T> | undefined;
    const next = subCommands !== undefined && Object.hasOwn(subCommands, token) ? subCommands[token] : undefined;
    if (!next) break;
    found.push(next);
    node = next;
  }
  return found;
}
