// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { expect, test } from "bun:test";
import { pkgVersion } from "../src/version";
import { rollingSearch } from "../src/workspace/derive";
import { classifyAssetUse } from "../src/workspace/graph";
import { hostVersion } from "../src/workspace/host-version";

test("asset use windows include their boundary, and an unknown edit date stays unclassified", () => {
  const now = Date.parse("2026-11-14T12:00:00Z");
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  expect(classifyAssetUse(ago(30), null, now)).toBe("recent");
  expect(classifyAssetUse(ago(31), null, now)).toBe("earlier");
  expect(classifyAssetUse(null, ago(180), now)).toBe("new");
  expect(classifyAssetUse(null, ago(181), now)).toBe("unread");
  expect(classifyAssetUse(null, null, now)).toBeNull();
});

test("rolling retrieval leaves gaps for unrecorded days and thin windows", () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    date: `2026-11-0${i + 1}`,
    measured: i < 5 ? 1 : 0,
    zeroResults: i < 2 ? 1 : 0,
  }));
  const until = "2026-11-07T12:00:00Z";
  const rolling = rollingSearch(rows, until);
  expect(rolling.labels).toHaveLength(90);
  expect(rolling.rates.at(-1)).toBe(60);
  expect(rollingSearch(rows.slice(1), until).rates.at(-1)).toBeNull();
  expect(
    rollingSearch(
      rows.map((row, i) => (i === 0 ? { ...row, measured: 0 } : row)),
      until,
    ).rates.at(-1),
  ).toBeNull();
});

test("a host upgrade is held only when its CLI would move past the serving AKM version", () => {
  expect(hostVersion({ installed: pkgVersion })).toMatchObject({ skew: "same", sameReleaseLine: true });
  expect(hostVersion({ installed: "0.0.0" })).toMatchObject({ skew: "host-older", sameReleaseLine: false });
  expect(hostVersion({ installed: "999.0.0" })).toMatchObject({ skew: "host-newer", sameReleaseLine: false });
  expect(hostVersion({ installed: "development" })).toMatchObject({ skew: "unknown", sameReleaseLine: null });
  expect(hostVersion({ latestVersion: "999.0.0", updateAvailable: true }).upgrade).toBe("held");
  expect(hostVersion({ latestVersion: "999.0.0", updateAvailable: false }).upgrade).toBe("allowed");
  expect(hostVersion({ latestVersion: pkgVersion, updateAvailable: true }).upgrade).toBe("allowed");
  expect(hostVersion({ updateAvailable: true }).upgrade).toBe("unknown");
  expect(hostVersion({ latestVersion: "development", updateAvailable: true }).upgrade).toBe("unknown");
});
