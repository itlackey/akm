// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import { HEALTH_CHECKS } from "../src/commands/health/checks";

const namesOf = (channel: "hard" | "advisory") =>
  HEALTH_CHECKS.filter((check) => check.channel === channel).map((check) => check.name);

describe("HEALTH_CHECKS order", () => {
  test("hard checks", () => {
    expect(namesOf("hard")).toEqual([
      "state-db-schema",
      "state-db-round-trip",
      "state-db-integrity",
      "state-db-migrations",
      "task-history-read",
      "active-runs",
      "connections-and-harnesses",
      "index-sources",
      "bundle-adapters",
      "bundle-checkouts",
      "semantic-search",
    ]);
  });

  test("advisories: the install checks, then the metric checks, scheduler-binary last", () => {
    expect(namesOf("advisory")).toEqual([
      "index-state-generation",
      "binary-config-skew",
      "egress-endpoints",
      "cli-usage-store",
      "type-directory-disagreement",
      "memory-cleanup-archive",
      "workflow-files",
      "bundle-shared-path",
      "adapter-skipped-content",
      "state-unknown-bundle",
      "opencode-major",
      "data-dir-usage",
      "plugin-version",
      "improve-failures",
      "task-fail-rate",
      "session-extraction",
      "proposal-queue",
      "auto-accept-validation",
      "cli-version",
      "scheduler-binary",
    ]);
  });
});
