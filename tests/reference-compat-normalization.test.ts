// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import { normalizeLocalVerifier } from "./fixtures/reference-compat/harness";

test("normalizes only the exact local username in run-stamped verifier entries", () => {
  const input = `---
description: human:local.user
generated:
  by: human:local.user
  at: <TIME>
verified:
  - by: human:local.user
    at: <TIME>
  - by: human:local.user-old
    at: <TIME>
  - by: human:unknown
    at: <TIME>
  - by: human:localXuser
    at: <TIME>
  - by: akm/<VERSION>
    at: <TIME>
  - by: human:local.user
    at: 2025-01-01T00:00:00Z
provenance:
  verified:
    - by: human:local.user
      at: <TIME>
---

verified:
  - by: human:local.user
    at: <TIME>
`;
  expect(normalizeLocalVerifier(input, "local.user")).toBe(
    input.replace("verified:\n  - by: human:local.user\n", "verified:\n  - by: human:<LOCAL-USER>\n"),
  );
});

test("keeps Markdown without opening frontmatter byte-for-byte", () => {
  const input = "# Example\n\n---\nverified:\n  - by: human:local.user\n    at: <TIME>\n---\n";
  expect(normalizeLocalVerifier(input, "local.user")).toBe(input);
});
