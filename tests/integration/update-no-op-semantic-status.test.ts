// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm bundle update --all` with nothing configured still runs its one index
 * build, and reports the `semanticStatus` that build verified: `disabled` with
 * semantic search off, `pending` with it on and nothing to embed. It never
 * reports a verified state (`ready-js`, `blocked`) for a run that embedded
 * nothing (#954). This drives the real `akmUpdate` coordinator (a real
 * `index.db`, hence tests/integration/).
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { akmUpdate } from "../../src/commands/sources/installed-stashes";
import { saveConfig } from "../../src/core/config/config";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";

describe("akm bundle update: no-op fallback reports a real semanticStatus (#954)", () => {
  let storage: IsolatedAkmStorage;

  beforeEach(() => {
    storage = withIsolatedAkmStorage();
  });
  afterEach(() => {
    storage.cleanup();
  });

  test("--all with no configured sources reports 'disabled' when semantic search is off, not a fabricated verified state", async () => {
    saveConfig({ semanticSearchMode: "off" });

    const result = await akmUpdate({ stashDir: storage.stashDir, all: true });

    expect(result.processed).toEqual([]);
    if ("skipped" in result.index) throw new Error("index build was skipped");
    expect(result.index.totalEntries).toBe(0);
    // The fallback never ran a real embedding pass — it must not report a
    // verified status ("ready-js"/"blocked"), only "disabled".
    expect(result.index.semanticStatus).toBe("disabled");
  });

  test("--all with no configured sources reports 'pending' when semantic search is on, not a fabricated 0/0 verification", async () => {
    saveConfig({ semanticSearchMode: "auto" });

    const result = await akmUpdate({ stashDir: storage.stashDir, all: true });

    expect(result.processed).toEqual([]);
    if ("skipped" in result.index) throw new Error("index build was skipped");
    expect(result.index.totalEntries).toBe(0);
    // "pending", not "ready-js" — nothing was actually verified
    // this run, so the fallback must not claim otherwise.
    expect(result.index.semanticStatus).toBe("pending");
  });
});
