// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { akm, documentEditor, go, launchFixture, open, pick } from "./support.mjs";

// The replay and the library mind map: responses in the wrong order, the three views of the map, choosing a tag, a
// library that is missing or empty, and a page that scrolls in one place only.
const tagged = (title, tags, body) =>
  `---\ntitle: ${title}\ndescription: Synthetic tagged reference\ntags: [${tags}]\n---\n# ${title}\n\n${body}\n`;

test("visualizations survive late responses, a changed library and a narrow window", {
  timeout: 240000,
}, async (t) => {
  // The fixture's assets carry only the tags the maintenance references have, so tag a few for a map with several leaves.
  const server = await launchFixture({
    metrics: true,
    similarity: true,
    configureFixture: async (fixture) => {
      const put = (file, text) => writeFile(path.join(fixture.root, "personal", file), text);
      await put(
        "knowledge/restore-laptop.md",
        tagged("Restore a laptop", "backup, recovery", "Verify the checksum before restoring a backup."),
      );
      await put("memories/backup-preference.md", tagged("Backup preference", "backup, preferences", "Keep one copy."));
      await put("knowledge/offsite-copy.md", tagged("Offsite copy", "backup, retention", "Keep a copy offsite."));
      await put("knowledge/retention-policy.md", tagged("Retention policy", "retention, recovery", "Keep for a year."));
      akm(fixture, ["index", "--full"]);
    },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const fresh = async (setup) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await setup?.(page);
    return { page, errors };
  };
  const slider = (page) => page.getByRole("slider", { name: "Playhead" });
  const toEnd = (page) =>
    slider(page).evaluate((input) => {
      input.value = input.max;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  await t.test("Replay: an earlier period's late answer does not replace the later one", async () => {
    const { page, errors } = await fresh(async (page) => {
      // The first (24 hours) answer arrives after the 7-day one, and says something the real data does not.
      await page.route("**/api/events?since=24h", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        await route.fulfill({
          json: {
            ok: true,
            data: {
              available: true,
              truncated: false,
              window: { since: new Date(Date.now() - 86_400_000).toISOString(), until: new Date().toISOString() },
              events: [
                {
                  id: 1,
                  at: new Date().toISOString(),
                  eventType: "search",
                  query: "stale period",
                  source: "user",
                  byPerson: true,
                  resultCount: 0,
                },
              ],
            },
          },
        });
      });
    });
    await open(page, server, "/activity/replay");
    await page.getByRole("combobox", { name: "Period" }).selectOption("7d");
    await expect(slider(page)).toBeVisible();
    await page.waitForTimeout(3500);
    await toEnd(page);
    const replay = page.getByRole("region", { name: "Activity replay", exact: true });
    await expect(replay).toContainText("missing restore steps");
    await expect(replay).not.toContainText("stale period");
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test("Replay: the slider's end shows the events of the window's last minute", async () => {
    // A window that is not a whole number of minutes: the range input's last step falls short of its end.
    const until = Date.parse("2026-11-11T12:00:00.000Z");
    const since = until - 7 * 86_400_000 + 1;
    const { page, errors } = await fresh((page) =>
      page.route("**/api/events?since=7d", (route) =>
        route.fulfill({
          json: {
            ok: true,
            data: {
              available: true,
              truncated: false,
              window: { since: new Date(since).toISOString(), until: new Date(until).toISOString() },
              events: [
                {
                  id: 1,
                  at: new Date(until - 30_000).toISOString(),
                  eventType: "search",
                  query: "last minute query",
                  source: "user",
                  byPerson: true,
                  resultCount: 0,
                },
              ],
            },
          },
        }),
      ),
    );
    await open(page, server, "/activity/replay");
    await page.getByRole("combobox", { name: "Period" }).selectOption("7d");
    await expect(slider(page)).toBeVisible();
    await toEnd(page);
    await expect(page.getByRole("region", { name: "Activity replay", exact: true })).toContainText("last minute query");
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test(
    "Replay: Play starts again from the beginning and moves the clock; the timeline moves the playhead",
    async () => {
      const { page, errors } = await fresh();
      await open(page, server, "/activity/replay");
      await expect(slider(page)).toBeVisible();
      const min = Number(await slider(page).getAttribute("min"));
      const max = Number(await slider(page).getAttribute("max"));
      // The replay opens at the end, so the button offers to play from the start.
      const before = Number(await slider(page).inputValue());
      await page.getByRole("combobox", { name: "Speed" }).selectOption({ label: "4×" });
      await page.getByRole("button", { name: "Play from start", exact: true }).click();
      await expect.poll(async () => Number(await slider(page).inputValue())).toBeLessThan(before);
      const first = Number(await slider(page).inputValue());
      // Play and Pause are one button, so the keyboard stays on it.
      const pause = page.getByRole("button", { name: "Pause", exact: true });
      await expect(pause).toBeFocused();
      await page.keyboard.press("Enter");
      const resume = page.getByRole("button", { name: "Play", exact: true });
      await expect(resume).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(pause).toBeFocused();
      await expect.poll(async () => Number(await slider(page).inputValue())).toBeGreaterThan(first);
      // Clicking the timeline seeks and pauses.
      const timeline = page.locator(".timeline svg");
      await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
      const box = await timeline.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
      const middle = Number(await slider(page).inputValue());
      assert.ok(Math.abs(middle - (min + max) / 2) < (max - min) * 0.05, `playhead ${middle} is not mid-window`);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await t.test("Replay: it opens at the end with full figures, and a new period reads only the events", async () => {
    const { page, errors } = await fresh();
    const requests = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/graph" || url.pathname === "/api/events") requests.push(url.pathname + url.search);
    });
    await open(page, server, "/activity/replay");
    await expect(slider(page)).toBeVisible();
    // Opens at the end of the period: the slider is on its last step (a window that is not whole minutes stops short
    // of its maximum, and scrubTime reads that step as the end) and the totals are full.
    await expect
      .poll(async () => Number(await slider(page).getAttribute("max")) - Number(await slider(page).inputValue()))
      .toBeLessThan(60_000);
    const replay = page.getByRole("region", { name: "Activity replay", exact: true });
    for (const list of ["Searches with no results", "Feedback", "Most used", "Latest events"])
      await expect(replay.getByRole("heading", { name: new RegExp(`^${list}`) })).toBeVisible();
    await expect(replay.getByRole("button", { name: /^Play/ })).toHaveAttribute(
      "title",
      /Plays the whole period in about 1 minute/,
    );
    await page.getByRole("combobox", { name: "Period" }).selectOption("7d");
    await expect(slider(page)).toBeVisible();
    await toEnd(page);
    await page.getByRole("button", { name: /^Play/ }).click();
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    assert.equal(requests.filter((r) => r.startsWith("/api/graph")).length, 1, requests.join(" "));
    assert.deepEqual(
      requests.filter((r) => r.startsWith("/api/events")),
      ["/api/events?since=24h", "/api/events?since=7d"],
    );
    // Refresh, as on the other tabs, reads the library and the period again.
    await expect(page.getByText(/^Updated \d/)).toBeVisible();
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => requests.slice(-2).sort()).toEqual(["/api/events?since=7d", "/api/graph?links=false"]);
    assert.equal(requests.length, 5, requests.join(" "));
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test(
    "Replay: reading it again leaves the playhead where it is, and a replay that plays plays on",
    async () => {
      // Each read has one more search, and ends a little later, as in an akm that is in use.
      let reads = 0;
      const { page, errors } = await fresh((page) =>
        page.route("**/api/events?since=24h", (route) => {
          const until = Date.now() + reads++ * 1000;
          const events = Array.from({ length: reads }, (_, k) => ({
            id: k + 1,
            at: new Date(until - (k + 1) * 3_600_000).toISOString(),
            eventType: "search",
            query: `search ${k + 1}`,
            source: "user",
            byPerson: true,
            resultCount: 0,
          })).reverse();
          const window = { since: new Date(until - 86_400_000).toISOString(), until: new Date(until).toISOString() };
          return route.fulfill({ json: { ok: true, data: { available: true, truncated: false, window, events } } });
        }),
      );
      await open(page, server, "/activity/replay");
      const replay = page.getByRole("region", { name: "Activity replay", exact: true });
      const again = async () => {
        const read = reads;
        await page.getByRole("button", { name: "Refresh" }).click();
        await expect(page.locator("#activity-status")).toHaveText("Replay refreshed.");
        assert.equal(reads, read + 1);
      };
      // At the end, the end is what is shown: the new search is in.
      await expect(replay).toContainText("search 1");
      await again();
      await expect(replay).toContainText("search 2");
      // Elsewhere, the playhead stays.
      const track = await page.locator(".scrub").boundingBox();
      await page.mouse.click(track.x + track.width / 2, track.y + track.height / 2);
      const at = Number(await slider(page).inputValue());
      await again();
      assert.ok(Math.abs(Number(await slider(page).inputValue()) - at) <= 60_000);
      await page.getByRole("button", { name: /^Play/ }).click();
      await again();
      await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
      const then = Number(await slider(page).inputValue());
      assert.ok(then >= at - 60_000);
      await expect.poll(async () => Number(await slider(page).inputValue())).toBeGreaterThan(then);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await t.test("Replay: a graph that is not available shows its note, not an empty map", async () => {
    const { page, errors } = await fresh((page) =>
      page.route("**/api/graph*", (route) =>
        route.fulfill({ json: { ok: true, data: { available: false, note: "Synthetic: no index here." } } }),
      ),
    );
    await open(page, server, "/activity/replay");
    await expect(page.getByText("Synthetic: no index here.")).toBeVisible();
    // Nothing to play, so no player.
    await expect(page.getByRole("button", { name: /^Play/ })).toHaveCount(0);
    await expect(slider(page)).toHaveCount(0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test("Replay: after an error there is no player, and Try again brings it", async () => {
    let fail = true;
    const { page } = await fresh((page) =>
      page.route("**/api/events*", (route) =>
        fail
          ? route.fulfill({ status: 500, json: { ok: false, error: "Synthetic: the events failed." } })
          : route.continue(),
      ),
    );
    await open(page, server, "/activity/replay");
    await expect(page.getByRole("alert")).toContainText("The replay could not load");
    await expect(page.getByRole("button", { name: /^(Play|Pause)/ })).toHaveCount(0);
    await expect(slider(page)).toHaveCount(0);
    fail = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(slider(page)).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.close();
  });

  await t.test("Replay: the period, whose events, the drawing and the playhead are in the address", async () => {
    const { page, errors } = await fresh();
    const counted = [];
    page.on("request", (request) => request.url().endsWith("/usage/page") && counted.push(request.postData()));
    await open(page, server, "/activity/replay");
    await expect(slider(page)).toBeVisible();
    counted.length = 0;
    const drawn = (name) => page.getByRole("group", { name: "Map drawing" }).getByRole("button", { name });
    await page.getByRole("combobox", { name: "Period" }).selectOption("7d");
    await page.getByRole("combobox", { name: "Events by" }).selectOption({ label: "All events" });
    await drawn("3D").click();
    const track = await page.locator(".scrub").boundingBox();
    await page.mouse.click(track.x + track.width / 4, track.y + track.height / 2);
    await expect(page).toHaveURL(/[?&]at=/);
    const at = Number(await slider(page).inputValue());
    const shown = async () => {
      await expect(page.getByRole("combobox", { name: "Period" })).toHaveValue("7d");
      await expect(page.getByRole("combobox", { name: "Events by" }).locator("option:checked")).toHaveText(
        "All events",
      );
      await expect(drawn("3D")).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => Math.abs(Number(await slider(page).inputValue()) - at)).toBeLessThan(120_000);
    };
    // A move of the playhead is not a page opened, for the usage counts.
    assert.deepEqual(counted, []);
    await page.reload();
    await shown();
    // The tab goes back to the replay as it was left, and Back undoes one choice at a time.
    await go(page, "/activity");
    await expect(slider(page)).toHaveCount(0);
    await go(page, "/activity/replay");
    await shown();
    await drawn("Tags").click();
    await expect(drawn("Tags")).toHaveAttribute("aria-pressed", "true");
    await page.goBack();
    await shown();
    // At the period's end there is no time to keep.
    await toEnd(page);
    await expect(page).not.toHaveURL(/[?&]at=/);
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test("Replay: at phone width it lists the events by day, with no player and nothing sideways", async () => {
    const { page, errors } = await fresh((page) => page.setViewportSize({ width: 390, height: 844 }));
    await open(page, server, "/activity/replay");
    const replay = page.getByRole("region", { name: "Activity replay", exact: true });
    await expect(replay.getByRole("heading", { level: 2 }).first()).toHaveText(/^(Today|Yesterday)$/);
    const search = replay.locator(".rows li", { hasText: "“missing restore steps”" }).first();
    await expect(search).toContainText(/Searched, (no|\d+) results?/);
    await expect(replay.locator(".rows a").first()).toHaveAttribute(
      "href",
      /\/library\/asset\?ref=.*&returnTo=%2Factivity%2Freplay$/,
    );
    await expect(slider(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Play/ })).toHaveCount(0);
    await expect(page.locator(".mind-map, .stage-3d")).toHaveCount(0);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(sideways <= 1, `the page scrolls ${sideways}px sideways`);
    // At 320 px the period chosen is still whole: its text fits between the select's paddings.
    await page.setViewportSize({ width: 320, height: 700 });
    const spare = await page.getByRole("combobox", { name: "Period" }).evaluate((select) => {
      const style = getComputedStyle(select);
      const ink = document.createElement("canvas").getContext("2d");
      ink.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = select.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      return room - ink.measureText(select.selectedOptions[0].text).width;
    });
    assert.ok(spare >= 0, `the period is cut by ${-spare}px`);
    assert.deepEqual(errors, []);
    await page.close();
  });

  // A library the page is given instead of the fixture's: two asset types carrying tags (some of them not subjects),
  // one link, and one of each problem.
  const day = 86_400_000;
  const ago = (days) => new Date(Date.now() - days * day).toISOString();
  const mapPayload = {
    available: true,
    note: "Synthetic library.",
    types: ["knowledge", "memory"],
    bundles: ["wiki", "notes"],
    beliefs: ["superseded"],
    use: { since: ago(90), source: "user" },
    usePolicy: { recentDays: 30, oldDays: 180 },
    kinds: ["xref"],
    nodes: {
      ref: [
        "wiki//knowledge/deploy/a",
        "wiki//knowledge/deploy/b",
        "notes//memories/deploy/c",
        "wiki//knowledge/auth/d",
        "notes//memories/auth/e",
        "notes//memories/auth/f",
        "notes//memories/misc/g",
      ],
      type: [0, 0, 1, 0, 1, 1, 1],
      bundle: [0, 0, 1, 0, 1, 1, 1],
      belief: [-1, 0, -1, -1, -1, -1, -1],
      shows: [9, 0, 2, 0, 0, 1, 0],
      lastShownAt: [ago(2), null, ago(60), null, null, ago(10), null],
      useClass: ["recent", "unread", "earlier", "new", "unread", "recent", "unread"],
      title: ["Deploy the service", null, null, null, null, null, null],
      modifiedAt: [ago(5), ago(400), ago(30), ago(20), ago(500), ago(1), ago(900)],
      positive: [1, 0, 0, 0, 0, 0, 0],
      negative: [0, 0, 0, 2, 0, 0, 0],
      // deploy, auth, rollout; skill, creating, 2026, example.com and a1b2c3d4 name no subject and are not drawn.
      tags: [[0, 2, 3, 4, 5], [0, 2, 6], [0, 7], [1], [1], [1, 3], []],
    },
    links: { from: [0, 2], to: [1, 3], kind: [0, 0] },
    tags: ["deploy", "auth", "rollout", "skill", "creating", "2026", "example.com", "a1b2c3d4"],
    duplicates: { threshold: 0.96, a: [3], b: [5], cosine: [0.98], truncated: false },
  };
  const withGraph = (page, payload = mapPayload) =>
    page.route("**/api/graph*", (route) => route.fulfill({ json: { ok: true, data: payload } }));
  const tab = (page, name) => page.getByRole("button", { name, exact: true });
  const figures = (page) => page.getByRole("complementary", { name: "Details" });
  const mapButton = (page, name) => page.locator(".mind-map").getByRole("button", { name, exact: true });
  const consoleErrors = (page, errors) =>
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  /** Elements inside `selector` that scroll on their own: more than one scroller means a page you scroll twice. */
  const innerScrollers = (page, selector) =>
    page.evaluate((root) => {
      const top = document.querySelector(root);
      return [top, ...top.querySelectorAll("*")]
        .filter((el) => {
          const style = getComputedStyle(el);
          return /auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
        })
        .map((el) => `${el.tagName.toLowerCase()}.${el.className}`);
    }, selector);

  /** The figure on each tag of the drawing and how long its bar is, in pixels. */
  const bars = (page) =>
    page.locator(".mind-map .leaf").evaluateAll((leaves) =>
      leaves.map((leaf) => ({
        figure: Number.parseInt(leaf.querySelector(".figure").textContent, 10),
        length: [...leaf.querySelectorAll(".bar")].reduce((sum, bar) => sum + bar.getBoundingClientRect().width, 0),
      })),
    );
  /** Every bar is as long as the figure beside it says: one length per asset or read, the same for all of them. */
  const barsMatch = async (page) => {
    const drawn = await bars(page);
    assert.ok(drawn.length > 0);
    const unit = Math.max(...drawn.map((b) => b.length)) / Math.max(...drawn.map((b) => b.figure));
    for (const b of drawn) assert.ok(Math.abs(b.length - b.figure * unit) < 1.5, JSON.stringify(drawn));
  };

  /** The first list beside the map: the assets a filter found, or those of the chosen tag. */
  const listed = (page) => figures(page).locator(".rows").first().locator("li");
  const sideHeading = (page) => figures(page).getByRole("heading", { level: 2 });

  await t.test(
    "Library map: each question draws its tags and offers its own filters, with what each finds",
    async () => {
      const { page, errors } = await fresh((page) => withGraph(page));
      await open(page, server, "/library/map");
      const filters = page.locator(".show-menu");
      const offered = () => filters.locator("label").allTextContents();
      // Contents: the largest tags; a filter per asset type, the unlinked, and what two bundles repeat. None is on.
      await expect(tab(page, "Contents")).toHaveAttribute("aria-pressed", "true");
      await expect(tab(page, "Contents")).toHaveAttribute("title", "What is in the library?");
      await expect(mapButton(page, "Knowledge 3")).toBeVisible();
      await expect(mapButton(page, "Memories and facts 4")).toBeVisible();
      await expect(mapButton(page, "auth 2, Memories and facts")).toBeVisible();
      await expect(mapButton(page, "rollout 2, Knowledge")).toBeVisible();
      // Tags that name no subject are not drawn.
      await expect(
        page.locator(".mind-map").getByRole("button", { name: /^(skill|creating|2026|example\.com)/ }),
      ).toHaveCount(0);
      assert.deepEqual(await offered(), [
        "Knowledge3",
        "Memories and facts4",
        "Not linked to anything3",
        "Repeated across bundles1",
      ]);
      await expect(filters.locator("label:has(input:checked)")).toHaveCount(0);
      await expect(figures(page)).toHaveCount(0);
      // A filter lists exactly what it finds, most read first, each asset a link to its page.
      await barsMatch(page);
      await pick(page, "Not linked to anything");
      await expect(sideHeading(page)).toHaveText("Not linked to anything");
      await expect(figures(page)).toContainText("3 assets");
      await expect(listed(page)).toHaveText(["FMemory in notes1 read", "EMemory in notes", "GMemory in notes"]);
      await expect(listed(page).locator("a").first()).toHaveAttribute(
        "href",
        /\/library\/asset\?ref=.*&returnTo=%2Flibrary%2Fmap%3Fshow%3Dunlinked$/,
      );
      // The drawing shows those assets too, and nothing of the rest.
      await expect(page.locator(".mind-map .root")).toContainText("3 assets");
      await expect(mapButton(page, "Memories and facts 3 assets")).toBeVisible();
      await expect(page.locator(".mind-map").getByRole("button", { name: /^Knowledge/ })).toHaveCount(0);
      // Use: the most read tags with their reads, and every asset that was read, by its title.
      await tab(page, "Use").click();
      await expect(mapButton(page, "Knowledge 9 reads")).toBeVisible();
      await expect(mapButton(page, "deploy 2 reads, Memories and facts")).toBeVisible();
      // Knowledge's auth asset was never read, so the tag is not among the most read.
      await expect(page.locator(".mind-map").getByRole("button", { name: /^auth .*, Knowledge$/ })).toHaveCount(0);
      await barsMatch(page);
      await expect(page.getByText("Reads by people and their agents in the last 90 days")).toBeVisible();
      await expect(filters.locator("label:has(input:checked)")).toHaveCount(0);
      await expect(figures(page)).toContainText("3 of 7 assets read in the last 90 days");
      await expect(listed(page)).toHaveText([
        "Deploy the serviceKnowledge in wiki9 reads",
        "CMemory in notes2 reads",
        "FMemory in notes1 read",
      ]);
      assert.deepEqual(await offered(), ["Not read, untouched 6+ months3", "Read, marked Not right0"]);
      // The one asset marked Not right is never read, so that filter finds nothing and cannot be chosen.
      await expect(filters.locator("label", { hasText: "marked Not right" }).locator("input")).toBeDisabled();
      // What to retire, the longest untouched first: the drawing counts those assets, not every read.
      await pick(page, "Not read, untouched");
      await expect(listed(page)).toHaveText([
        "GMemory in notes2 years",
        "EMemory in notes16 months",
        "BKnowledge in wiki13 months",
      ]);
      await expect(page.locator(".mind-map .root")).toContainText("3 assets");
      await expect(mapButton(page, "Knowledge 1 asset")).toBeVisible();
      await barsMatch(page);
      // Problems: every asset with one, the worst first, and only their types and tags.
      await tab(page, "Problems").click();
      await expect(sideHeading(page)).toHaveText("All problems");
      await expect(listed(page)).toHaveText([
        "BKnowledge in wikisuperseded",
        "DKnowledge in wiki2 Not right",
        "FMemory in notes98% alike",
      ]);
      await expect(mapButton(page, "Knowledge 2 assets")).toBeVisible();
      await expect(mapButton(page, "auth 1 asset, Memories and facts")).toBeVisible();
      await barsMatch(page);
      await expect(
        page.locator(".mind-map").getByRole("button", { name: /^deploy .*, Memories and facts$/ }),
      ).toHaveCount(0);
      assert.deepEqual(await offered(), [
        "Outdated, still read0",
        "Near-identical pairs1",
        "Marked Not right1",
        "Outdated, unread1",
      ]);
      await pick(page, "Near-identical pairs");
      await expect(filters.locator("label:has(input:checked)")).toHaveText("Near-identical pairs1");
      await expect(figures(page).locator(".pairs li")).toContainText("98% alike");
      await expect(figures(page).getByRole("link", { name: "Compare" })).toHaveAttribute("href", /compare=.*compare=/);
      // A second filter adds what it finds to the first; unticking the first leaves the second alone.
      await pick(page, "Outdated, unread");
      await expect(sideHeading(page)).toHaveText("Near-identical pairs or Outdated, unread");
      await pick(page, "Near-identical pairs");
      await expect(listed(page)).toHaveText(["BKnowledge in wikisuperseded"]);
      // Unticking the last filter shows every problem again.
      await pick(page, "Outdated, unread");
      await expect(sideHeading(page)).toHaveText("All problems");
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await t.test(
    "Library map: choosing a tag scopes the filters to it and draws what joins it; Escape closes it",
    async () => {
      const { page, errors } = await fresh((page) => withGraph(page));
      await open(page, server, "/library/map");
      const filters = page.locator(".show-menu");
      await mapButton(page, "auth 1, Knowledge").click();
      await expect(mapButton(page, "auth 1, Knowledge")).toHaveAttribute("aria-pressed", "true");
      await expect(sideHeading(page)).toHaveText("auth");
      await expect(figures(page)).toContainText("Tag in Knowledge · 1 asset");
      // The filters count the tag's assets only, and say so beside them.
      await expect(filters).toContainText("In auth");
      await expect(filters.locator("label", { hasText: "Knowledge" })).toHaveText("Knowledge1");
      await expect(listed(page)).toHaveText(["DKnowledge in wiki1 link"]);
      // c links to d, and d nearly duplicates f: two groups, two lines.
      await expect(page.locator(".mind-map .relations path")).toHaveCount(2);
      const joined = figures(page).locator("section", { hasText: "Linked types and tags" });
      await expect(joined).toContainText("auth · Memories and facts 1 near-identical pair");
      await expect(joined).toContainText("deploy · Memories and facts 1 link");
      // A joined group in the column is chosen in turn.
      await joined.getByRole("button", { name: "auth · Memories and facts" }).click();
      await expect(sideHeading(page)).toHaveText("auth");
      await expect(figures(page)).toContainText("Tag in Memories and facts");
      // The scope is cleared with the column's Close, or with Escape.
      await figures(page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(sideHeading(page)).toHaveCount(0);
      await mapButton(page, "auth 1, Knowledge").click();
      await page.keyboard.press("Escape");
      await expect(sideHeading(page)).toHaveCount(0);
      await expect(page.locator(".mind-map .relations path")).toHaveCount(0);
      // One bundle: the map and the filters follow it.
      await page.getByRole("combobox", { name: /^Bundle/ }).selectOption({ label: "notes" });
      await expect(page.locator(".mind-map").getByRole("button", { name: /^Knowledge/ })).toHaveCount(0);
      await expect(filters.locator("label", { hasText: "Memories and facts" })).toHaveText("Memories and facts4");
      await expect(filters.locator("label", { hasText: "Knowledge" })).toHaveCount(0);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await t.test(
    "Library map: an index with groups draws them as points, names them, and Tags draws the tags",
    async () => {
      const { page, errors } = await fresh((page) =>
        withGraph(page, {
          ...mapPayload,
          groups: {
            count: 2,
            group: [0, 0, 0, 1, 1, 1, -1],
            x: [0, 2, -2, 50, 52, 48, 0],
            y: [0, 1, -1, 0, 1, -1, 0],
            z: [0, 0, 0, 10, 10, 10, 0],
          },
        }),
      );
      consoleErrors(page, errors);
      await open(page, server, "/library/map");
      const drawing = page.getByRole("group", { name: "Drawing" });
      // The plane first: it is read faster than 3D, which is one choice away.
      await expect(drawing.getByRole("button", { name: "2D" })).toHaveAttribute("aria-pressed", "true");
      const named = figures(page).locator("section", { hasText: "Groups by meaning" });
      await expect(named.getByRole("button")).toHaveText(["deploy, rollout", "auth"]);
      await named.getByRole("button", { name: "auth" }).click();
      await expect(sideHeading(page)).toHaveText("auth");
      await expect(figures(page)).toContainText("Group by meaning");
      await figures(page).getByRole("button", { name: "Close", exact: true }).click();
      await drawing.getByRole("button", { name: "Tags" }).click();
      await expect(mapButton(page, "Knowledge 3")).toBeVisible();
      await expect(named).toHaveCount(0);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await t.test("Library map: the view is in the address, so a reload and Back return to it", async () => {
    const { page, errors } = await fresh((page) => withGraph(page));
    await open(page, server, "/library/map");
    const checked = page.locator(".show-menu label:has(input:checked)");
    const drawing = (name) => page.getByRole("group", { name: "Drawing" }).getByRole("button", { name });
    await tab(page, "Use").click();
    await pick(page, "Not read, untouched");
    await page.getByRole("combobox", { name: "Bundle" }).selectOption({ label: "wiki" });
    await page.getByRole("searchbox", { name: "Filter" }).fill("deploy");
    await expect(page).toHaveURL(/[?&]q=deploy/);
    await mapButton(page, "deploy 1 asset, Knowledge").click();
    await expect(sideHeading(page)).toHaveText("deploy");
    const shown = async () => {
      await expect(tab(page, "Use")).toHaveAttribute("aria-pressed", "true");
      await expect(checked).toHaveText([/^Not read, untouched/]);
      await expect(page.getByRole("combobox", { name: "Bundle" }).locator("option:checked")).toHaveText("wiki");
      await expect(page.getByRole("searchbox", { name: "Filter" })).toHaveValue("deploy");
      await expect(sideHeading(page)).toHaveText("deploy");
      await expect(drawing("Tags")).toHaveAttribute("aria-pressed", "true");
    };
    await shown();
    await page.reload();
    await shown();
    // Each choice is a step Back undoes; what was typed is not a step for each letter.
    await tab(page, "Problems").click();
    await expect(tab(page, "Problems")).toHaveAttribute("aria-pressed", "true");
    await page.goBack();
    await shown();
    await page.goBack();
    await expect(sideHeading(page)).toHaveText("Not read, untouched 6+ months");
    // The Map tab returns to the map as it was left.
    await page.getByRole("navigation", { name: "Library views" }).getByRole("link", { name: "Search" }).click();
    await page.getByRole("navigation", { name: "Library views" }).getByRole("link", { name: "Map" }).click();
    await expect(checked).toHaveText([/^Not read, untouched/]);
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test(
    "Library map: without embeddings the points are grouped by type, and it says what is missing",
    async () => {
      const { page, errors } = await fresh((page) => withGraph(page, { ...mapPayload, duplicates: null }));
      await open(page, server, "/library/map?drawing=2d");
      await expect(page.locator(".stage-3d canvas")).toBeVisible();
      const by = page.getByRole("combobox", { name: "Group by" });
      await expect(by.locator("option:checked")).toHaveText("By type");
      await expect(by.locator("option", { hasText: "By meaning" })).toBeDisabled();
      await expect(page.getByText("Grouping by meaning needs semantic search.")).toBeVisible();
      await expect(page.getByRole("link", { name: "Set up semantic search" })).toHaveAttribute(
        "href",
        /\/settings\/config\?section=search-settings$/,
      );
      const named = figures(page).locator("section", { hasText: "Groups by type" });
      await expect(named.getByRole("button")).toHaveText(["Memories and facts", "Knowledge"]);
      // Turned on and not in the index yet, it waits for a refresh; there is nothing left to set up.
      await page.route("**/api/bundles?*", async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.data.index.semanticSearch = { mode: "auto", status: "pending" };
        await route.fulfill({ response, json: body });
      });
      await page.reload();
      await expect(page.getByText("Grouping by meaning waits for a refresh of the index.")).toBeVisible();
      await expect(page.getByRole("link", { name: "Refresh the index" })).toHaveAttribute(
        "href",
        /\/settings\/bundles$/,
      );
      await expect(page.getByRole("link", { name: "Set up semantic search" })).toHaveCount(0);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await t.test("Library map: the wheel over the 3D map, even over a group's name, never scrolls the page", async () => {
    const { page } = await fresh((page) =>
      withGraph(page, {
        ...mapPayload,
        groups: {
          count: 2,
          group: [0, 0, 0, 1, 1, 1, -1],
          x: [0, 2, -2, 50, 52, 48, 0],
          y: [0, 1, -1, 0, 1, -1, 0],
          z: [0, 0, 0, 10, 10, 10, 0],
        },
      }),
    );
    await open(page, server, "/library/map");
    // A name clear of the tools and the key drawn over the map's corners, which are not the map: one whose middle
    // has the map's canvas under it.
    await expect(page.locator(".group-name").first()).toBeVisible();
    await page.waitForTimeout(800);
    const clear = await page.locator(".group-name").evaluateAll((names) =>
      names.findIndex((el) => {
        const box = el.getBoundingClientRect();
        return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.tagName === "CANVAS";
      }),
    );
    assert.ok(clear >= 0, "a group's name stands over the map");
    const name = page.locator(".group-name").nth(clear);
    // The map fills the window, so the page is made taller than it: a wheel that leaked would then scroll it.
    await page.addStyleTag({ content: "body { min-block-size: 200vh; }" });
    const before = await page.evaluate(() => scrollY);
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 300), "page can scroll");
    const box = await name.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), before);
    await page.close();
  });

  await t.test("Library map: finding by name or tag narrows the map and its filters, with a count", async () => {
    const { page } = await fresh((page) => withGraph(page));
    await open(page, server, "/library/map");
    await tab(page, "Use").click();
    await page.getByRole("group", { name: "Drawing" }).getByRole("button", { name: "Tags" }).click();
    const filter = page.getByRole("searchbox", { name: "Filter" });
    const retire = page.locator(".show-menu label", { hasText: /^Not read, untouched/ });
    await expect(retire).toHaveText("Not read, untouched 6+ months3");
    await filter.fill("auth");
    await expect(page.getByText("3 of 7 assets", { exact: true })).toBeVisible();
    await expect(retire).toHaveText("Not read, untouched 6+ months1");
    await expect(page.locator(".mind-map").getByRole("button", { name: /^deploy/ })).toHaveCount(0);
    await filter.fill("");
    await expect(page.getByText("3 of 7 assets", { exact: true })).toHaveCount(0);
    await expect(retire).toHaveText("Not read, untouched 6+ months3");
    await page.close();
  });

  await t.test("Library map: on the points, finding by name fades the names of groups with no match", async () => {
    const { page } = await fresh((page) =>
      withGraph(page, {
        ...mapPayload,
        groups: {
          count: 2,
          group: [0, 0, 0, 1, 1, 1, -1],
          x: [0, 2, -2, 50, 52, 48, 0],
          y: [0, 1, -1, 0, 1, -1, 0],
          z: [0, 0, 0, 10, 10, 10, 0],
        },
      }),
    );
    await open(page, server, "/library/map");
    const opacity = (label) => page.locator(".group-name", { hasText: label }).evaluate((el) => el.style.opacity);
    await expect.poll(() => opacity("auth")).toBe("1");
    await page.getByRole("searchbox", { name: "Filter" }).fill("auth");
    await expect.poll(() => opacity("deploy")).toBe("0.3");
    assert.equal(await opacity("auth"), "1");
    await page.getByRole("searchbox", { name: "Filter" }).fill("");
    await expect.poll(() => opacity("deploy")).toBe("1");
    await page.close();
  });

  await t.test("The editor: the page is what scrolls, and its lines are as long as the reader's", async () => {
    const { page } = await fresh();
    await open(page, server, `/library/asset?${new URLSearchParams({ ref: server.refs.document, view: "edit" })}`);
    const editor = documentEditor(page);
    const long = Array.from({ length: 150 }, (_, n) => `Line ${n} of a long note`).join("\n");
    await editor.paste(long);
    assert.deepEqual(await innerScrollers(page, ".document-editor"), []);
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeInViewport();
    const { width } = await editor.body.locator(".block-host").first().boundingBox();
    // As text the box is as high as its text.
    await (await editor.asText()).fill(long);
    assert.deepEqual(await innerScrollers(page, ".document-editor"), []);
    await go(page, `/library/asset?${new URLSearchParams({ ref: server.refs.document })}`);
    await page.getByRole("button", { name: "Leave and keep draft", exact: true }).click();
    assert.equal((await page.locator(".document-body .md > *").first().boundingBox()).width, width);
    await page.close();
  });

  await t.test("Library map: ?select= opens that asset's tag, and an unknown asset is named", async () => {
    const { page } = await fresh((page) => withGraph(page));
    await open(page, server, `/library/map?select=${encodeURIComponent("notes//memories/auth/e")}`);
    await expect(sideHeading(page)).toHaveText("auth");
    await expect(mapButton(page, "auth 2, Memories and facts")).toHaveAttribute("aria-pressed", "true");
    await page.goto(`${server.origin}/library/map?select=${encodeURIComponent("wiki//knowledge/missing")}`);
    await expect(page.getByText("No asset “wiki//knowledge/missing” is in the library.")).toBeVisible();
    await page.close();
  });

  await t.test("Library map: the fixture library draws its tags, with no errors and one scroller", async () => {
    const { page, errors } = await fresh();
    consoleErrors(page, errors);
    await open(page, server, "/library/map");
    // The tagged knowledge assets: recovery on the restore guide and the policy, retention on the policy and the copy note.
    await expect(mapButton(page, "recovery 2, Knowledge")).toBeVisible();
    await expect(mapButton(page, "retention 2, Knowledge")).toBeVisible();
    assert.ok((await page.locator(".mind-map").getByRole("button").count()) >= 5);
    assert.deepEqual(await innerScrollers(page, ".map-page"), []);
    for (const name of ["Use", "Problems", "Contents"]) {
      await tab(page, name).click();
      assert.deepEqual(await innerScrollers(page, ".map-page"), [], name);
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test(
    "Library map: no index, an empty library and a failed read each say so, and Retry recovers",
    async () => {
      const empty = {
        ...mapPayload,
        note: "0 assets.",
        types: [],
        bundles: [],
        beliefs: [],
        use: null,
        kinds: [],
        nodes: Object.fromEntries(Object.keys(mapPayload.nodes).map((column) => [column, []])),
        links: { from: [], to: [], kind: [] },
        tags: [],
        duplicates: null,
      };
      {
        const { page, errors } = await fresh((page) =>
          withGraph(page, { ...empty, available: false, note: "The index could not be read." }),
        );
        await open(page, server, "/library/map");
        await expect(page.getByText("The index could not be read.")).toBeVisible();
        await expect(page.getByText("Reading the library")).toHaveCount(0);
        assert.deepEqual(errors, []);
        await page.close();
      }
      {
        const { page, errors } = await fresh((page) => withGraph(page, empty));
        await open(page, server, "/library/map");
        await expect(page.getByRole("status").filter({ hasText: "No assets in All bundles." })).toBeVisible();
        for (const name of ["Use", "Problems", "Contents"]) await tab(page, name).click();
        assert.deepEqual(errors, []);
        await page.close();
      }
      {
        let fail = true;
        const { page } = await fresh((page) =>
          page.route("**/api/graph*", (route) =>
            fail
              ? route.fulfill({ status: 500, json: { ok: false, error: "Synthetic: the graph failed." } })
              : route.fulfill({ json: { ok: true, data: mapPayload } }),
          ),
        );
        await open(page, server, "/library/map");
        await expect(page.getByRole("alert")).toContainText("Synthetic: the graph failed.");
        fail = false;
        await page.getByRole("button", { name: "Try again" }).click();
        await expect(mapButton(page, "Knowledge 3")).toBeVisible();
        await expect(page.getByRole("alert")).toHaveCount(0);
        await page.close();
      }
    },
  );

  await t.test(
    "Library map: at phone width the types and their tags are a list, and a chosen one lists its assets",
    async () => {
      const { page, errors } = await fresh(async (page) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await withGraph(page);
      });
      await open(page, server, "/library/map");
      await expect(tab(page, "Problems")).toBeVisible();
      // No drawing, and none of the controls that only change one.
      await expect(page.locator(".mind-map, .stage-3d")).toHaveCount(0);
      await expect(page.getByRole("group", { name: "Drawing" })).toHaveCount(0);
      const types = page.getByRole("group", { name: "What is in the library?" });
      await expect(types.getByRole("button", { name: "Knowledge 3" })).toBeVisible();
      await types.getByRole("button", { name: "auth 2" }).click();
      await expect(sideHeading(page)).toHaveText("auth");
      await expect(listed(page)).toHaveCount(2);
      await figures(page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(types).toBeVisible();
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(sideways <= 1, `the page scrolls ${sideways}px sideways`);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  await t.test("Library map: its text is never under 12 px; without the room it is the phone's list", async () => {
    const { page, errors } = await fresh();
    await open(page, server, "/library/map");
    const types = page.getByRole("group", { name: /^What is in the library/ });
    for (const width of [1920, 1440, 1280, 1024, 900, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(types.getByRole("button", { name: /^Knowledge \d/ })).toBeVisible();
      // The page measures its new width in the frame after the window has it.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      // The smallest text of the drawing, in pixels on the screen; the list's is the page's own.
      const smallest = await page.locator(".map-stage").evaluate((stage) => {
        const drawing = stage.querySelector(".mind-map");
        if (!drawing) return 12;
        const scale = drawing.getScreenCTM().a;
        return Math.min(
          ...[...drawing.querySelectorAll("text")].map(
            (el) => scale * Number.parseFloat(getComputedStyle(el).fontSize),
          ),
        );
      });
      assert.ok(smallest >= 11.99, `${smallest}px at ${width}`);
    }
    // Text twice as large, a reader's own setting: with the room the whole drawing grows, so no name leaves its box.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    for (const [width, drawn] of [
      [1440, 0],
      [3400, 1],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator(".mind-map")).toHaveCount(drawn);
      await expect(types.getByRole("button", { name: /^Knowledge \d/ })).toBeVisible();
    }
    const outside = await page.locator(".mind-map .branch").evaluateAll((types) =>
      types
        .filter((type) => {
          const [text, box] = ["text", ".box"].map((part) => type.querySelector(part).getBoundingClientRect());
          return text.left < box.left || text.right > box.right || text.top < box.top || text.bottom > box.bottom;
        })
        .map((type) => type.getAttribute("aria-label")),
    );
    assert.deepEqual(outside, []);
    await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
    await page.setViewportSize({ width: 768, height: 900 });
    // At 768 it is the list, and choosing a tag there lists its assets.
    await expect(page.locator(".mind-map")).toHaveCount(0);
    await types
      .getByRole("button", { name: /^recovery \d/ })
      .first()
      .click();
    await expect(sideHeading(page)).toHaveText("recovery");
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test("Library map: a type with the keyboard's focus shows it", async () => {
    const { page } = await fresh((page) => withGraph(page));
    await open(page, server, "/library/map");
    const type = mapButton(page, "Knowledge 3");
    const ring = type.locator(".ring");
    await expect(ring).toBeHidden();
    await page.getByRole("group", { name: "Drawing" }).getByRole("button").last().focus();
    for (let n = 0; n < 12 && !(await type.evaluate((el) => el === document.activeElement)); n++)
      await page.keyboard.press("Tab");
    await expect(type).toBeFocused();
    await expect(ring).toBeVisible();
    // The ring is the one every control has: its width, and its colour, which is not the type's own.
    const line = await ring.evaluate((el) => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--link)";
      const style = getComputedStyle(el);
      return { width: style.strokeWidth, same: style.stroke === getComputedStyle(probe).color };
    });
    assert.deepEqual(line, { width: "2px", same: true });
    await page.close();
  });

  // The replay's mind map counts the events on the assets the period touched: reads on e, f and a, and a search that
  // hit a (part of its search, not an event of its own).
  await t.test("Replay: the map counts events on each type and tag up to the playhead", async () => {
    const hours = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
    const { page, errors } = await fresh(async (page) => {
      await withGraph(page);
      await page.route("**/api/events?since=24h", (route) =>
        route.fulfill({
          json: {
            ok: true,
            data: {
              available: true,
              truncated: false,
              window: { since: hours(24), until: hours(0) },
              events: [
                {
                  id: 1,
                  at: hours(3),
                  eventType: "show",
                  ref: "notes//memories/auth/e",
                  source: "user",
                  byPerson: true,
                },
                {
                  id: 2,
                  at: hours(2),
                  eventType: "show",
                  ref: "notes//memories/auth/f",
                  source: "user",
                  byPerson: true,
                },
                {
                  id: 3,
                  at: hours(1.5),
                  eventType: "search",
                  ref: "wiki//knowledge/deploy/a",
                  query: "ship",
                  source: "user",
                  byPerson: true,
                },
                {
                  id: 4,
                  at: hours(1),
                  eventType: "show",
                  ref: "wiki//knowledge/deploy/a",
                  source: "user",
                  byPerson: true,
                },
              ],
            },
          },
        }),
      );
    });
    consoleErrors(page, errors);
    await open(page, server, "/activity/replay");
    const replay = page.getByRole("region", { name: "Activity replay", exact: true });
    await expect(mapButton(page, "auth 2 events, Memories and facts")).toBeVisible();
    await expect(mapButton(page, "deploy 1 event, Knowledge")).toBeVisible();
    await expect(replay.locator(".root")).toContainText("3 events");
    // An asset goes by its title, with what the event was and what the asset is under it.
    const latest = replay.locator("section", { hasText: "Latest events" });
    await expect(latest.locator("li", { hasText: "Deploy the service" })).toContainText("Read · Knowledge in wiki");
    await mapButton(page, "auth 2 events, Memories and facts").click();
    await expect(mapButton(page, "auth 2 events, Memories and facts")).toHaveAttribute("aria-pressed", "true");
    // At the start of the period nothing has happened yet.
    await slider(page).evaluate((input) => {
      input.value = input.min;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // A type or tag is drawn once it has had an event, and not before.
    await expect(page.locator(".mind-map").getByRole("button", { name: /^auth .*, Memories and facts$/ })).toHaveCount(
      0,
    );
    await expect(replay.locator(".root")).not.toContainText("3 events");
    assert.deepEqual(errors, []);
    await page.close();
  });

  await t.test("Replay: the fixture's events draw with no console errors and one scroller", async () => {
    const { page, errors } = await fresh();
    consoleErrors(page, errors);
    await open(page, server, "/activity/replay");
    await expect(slider(page)).toBeVisible();
    await expect(mapButton(page, "recovery 2 events, Knowledge")).toBeVisible();
    // Each kind of event has one name and one colour, in the key of the timeline and in the lists.
    const colour = (mark) => mark.evaluate((el) => getComputedStyle(el).backgroundColor);
    const key = page.locator(".timeline .key li");
    const replay = page.getByRole("region", { name: "Activity replay", exact: true });
    for (const [kind, event] of [
      ["Reads", "Read ·"],
      ["Searches", /Searched, \d/],
      ["Helpful", "Marked Helpful"],
      ["Not right", "Marked Not right"],
    ]) {
      const swatch = key.filter({ hasText: new RegExp(`^\\s*${kind}$`) }).locator(".swatch");
      for (const dot of await replay.locator(".event", { hasText: event }).locator(".dot").all())
        assert.equal(await colour(dot), await colour(swatch), kind);
    }
    // A tag's bar counts every kind of event together, so it has the colour of none.
    const kinds = await key
      .locator(".swatch")
      .evaluateAll((all) => all.map((el) => getComputedStyle(el).backgroundColor));
    const bar = await page
      .locator(".mind-map .bar")
      .first()
      .evaluate((el) => getComputedStyle(el).fill);
    assert.ok(!kinds.includes(bar), `the tags' bars are ${bar}, the colour of a kind of event`);
    assert.deepEqual(await innerScrollers(page, ".replay"), []);
    await page.getByRole("combobox", { name: "Period" }).selectOption("7d");
    await expect(slider(page)).toBeVisible();
    assert.deepEqual(await innerScrollers(page, ".replay"), []);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
