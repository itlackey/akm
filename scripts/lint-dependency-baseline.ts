// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ICruiseResult } from "dependency-cruiser";

const baselinePath = ".dependency-cruiser-core-baseline.json";
type Baseline = ICruiseResult["summary"]["violations"];

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed.`);
  return result.stdout.toString();
}

function edgeKey({ from, to, rule }: Baseline[number]): string {
  return JSON.stringify([rule.name, from, to]);
}

const base = process.argv[2];
if (!base) throw new Error("Usage: bun scripts/lint-dependency-baseline.ts <base ref>");

// The PR introducing R6 is the only one whose base may have no baseline.
if (git("ls-tree", "--name-only", base, "--", baselinePath).trim()) {
  const previous: Baseline = JSON.parse(git("show", `${base}:${baselinePath}`));
  const known = new Set(previous.map(edgeKey));
  const current: Baseline = await Bun.file(baselinePath).json();
  const added = current.filter((violation) => !known.has(edgeKey(violation)));
  if (added.length) {
    console.error("The core dependency baseline grew:");
    for (const { from, to, rule } of added) console.error(`  ${rule.name}: ${from} → ${to}`);
    process.exitCode = 1;
  }
}
