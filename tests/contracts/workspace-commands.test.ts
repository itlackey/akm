// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { API } from "typescript/async";
import { main } from "../../src/cli";
import { loadSubCommands } from "../../src/cli/command-traits";
import type { UsageCommand } from "../../src/cli/usage";
import { deprecatedUse } from "../../src/cli/usage-kinds";

// These tests read the whole command tree, whose commands are imported on demand.
await loadSubCommands(main);

const root = main as UsageCommand;

test("every command spawned by the workspace is registered and supported", async () => {
  const directory = path.resolve(import.meta.dir, "../../src/workspace");
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && file !== "cli-child.ts")
    .map((file) => path.join(directory, file));
  await using api = new API();
  const program = await api.createProgram(files, { noResolve: true, noLib: true });
  const { checker } = program.getProject();
  let invocations = 0;

  async function check(args: ts.Expression, where: string): Promise<void> {
    if (ts.isIdentifier(args)) {
      const declaration = await (await checker.getSymbolAtLocation(args))?.valueDeclaration?.resolve();
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
        await check(declaration.initializer, where);
        return;
      }
    }
    if (ts.isConditionalExpression(args)) {
      await check(args.whenTrue, where);
      await check(args.whenFalse, where);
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

  for (const file of files) {
    const source = await program.getSourceFile(file);
    if (!source) throw new Error(`${file}: not in the program`);
    const imported: ts.Identifier[] = [];
    const identifiers: ts.Identifier[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) && /\/cli-child(?:\.[jt]s)?$/.test(node.text)) {
        const bindings = ts.isImportDeclaration(node.parent) && node.parent.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings))
          throw new Error(`${file}: use a direct named import from cli-child so command calls can be checked`);
        for (const entry of bindings.elements) {
          if ((entry.propertyName ?? entry.name).text === "runCli") imported.push(entry.name);
        }
      }
      if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent)) identifiers.push(node);
      node.forEachChild(visit);
    };
    visit(source);
    if (!imported.length) continue;
    const imports = new Set(await checker.getSymbolAtLocation(imported));
    if (imports.has(undefined)) throw new Error(`${file}: cannot resolve runCli import`);
    const symbols = await checker.getSymbolAtLocation(identifiers);
    for (const [index, node] of identifiers.entries()) {
      const symbol = symbols[index];
      if (!symbol || !imports.has(symbol)) continue;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const where = `${path.relative(directory, file)}:${line + 1}`;
      const call = node.parent;
      if (!ts.isCallExpression(call) || call.expression !== node || !call.arguments[0])
        throw new Error(`${where}: runCli must be called directly with arguments`);
      await check(call.arguments[0], where);
    }
  }
  expect(invocations).toBeGreaterThan(0);
});
