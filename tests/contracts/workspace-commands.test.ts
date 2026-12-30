// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { main } from "../../src/cli";
import { loadSubCommands } from "../../src/cli/command-traits";
import type { UsageCommand } from "../../src/cli/usage";
import { deprecatedUse } from "../../src/cli/usage-kinds";

// These tests read the whole command tree, whose commands are imported on demand.
await loadSubCommands(main);

const root = main as UsageCommand;

test("every command spawned by the workspace is registered and supported", () => {
  const directory = path.resolve(import.meta.dir, "../../src/workspace");
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && file !== "cli-child.ts")
    .map((file) => path.join(directory, file));
  const program = ts.createProgram(files, { noResolve: true, noLib: true });
  const types = program.getTypeChecker();
  let invocations = 0;

  function check(args: ts.Expression, where: string): void {
    if (ts.isIdentifier(args)) {
      const declaration = types.getSymbolAtLocation(args)?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
        check(declaration.initializer, where);
        return;
      }
    }
    if (ts.isConditionalExpression(args)) {
      check(args.whenTrue, where);
      check(args.whenFalse, where);
      return;
    }
    if (!ts.isArrayLiteralExpression(args)) throw new Error(`${where}: runCli needs a static command prefix`);

    let node = root;
    const command: string[] = [];
    const done = () => {
      expect(deprecatedUse(root, command, []).command, `${where}: "${command.join(" ")}"`).toBe(false);
      invocations++;
    };
    for (const element of args.elements) {
      if (command.length && !Object.keys(node.subCommands ?? {}).length) break;
      // The one group that does something by itself: complete when an option follows its name.
      if (command.join(" ") === "doctor" && ts.isStringLiteral(element) && element.text.startsWith("-")) {
        done();
        return;
      }
      if (!ts.isStringLiteral(element) || element.text.startsWith("-"))
        throw new Error(`${where}: expected a literal subcommand after "${command.join(" ")}"`);
      command.push(element.text);
      const child = Object.hasOwn(node.subCommands ?? {}, element.text) ? node.subCommands?.[element.text] : undefined;
      if (!child) throw new Error(`${where}: missing command "${command.join(" ")}"`);
      node = child;
    }
    expect(command.length, where).toBeGreaterThan(0);
    expect(Object.keys(node.subCommands ?? {}), `${where}: incomplete command "${command.join(" ")}"`).toHaveLength(0);
    done();
  }

  for (const source of program.getSourceFiles()) {
    const imports = new Set<ts.Symbol>();
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) && /\/cli-child(?:\.[jt]s)?$/.test(node.text)) {
        const bindings = ts.isImportDeclaration(node.parent) && node.parent.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings))
          throw new Error(
            `${source.fileName}: use a direct named import from cli-child so command calls can be checked`,
          );
        for (const entry of bindings.elements) {
          if ((entry.propertyName ?? entry.name).text !== "runCli") continue;
          const symbol = types.getSymbolAtLocation(entry.name);
          if (!symbol) throw new Error(`${source.fileName}: cannot resolve runCli import`);
          imports.add(symbol);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (!imports.size) continue;
    const checkUse = (node: ts.Node) => {
      if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent)) {
        const symbol = types.getSymbolAtLocation(node);
        if (symbol && imports.has(symbol)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          const where = `${path.relative(directory, source.fileName)}:${line + 1}`;
          const call = node.parent;
          if (!ts.isCallExpression(call) || call.expression !== node || !call.arguments[0])
            throw new Error(`${where}: runCli must be called directly with arguments`);
          check(call.arguments[0], where);
        }
      }
      ts.forEachChild(node, checkUse);
    };
    checkUse(source);
  }
  expect(invocations).toBeGreaterThan(0);
});
