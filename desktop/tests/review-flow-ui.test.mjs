// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { answered, launchFixture, open } from "./support.mjs";

// Keyboard focus after each way a decision can end: it never falls back to <body>.
test("Review: focus stays on a control after a failed write, Undo, Reopen, batch report and finished", {
  timeout: 240000,
}, async (t) => {
  const server = await launchFixture({ proposals: true });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const active = () =>
    page.evaluate(() => document.activeElement?.textContent?.trim() || document.activeElement?.tagName);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await open(page, server, `/review/${server.proposals.stale}`);
  await expect(page.getByRole("heading", { name: "restore laptop", level: 2 })).toBeVisible();

  // A refused write keeps the confirmation, the input and focus on Confirm.
  await button("Accept…").click();
  await page.route(
    "**/api/proposals/*/accept",
    (route) =>
      route.fulfill({ status: 409, json: { ok: false, code: "PROPOSAL_NOT_PENDING", error: "No longer pending." } }),
    { times: 1 },
  );
  await button("Confirm accept").click();
  await expect(page.getByRole("alert").filter({ hasText: "The decision was not recorded." })).toBeVisible();
  await expect(button("Confirm accept")).toBeFocused();

  // A warning is announced while the accepted decision remains available for Undo.
  await page.route(
    "**/api/proposals/*/accept",
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      const receipt = await response.json();
      receipt.data.warnings = ["Native scheduler cleanup is unverified."];
      await route.fulfill({ response, json: receipt });
    },
    { times: 1 },
  );
  await Promise.all([answered(page, /^\/api\/proposals\/[^/]+\/accept$/), button("Confirm accept").click()]);
  const last = page.getByRole("region", { name: "Proposal detail" }).locator(".last");
  await expect(last).toContainText("Last: Accepted “restore laptop”");
  await expect(page.locator('[data-toast="warning"]')).toContainText("Native scheduler cleanup is unverified.");
  await button("Dismiss notification").click();
  await last.getByRole("button", { name: "Undo…" }).click();
  await expect(button("Confirm revert")).toBeFocused();
  await button("Cancel").click();
  await expect(button("Revert…")).toBeFocused();

  await button("Revert…").click();
  await Promise.all([answered(page, /^\/api\/proposals\/[^/]+\/revert$/), button("Confirm revert").click()]);
  await expect(last).toContainText("Last: Reverted “restore laptop”");
  await expect(page.locator("[data-toast]")).toHaveCount(0);

  // Reject, then Reopen… from the Last line; after Confirm reopen focus is on a shelf control.
  await page.getByRole("region", { name: "Proposals" }).getByRole("link").filter({ hasText: "review example" }).click();
  await button("Reject…").click();
  await page.getByRole("radio", { name: "Wrong" }).check({ force: true });
  await Promise.all([answered(page, /^\/api\/proposals\/[^/]+\/reject$/), button("Confirm reject").click()]);
  await expect(last).toContainText("Last: Rejected “review example”");
  await last.getByRole("button", { name: "Reopen…" }).click();
  await expect(button("Confirm reopen")).toBeFocused();
  await Promise.all([answered(page, /^\/api\/proposals\/[^/]+\/reopen$/), button("Confirm reopen").click()]);
  await expect(last).toContainText("Last: Reopened “review example”");
  await expect.poll(active).not.toBe("BODY");
  assert.notEqual(await active(), "BODY");

  // A batch with a failure: the report takes focus, and Dismiss hands it to the shelf.
  await page.route(
    "**/api/proposals/accept",
    (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            accepted: 0,
            failed: 2,
            results: JSON.parse(route.request().postData()).ids.map((id) => ({
              id,
              ok: false,
              error: "Changed.",
              code: "STALE",
            })),
          },
        },
      }),
    { times: 1 },
  );
  await page
    .getByRole("checkbox", { name: /^Select personal/ })
    .first()
    .check();
  await button("Accept selected…").click();
  await button("Confirm accept 1").click();
  const report = page.getByRole("heading", { name: /1 failed and remains selected/ });
  await expect(report).toBeFocused();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect.poll(active).not.toBe("BODY");
  assert.deepEqual(errors, []);
});

// Refresh says it worked without moving anything, and a batch toast sits above the shelf, never over its buttons.
test("Review: Refresh confirms politely and keeps focus; a toast clears the decision shelf", {
  timeout: 120000,
}, async (t) => {
  const server = await launchFixture({ proposals: true });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await open(page, server, "/review");
  const refresh = page.getByRole("button", { name: /Refresh queue/ });
  await refresh.click();
  await expect(page.locator(".refresh-note")).toHaveText("Updated just now");
  await expect(page.locator(".refresh-note")).toHaveAttribute("role", "status");
  await expect(refresh).toBeFocused();

  await open(page, server, `/review/${server.proposals.stale}`);
  await button("Accept…").click();
  await Promise.all([answered(page, /^\/api\/proposals\/[^/]+\/accept$/), button("Confirm accept").click()]);
  // A single decision is reported by the Last line alone.
  await expect(page.locator(".last")).toContainText("Last: Accepted");
  await expect(page.locator("[data-toast]")).toHaveCount(0);
  // The shelf unmounts while the next proposal loads, and the toast re-measures its lift a few times a second, so
  // read both rects in one synchronous evaluate and retry the comparison itself instead of two boundingBox() calls.
  const rects = (a, b) =>
    page.evaluate(
      ([x, y]) => {
        const r = (sel) => {
          const v = document.querySelector(sel)?.getBoundingClientRect();
          return v && v.width > 0 && v.height > 0 ? { y: v.y, height: v.height } : null;
        };
        const [ra, rb] = [r(x), r(y)];
        return ra && rb ? [ra, rb] : null;
      },
      [a, b],
    );
  // The next proposal's row is the highlighted one and is inside the queue list's view.
  await expect
    .poll(
      async () => {
        const p = await rects(".review-row.active", ".review-list");
        return !!p && p[0].y >= p[1].y - 1 && p[0].y + p[0].height <= p[1].y + p[1].height + 1;
      },
      { message: "the next row is active and in view", timeout: 10000 },
    )
    .toBe(true);
  // A batch has no Last line, so it keeps its toast, and that sits above the shelf.
  await page
    .getByRole("checkbox", { name: /^Select (?!all)/ })
    .first()
    .check();
  await button("Accept selected…").click();
  await page.route(
    "**/api/proposals/accept",
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      const receipt = await response.json();
      receipt.data.results[0].warnings = ["Task is disabled, but native scheduler cleanup is unverified."];
      await route.fulfill({ response, json: receipt });
    },
    { times: 1 },
  );
  await Promise.all([answered(page, "/api/proposals/accept"), button("Confirm accept 1").click()]);
  await expect(page.locator(".toast")).toContainText("Accepted 1 proposals");
  await expect(page.locator(".toast")).toContainText("Native scheduler cleanup is unverified.", { ignoreCase: true });
  await expect
    .poll(
      async () => {
        const p = await rects(".toast", ".decision-shelf");
        return !!p && p[0].y + p[0].height <= p[1].y + 1;
      },
      { message: "the toast ends above the shelf", timeout: 10000 },
    )
    .toBe(true);
});

test("Review: a missing state database is unavailable with its reason, never 'All caught up'", async (t) => {
  const server = await launchFixture({
    configureFixture: async (fixture) => fs.rm(path.join(fixture.env.AKM_DATA_DIR, "state.db"), { force: true }),
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await open(page, server, "/review");
  await expect(page.getByRole("alert").filter({ hasText: "AKM has no state database yet." })).toBeVisible();
  await expect(page.getByText("All caught up")).toHaveCount(0);
  await expect(page.getByText("Nothing waiting for review")).toHaveCount(0);
});
