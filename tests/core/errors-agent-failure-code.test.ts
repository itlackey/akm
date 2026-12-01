// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import { AKM_ERROR_CODES, agentFailureCode } from "../../src/core/errors";
import { PROGRAM_RETRY_REASONS } from "../../src/workflows/step-fields";

test("every agent failure reason has its own akm error code; any other reason has none", () => {
  // PROGRAM_RETRY_REASONS is the whole AgentFailureReason taxonomy (a `satisfies` pins it).
  const codes = PROGRAM_RETRY_REASONS.map((reason) => agentFailureCode(reason));
  expect(codes).toContain("AGENT_NON_ZERO_EXIT");
  for (const code of codes) expect(AKM_ERROR_CODES.has(code as string)).toBe(true);
  expect(new Set(codes).size).toBe(PROGRAM_RETRY_REASONS.length);
  expect(agentFailureCode("acme_private_reason")).toBeUndefined();
  expect(agentFailureCode(undefined)).toBeUndefined();
});
