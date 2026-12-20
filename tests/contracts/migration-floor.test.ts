// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The migration floor is one constant (`src/core/migration-floor.ts`). Code that exists only for installs older than a release
 * carries a FLOOR comment naming that release; once the floor reaches it, this test lists the comment, and raising the
 * floor is deleting what it names (docs/maintainers/release-checklist.md).
 */

import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import semver from "semver";
import { MIGRATION_FLOOR } from "../../src/core/migration-floor";
import { MIGRATION_STEPS } from "../../src/migrate/steps";

const repoRoot = path.resolve(import.meta.dir, "..", "..");
const FLOOR_MARKER = /FLOOR\((\d+\.\d+\.\d+)\)/g;

function filesUnder(relativeDir: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  walk(path.join(repoRoot, relativeDir));
  return files;
}

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

describe("migration floor", () => {
  test("no FLOOR marker is at or below the floor", () => {
    const due: string[] = [];
    for (const file of ["src", "scripts", "tests", "docs"].flatMap(filesUnder)) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        for (const [, version] of line.matchAll(FLOOR_MARKER)) {
          if (semver.valid(version) === null || semver.gte(MIGRATION_FLOOR.version, version as string)) {
            due.push(`${path.relative(repoRoot, file)}:${index + 1}: ${line.trim()}`);
          }
        }
      });
    }
    expect(due).toEqual([]);
  });

  test("the compatibility docs name the floor in floor.ts", () => {
    for (const doc of ["docs/architecture/persisted-data-compat.md", "STABILITY.md"]) {
      const named = [...read(doc).matchAll(/(\d+\.\d+\.\d+) \(`MIGRATION_FLOOR`/g)].map((match) => match[1]);
      expect({ doc, named }).toEqual({ doc, named: [MIGRATION_FLOOR.version] });
    }
  });

  test("every migration step has an integration test that names it", () => {
    const tests = filesUnder("tests/integration")
      .filter((file) => file.endsWith(".test.ts"))
      .map((file) => fs.readFileSync(file, "utf8"));
    const untested = MIGRATION_STEPS.map((step) => step.id).filter(
      (id) => !tests.some((text) => new RegExp(`\\b${id}\\b`).test(text)),
    );
    expect(untested).toEqual([]);
  });
});
