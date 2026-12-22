// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The order `akm doctor` emits its advisories in: the checks that look at the install first, then the ones that
 * project the window's metrics. Several of the former fire here so their relative order is pinned end to end.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmHealth } from "../../../src/commands/health";
import { type HealthCheckContext, runHealthChecks } from "../../../src/commands/health/checks";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => {
  storage.cleanup();
});

describe("advisory order", () => {
  test("install checks come first, in their fixed order, then the metric checks", async () => {
    const inner = path.join(storage.stashDir, "inner");
    fs.mkdirSync(inner, { recursive: true });
    fs.mkdirSync(path.join(storage.stashDir, "workflows"), { recursive: true });
    fs.writeFileSync(path.join(storage.stashDir, "workflows", "old.md"), "# old\n");
    fs.mkdirSync(path.join(storage.stashDir, ".akm", "memory-cleanup", "archive"), { recursive: true });
    fs.writeFileSync(path.join(storage.stashDir, ".akm", "memory-cleanup", "archive", "m.md"), "kept\n");
    writeSandboxConfig({
      configVersion: "99.0.0",
      semanticSearchMode: "off",
      defaultBundle: "outer",
      bundles: { outer: { path: storage.stashDir, adapter: "akm" }, inner: { path: inner, adapter: "akm" } },
    });

    const result = await akmHealth({ since: "7d", stashDir: storage.stashDir, probe: false });

    expect(result.advisories.map((check) => check.name)).toEqual([
      "binary-config-skew",
      "egress-endpoints",
      "memory-cleanup-archive",
      "workflow-files",
      "bundle-shared-path",
      "improve-failures",
      "task-fail-rate",
      "session-extraction",
      "proposal-queue",
      "auto-accept-validation",
      "cli-version",
      "scheduler-binary",
    ]);
  });

  test("an advisory that throws is left out and the report still arrives", async () => {
    // No bundle directory resolves, so the type-directory and archive checks throw.
    writeSandboxConfig({ semanticSearchMode: "off", bundles: {} });
    const result = await akmHealth({ since: "7d" });
    expect(result.hardChecks.length).toBeGreaterThan(0);
    const names = result.advisories.map((check) => check.name);
    expect(names).not.toContain("type-directory-disagreement");
    expect(names).not.toContain("memory-cleanup-archive");
    expect(names).toContain("improve-failures");
  });

  test("a hard check that throws fails the run", () => {
    expect(() => runHealthChecks({} as HealthCheckContext)).toThrow();
  });
});
