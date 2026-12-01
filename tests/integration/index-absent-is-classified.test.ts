// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A command that needs the index refuses a missing one with the same classified error `akm feedback` gives
 * (exit 2, MISSING_REQUIRED_ARGUMENT, hint `akm index`). The three openers threw a bare `Error`, so
 * `akm command run` with no index exited 70, as an internal error, with no code for usage reporting.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { parseBundleRef } from "../../src/core/asset/asset-ref";
import { UsageError } from "../../src/core/errors";
import { lookupBundleRef } from "../../src/indexer/indexer";
import { openExistingDatabase } from "../../src/storage/repositories/index-connection";
import { withIndexDb } from "../../src/storage/repositories/index-db";
import { type IsolatedAkmStorage, withIsolatedAkmStorage } from "../_helpers/sandbox";

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

function expectNoIndexError(error: unknown): void {
  expect(error).toBeInstanceOf(UsageError);
  expect((error as UsageError).code).toBe("MISSING_REQUIRED_ARGUMENT");
  expect((error as UsageError).hint()).toBe("akm index");
}

describe("a missing index is a classified refusal", () => {
  let storage: IsolatedAkmStorage;
  afterEach(() => storage?.cleanup());

  test("the read-write opener", () => {
    storage = withIsolatedAkmStorage();
    expectNoIndexError(thrownBy(() => openExistingDatabase()));
  });

  test("withIndexDb read-only", () => {
    storage = withIsolatedAkmStorage();
    expectNoIndexError(thrownBy(() => withIndexDb(() => 1, { readOnly: true })));
  });

  test("the ref lookup `akm command run` uses", async () => {
    storage = withIsolatedAkmStorage();
    const error = await lookupBundleRef(parseBundleRef("commands/x")).catch((e: unknown) => e);
    expectNoIndexError(error);
  });
});
