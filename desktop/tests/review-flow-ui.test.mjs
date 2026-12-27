// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { answered, launchFixture, open, propose } from "./support.mjs";

const button = (page, name) => page.getByRole("button", { name, exact: true });
/** The title of the open change. */
const opened = (page, name) =>
  page.getByRole("region", { name: "Selected change" }).getByRole("heading", { name, level: 2, exact: true });
const row = (page, name) =>
  page.getByRole("region", { name: "Suggested changes" }).getByRole("link").filter({ hasText: name });
const decision = (action) => new RegExp(`^/api/proposals/[^/]+/${action}$`);
/** `text` as akm writes it back: every write of a Markdown asset dates it today, a revert included. */
const datedToday = (text) => text.replace("\n---\n", `\nupdated: ${new Date().toLocaleDateString("sv")}\n---\n`);

async function start(t, viewport = { width: 1280, height: 900 }, fixture = { proposals: true }) {
  const server = await launchFixture(fixture);
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  page.failures = [];
  page.on("pageerror", (error) => page.failures.push(error.message));
  return { server, page };
}

// Keyboard focus after each way a decision can end: it never falls back to <body>.
test("Review: focus after a refused decision, Undo, a rejection taken back and a batch that failed", {
  timeout: 240000,
}, async (t) => {
  const { server, page } = await start(t);
  const asset = path.join(server.root, "personal/knowledge/restore-laptop.md");
  const original = await fs.readFile(asset, "utf8");
  await open(page, server, `/review/${server.proposals.stale}`);
  await expect(opened(page, "Restore laptop")).toBeVisible();

  // A refused write changes nothing: the change stays open, and focus stays on its button.
  await page.route(
    "**/api/proposals/*/accept",
    (route) =>
      route.fulfill({ status: 409, json: { ok: false, code: "PROPOSAL_NOT_PENDING", error: "No longer pending." } }),
    { times: 1 },
  );
  await button(page, "Accept change").click();
  await expect(page.getByRole("alert").filter({ hasText: "The change was not accepted" })).toContainText(
    "This suggested change was already decided.",
  );
  await expect(button(page, "Accept change")).toBeFocused();
  await expect(opened(page, "Restore laptop")).toBeVisible();

  // An accept that replaces an asset asks nothing, because the toast can undo it; a warning is part of the toast.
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
  await Promise.all([answered(page, decision("accept")), button(page, "Accept change").click()]);
  const toast = page.locator("[data-toast]");
  await expect(toast).toHaveAttribute("data-toast", "warning");
  await expect(toast).toContainText("Restore laptop accepted");
  await expect(toast).toContainText("Native scheduler cleanup is unverified.");
  await expect(opened(page, "Recovery checklist")).toBeFocused();
  assert.match(await fs.readFile(asset, "utf8"), /checksum and available space/);
  await Promise.all([answered(page, decision("revert")), button(page, "Undo").click()]);
  await expect(toast).toContainText("Restore laptop reverted");
  await expect(opened(page, "Recovery checklist")).toBeFocused();
  assert.equal(await fs.readFile(asset, "utf8"), datedToday(original));

  // A rejection needs a reason; Undo puts the change back in the queue and opens it.
  await row(page, "Review example").click();
  await button(page, "Reject change").click();
  const dialog = page.getByRole("dialog", { name: "Reject Review example?" });
  await expect(dialog.getByRole("radio", { name: "Wrong" })).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Reject change" })).toHaveAttribute("aria-disabled", "true");
  await dialog.getByRole("radio", { name: "Other" }).check();
  await expect(dialog.getByRole("button", { name: "Reject change" })).toHaveAttribute("aria-disabled", "true");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(button(page, "Reject change")).toBeFocused();
  await button(page, "Reject change").click();
  await dialog.getByRole("radio", { name: "Duplicate" }).check();
  await Promise.all([
    answered(page, decision("reject")),
    dialog.getByRole("button", { name: "Reject change" }).click(),
  ]);
  await expect(toast).toContainText("Review example rejected");
  await expect(opened(page, "Recovery checklist")).toBeFocused();
  await Promise.all([answered(page, decision("reopen")), button(page, "Undo").click()]);
  await expect(toast).toContainText("Review example waiting again");
  await expect(opened(page, "Review example")).toBeFocused();
  await button(page, "Dismiss notification").click();

  // A batch with a failure: what failed takes focus and stays selected, and Dismiss hands focus to the change.
  await page.route(
    "**/api/proposals/accept",
    (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            accepted: 0,
            failed: 1,
            results: JSON.parse(route.request().postData()).ids.map((id) => ({
              id,
              ok: false,
              ref: "personal//knowledge/review-example",
              error: "Changed.",
              code: "PROPOSAL_STALE",
            })),
          },
        },
      }),
    { times: 1 },
  );
  await page.getByRole("checkbox", { name: "Select Review example" }).check();
  await button(page, "Accept").click();
  await page.getByRole("dialog").getByRole("button", { name: "Accept change" }).click();
  await expect(page.getByRole("heading", { name: "0 of 1 accepted. 1 change stays selected." })).toBeFocused();
  await expect(page.getByText("The asset was changed after this change was suggested.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Select Review example" })).toBeChecked();
  await button(page, "Dismiss").click();
  await expect(opened(page, "Review example")).toBeFocused();
  assert.deepEqual(page.failures, []);
});

test("Review: Undo of an accept is refused, in words, when the asset was edited since", {
  timeout: 240000,
}, async (t) => {
  const { server, page } = await start(t);
  const asset = path.join(server.root, "personal/knowledge/restore-laptop.md");
  await open(page, server, "/review");
  await expect(opened(page, "Restore laptop")).toBeVisible();
  await Promise.all([answered(page, decision("accept")), button(page, "Accept change").click()]);
  await expect(opened(page, "Recovery checklist")).toBeFocused();
  await fs.appendFile(asset, "\nA line written after the accept.\n");
  const edited = await fs.readFile(asset, "utf8");

  await Promise.all([answered(page, decision("revert")), button(page, "Undo").click()]);
  const toast = page.locator("[data-toast]");
  await expect(toast).toHaveAttribute("data-toast", "error");
  await expect(toast).toContainText("Restore laptop is still accepted");
  await expect(toast).toContainText(
    "The asset was changed again after this change was accepted. Reverting would lose the newer text.",
  );
  assert.equal(await fs.readFile(asset, "utf8"), edited);
  await page.getByRole("link", { name: "Recent decisions", exact: true }).click();
  await expect(page.getByRole("region", { name: "Selected change" })).toContainText("Accepted by you");
  assert.deepEqual(page.failures, []);
});

// Accepting opens the next change under the same button, so what is left of one press must not reach it.
test("Review: a double click, a double tap or Enter held down never accepts the next change", {
  timeout: 240000,
}, async (t) => {
  const { server, page } = await start(t, undefined, { assetCount: 3 });
  // Three changes to existing assets, whose accept acts at once, and a new asset, which is asked about.
  const names = ["reference-000", "reference-001", "reference-002", "reference-new"];
  const source = await fs.readFile(path.join(server.root, "personal/knowledge/reference-000.md"), "utf8");
  for (const name of names) await propose(server, name, `${source}\nKeep a second copy at another address.\n`);
  const accepted = [];
  page.on("request", (request) => {
    if (decision("accept").test(new URL(request.url()).pathname)) accepted.push(request.url());
  });
  await open(page, server, "/review");
  const accept = button(page, "Accept change");
  const shown = (index) => names[index].replace("reference-", "Reference ");
  const title = (index) => opened(page, shown(index));
  const ready = async (index) => {
    await expect(title(index)).toBeVisible();
    await expect(accept).not.toHaveAttribute("aria-disabled", "true");
  };
  await ready(0);

  // A slow double click: its second click comes when the next change can already be accepted.
  const box = await accept.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  await ready(1);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await ready(1);
  assert.equal(accepted.length, 1);

  // Some phones report both taps of a pair as single ones: clicks in the first moments of the next change do nothing.
  const taps = page.evaluate(
    (next) =>
      new Promise((resolve) => {
        let since = 0;
        let count = 0;
        const frame = () => {
          if (since && performance.now() - since > 200) return resolve(count);
          const pane = document.querySelector(".review-pane");
          if (pane?.querySelector("h2")?.textContent.trim() === next && pane.querySelector(".change-preview")) {
            since ||= performance.now();
            [...pane.querySelectorAll("button")].find((one) => one.textContent.startsWith("Accept change")).click();
            count++;
          }
          requestAnimationFrame(frame);
        };
        frame();
      }),
    shown(2),
  );
  await accept.click();
  assert.ok((await taps) > 0);
  await ready(2);
  assert.equal(accepted.length, 2);

  // Enter held down repeats until long after the next change is ready.
  await accept.focus();
  await page.keyboard.down("Enter");
  await expect(async () => {
    await page.keyboard.down("Enter");
    await expect(title(3)).toBeFocused({ timeout: 50 });
    await expect(accept).not.toHaveAttribute("aria-disabled", "true", { timeout: 50 });
  }).toPass({ intervals: [30], timeout: 30000 });
  for (let press = 0; press < 10; press++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(title(3)).toBeFocused();
  assert.equal(accepted.length, 3);

  // Held on a new asset it opens the question, and neither answers nor closes it.
  await accept.focus();
  await page.keyboard.down("Enter");
  const question = page.getByRole("dialog", { name: "Accept Reference new?" });
  await expect(question).toBeVisible();
  for (let press = 0; press < 5; press++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(question).toBeVisible();
  assert.equal(accepted.length, 3);
  assert.deepEqual(page.failures, []);
});

test("Review: single keys are off until they are turned on, and then decide the queue", {
  timeout: 240000,
}, async (t) => {
  const { server, page } = await start(t);
  // The first change is open on arrival, without a click.
  await open(page, server, "/review");
  await expect(opened(page, "Restore laptop")).toBeVisible();
  assert.equal(new URL(page.url()).pathname, "/review");
  // Until then a stray letter decides nothing, and no button names a key.
  const accept = button(page, "Accept change");
  await expect(accept).not.toHaveAttribute("aria-disabled", "true");
  await expect(accept).not.toHaveAttribute("aria-keyshortcuts");
  await expect(page.locator("kbd:visible")).toHaveCount(0);
  await opened(page, "Restore laptop").focus();
  for (const key of ["a", "r", "j", "k", "u"]) await page.keyboard.press(key);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opened(page, "Restore laptop")).toBeFocused();
  await expect(accept).not.toHaveAttribute("aria-busy", "true");
  await page.getByText("Keyboard shortcuts", { exact: true }).click();
  const single = page.getByRole("checkbox", { name: "Use single keys" });
  await expect(single).not.toBeChecked();
  await single.check();
  await expect(accept.locator("kbd")).toHaveText("A");
  await expect(accept).toHaveAttribute("aria-keyshortcuts", "a");

  await page.keyboard.press("j");
  await expect(opened(page, "Recovery checklist")).toBeFocused();
  await page.keyboard.press("k");
  await expect(opened(page, "Restore laptop")).toBeFocused();
  await expect(page.getByText("checksum and available space", { exact: false })).toBeVisible();

  await Promise.all([answered(page, decision("accept")), page.keyboard.press("a")]);
  await expect(opened(page, "Recovery checklist")).toBeFocused();
  // Accept adds an asset here, which has no Undo: it is asked about first, and the same key confirms.
  await expect(button(page, "Accept change")).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("a");
  await expect(page.getByRole("dialog", { name: "Accept Recovery checklist?" })).toContainText(
    "Adds knowledge/recovery-checklist to personal.",
  );
  await Promise.all([answered(page, decision("accept")), page.keyboard.press("a")]);
  await expect(page.locator("[data-toast]")).toContainText("Recovery checklist accepted");
  await expect(button(page, "Undo")).toHaveCount(0);
  await expect(opened(page, "Review example")).toBeFocused();

  // Letters typed into the reason are text, and Enter on a reason rejects.
  await expect(button(page, "Reject change")).not.toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("r");
  await page.getByRole("textbox", { name: "Details" }).fill("");
  await page.getByRole("textbox", { name: "Details" }).pressSequentially("raj");
  await expect(page.getByRole("textbox", { name: "Details" })).toHaveValue("raj");
  await page.getByRole("radio", { name: "Wrong" }).focus();
  await page.keyboard.press("ArrowDown");
  await Promise.all([answered(page, decision("reject")), page.keyboard.press("Enter")]);
  await expect(page.getByText("Nothing to review.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Review", level: 1 })).toBeFocused();
  await Promise.all([answered(page, decision("reopen")), page.keyboard.press("u")]);
  await expect(opened(page, "Review example")).toBeFocused();

  // The choice is for this window: it outlasts a visit to another section, and a reload ends it.
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  await nav.getByRole("link", { name: "Projects" }).click();
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  await nav.getByRole("link", { name: "Review" }).click();
  await expect(button(page, "Reject change").locator("kbd")).toHaveText("R");
  await page.reload();
  await expect(opened(page, "Review example")).toBeVisible();
  await expect(page.locator("kbd:visible")).toHaveCount(0);
  await opened(page, "Review example").focus();
  await page.keyboard.press("r");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(page.failures, []);
});

test("Review: a decided change says who decided and shows what it changed then", { timeout: 240000 }, async (t) => {
  const { server, page } = await start(t);
  await open(page, server, "/review");
  await expect(opened(page, "Restore laptop")).toBeVisible();
  await Promise.all([answered(page, decision("accept")), button(page, "Accept change").click()]);
  await expect(opened(page, "Recovery checklist")).toBeFocused();
  await page.getByRole("link", { name: "Recent decisions", exact: true }).click();
  const change = page.getByRole("region", { name: "Selected change" });
  await expect(opened(page, "Restore laptop")).toBeVisible();
  await expect(change).toContainText("Accepted by you, just now");
  await expect(change).not.toContainText("Waiting");
  await expect(change.getByRole("region", { name: "Before compared with After" })).toContainText(
    "checksum and available space",
  );
  await expect(button(page, "Accept change")).toHaveCount(0);

  // A revert has no Undo, so it is asked about; the change it undid can still be read.
  await button(page, "Revert change").click();
  await expect(page.getByRole("dialog", { name: "Revert Restore laptop?" })).toContainText(
    "Restores the previous version of knowledge/restore-laptop in personal.",
  );
  await Promise.all([
    answered(page, decision("revert")),
    page.getByRole("dialog").getByRole("button", { name: "Revert change" }).click(),
  ]);
  await expect(change).toContainText("Reverted, just now");
  await expect(change).toContainText("checksum and available space");
  await expect(opened(page, "Restore laptop")).toBeFocused();
  assert.deepEqual(page.failures, []);
});

test("Review: side by side wraps long lines, keeps both versions in step and stays for the next change", {
  timeout: 120000,
}, async (t) => {
  const { server, page } = await start(t, { width: 1024, height: 768 });
  await open(page, server, `/review/${server.proposals.stale}`);
  await button(page, "Side by side").click();
  await expect(page).toHaveURL(/[?&]layout=side/);
  await expect(button(page, "Side by side")).toBeFocused();
  const panes = await page.locator(".sbs-pane").evaluateAll((all) =>
    all.map((pane) => ({
      cut: [...pane.querySelectorAll(".drow")].some((line) => line.scrollWidth > pane.clientWidth),
      tops: [...pane.querySelectorAll(".drow")].map((line) => Math.round(line.getBoundingClientRect().top)),
      heights: new Set([...pane.querySelectorAll(".drow")].map((line) => line.getBoundingClientRect().height)).size,
    })),
  );
  assert.equal(panes.length, 2);
  assert.deepEqual(panes[0].tops, panes[1].tops);
  assert.equal(panes[0].cut || panes[1].cut, false);
  assert.ok(panes[0].heights > 1, "a long line wraps");
  await row(page, "Recovery checklist").click();
  await expect(page).toHaveURL(/[?&]layout=side/);
});

// Refresh says it worked without moving anything, and a toast never covers the decision.
test("Review: Refresh confirms politely and keeps focus; on a phone a toast clears the decision bar", {
  timeout: 120000,
}, async (t) => {
  const { server, page } = await start(t, { width: 1280, height: 800 });
  await open(page, server, "/review");
  const refresh = page.getByRole("button", { name: /Refresh/ });
  await refresh.click();
  await expect(page.getByRole("status").filter({ hasText: "Updated just now" })).toBeAttached();
  await expect(refresh).toBeFocused();

  // A phone has the list alone, then the change alone with the decision under it.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("region", { name: "Selected change" })).toHaveCount(0);
  await row(page, "Restore laptop").click();
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText("Restore laptop");
  await expect(title).toBeFocused();
  await expect(page.getByRole("region", { name: "Suggested changes" })).toHaveCount(0);
  await Promise.all([answered(page, decision("accept")), button(page, "Accept change").click()]);
  await expect(title).toHaveText("Recovery checklist");
  await expect(title).toBeFocused();
  await expect(page.locator(".toast")).toContainText("Restore laptop accepted");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const [toast, bar] = [".toast", ".decision-bar"].map((one) =>
            document.querySelector(one)?.getBoundingClientRect(),
          );
          return !!toast?.height && !!bar?.height && toast.bottom <= bar.top + 1 && bar.bottom <= innerHeight;
        }),
      { message: "the toast ends above the bar", timeout: 10000 },
    )
    .toBe(true);
});

test("Review: a missing state database is unavailable with its reason, never an empty queue", async (t) => {
  const server = await launchFixture({
    configureFixture: async (fixture) => fs.rm(path.join(fixture.env.AKM_DATA_DIR, "state.db"), { force: true }),
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await open(page, server, "/review");
  await expect(page.getByRole("alert").filter({ hasText: "akm has not recorded anything yet." })).toBeVisible();
  await expect(page.getByText("Nothing to review.")).toHaveCount(0);
});
