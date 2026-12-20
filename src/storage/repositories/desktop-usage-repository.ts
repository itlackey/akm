// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { openUsage } from "./cli-usage-repository";

/** The usage store, with Desktop's table in it. */
function openDesktopUsage() {
  const db = openUsage();
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS desktop_usage_daily (day TEXT NOT NULL, name TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, name))",
    );
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export type DesktopUseCount = { day: string; name: string; count: number; failures: number };

export function storeDesktopUse(rows: readonly DesktopUseCount[]): void {
  const db = openDesktopUsage();
  try {
    const add = db.prepare(
      "INSERT INTO desktop_usage_daily(day,name,count,failures) VALUES (?,?,?,?) ON CONFLICT(day,name) DO UPDATE SET count=count+excluded.count, failures=failures+excluded.failures",
    );
    db.exec("BEGIN IMMEDIATE");
    for (const row of rows) add.run(row.day, row.name, row.count, row.failures);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

/** The counts of the UTC days `since`..`until`, summed per name. */
export function readDesktopUse(since: string, until: string): Array<{ name: string; count: number; failures: number }> {
  const db = openDesktopUsage();
  try {
    return db
      .prepare(
        "SELECT name, SUM(count) AS count, SUM(failures) AS failures FROM desktop_usage_daily WHERE day >= ? AND day <= ? GROUP BY name ORDER BY name",
      )
      .all(since, until) as Array<{ name: string; count: number; failures: number }>;
  } finally {
    db.close();
  }
}
