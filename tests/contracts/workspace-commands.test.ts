// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { main } from "../../src/cli";
import type { UsageCommand } from "../../src/cli/usage";
import { deprecatedUse } from "../../src/cli/usage-kinds";

const root = main as UsageCommand;

test("every command spawned by the workspace is registered and supported", () => {
  const directory = path.resolve(import.meta.dir, "../../src/workspace");
  const files = readdirSync(directory)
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
    for (const element of args.elements) {
      if (command.length && !Object.keys(node.subCommands ?? {}).length) break;
      if (!ts.isStringLiteral(element) || element.text.startsWith("-"))
        throw new Error(`${where}: expected a literal subcommand after "${command.join(" ")}"`);
      command.push(element.text);
      const child = Object.hasOwn(node.subCommands ?? {}, element.text) ? node.subCommands?.[element.text] : undefined;
      if (!child) throw new Error(`${where}: missing command "${command.join(" ")}"`);
      node = child;
    }
    expect(command.length, where).toBeGreaterThan(0);
    expect(Object.keys(node.subCommands ?? {}), `${where}: incomplete command "${command.join(" ")}"`).toHaveLength(0);
    expect(deprecatedUse(root, command, []).command, `${where}: "${command.join(" ")}"`).toBe(false);
    invocations++;
  }

  for (const source of program.getSourceFiles()) {
    const names = new Set(
      source.statements.flatMap((statement) => {
        if (
          !ts.isImportDeclaration(statement) ||
          !ts.isStringLiteral(statement.moduleSpecifier) ||
          statement.moduleSpecifier.text !== "./cli-child"
        )
          return [];
        const imports = statement.importClause?.namedBindings;
        if (!imports || !ts.isNamedImports(imports)) return [];
        return imports.elements
          .filter((entry) => (entry.propertyName ?? entry.name).text === "runCli")
          .map((entry) => entry.name.text);
      }),
    );
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        const where = `${path.basename(source.fileName)}:${line + 1}`;
        const args = node.arguments[0];
        if (!args) throw new Error(`${where}: runCli needs arguments`);
        check(args, where);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(invocations).toBeGreaterThan(0);
});
