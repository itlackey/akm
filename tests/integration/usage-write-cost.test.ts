// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** What recording a command's use costs: one commit for all its rows, and one connection to the usage store. */

import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { startUsage, type UsageCommand } from "../../src/cli/usage";
import { akmCurate } from "../../src/commands/read/curate";
import { akmSearch } from "../../src/commands/read/search";
import { resetConfigCache } from "../../src/core/config/config";
import { akmIndex } from "../../src/indexer/indexer";
import { recordSql, type SqlCall } from "../_helpers/db-reads";
import { makeConfig } from "../_helpers/factories";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../_helpers/sandbox";

let storage: IsolatedAkmStorage;
beforeEach(() => {
  storage = withIsolatedAkmStorage();
});
afterEach(() => storage.cleanup());

/** The usage rows written, and the transactions they were written in (`undefined`: a commit of its own). */
function usageWrites(calls: SqlCall[]) {
  const written = calls.filter(({ sql }) => sql.startsWith("INSERT INTO usage_events"));
  return { rows: written.length, transactions: [...new Set(written.map((call) => call.transaction))] };
}

test("a search and a curation record all their results in one transaction", async () => {
  fs.mkdirSync(path.join(storage.stashDir, "knowledge"), { recursive: true });
  for (let i = 0; i < 6; i++)
    fs.writeFileSync(
      path.join(storage.stashDir, "knowledge", `deploy-${i}.md`),
      `---\ndescription: Deploy step ${i}\n---\n# Deploy step ${i}\n`,
    );
  writeSandboxConfig({ ...makeConfig(storage.stashDir), semanticSearchMode: "off" });
  resetConfigCache();
  await akmIndex({ stashDir: storage.stashDir, full: true });

  const search = await recordSql(() => akmSearch({ query: "deploy" }));
  expect(search.result.hits).toHaveLength(6);
  expect(usageWrites(search.calls)).toEqual({ rows: 7, transactions: [expect.any(Number)] });

  const curate = await recordSql(() => akmCurate({ query: "deploy step" }));
  expect(curate.result.items.length).toBeGreaterThan(1);
  expect(usageWrites(curate.calls)).toEqual({
    rows: curate.result.items.length + 1,
    transactions: [expect.any(Number)],
  });
});

test("an invocation opens the usage store once, to record its start, its end and whether the report is due", async () => {
  const tree: UsageCommand = { subCommands: { hints: {} } };
  const { result, calls } = await recordSql(async () => {
    const finish = await startUsage(tree, ["hints"], 0, "0.10.0");
    return finish();
  });
  // A store made today has nothing to report yet.
  expect(result).toBe(false);
  const opened = calls.filter(
    ({ db, sql }) => db === "metrics.db" && sql.startsWith("CREATE TABLE IF NOT EXISTS cli_usage_meta"),
  );
  expect(opened).toHaveLength(1);
  expect(calls.some(({ sql }) => sql.startsWith("UPDATE cli_usage_aggregates SET completed"))).toBe(true);
  const describes = (all: SqlCall[]) => all.filter(({ sql }) => /^INSERT .*INTO cli_usage_meta/.test(sql)).length;
  expect(describes(calls)).toBe(1);

  // The store describes itself once, when it is made.
  const next = await recordSql(async () => (await startUsage(tree, ["hints"], 0, "0.10.0"))());
  expect(describes(next.calls)).toBe(0);
});
