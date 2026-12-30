// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { launchFixture, projectsAndConnections, tabStops } from "./support.mjs";

// Visual judgement still needs screenshots. These checks prevent specific
// regressions: noisy control chrome, font-glyph icons, and an oversized shell.
test("desktop chrome and action groups share one readable control language", { timeout: 120000 }, async (t) => {
  const app = await launchFixture({ proposals: true, metrics: true, git: true });
  t.after(() => app.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 620 } });
  await page.goto(app.url);
  await expect(page.locator(".attention")).toBeVisible();
  const routes = [
    ["/", ".attention"],
    ["/library/search", ".library-hit-content"],
    [`/library/search?ref=${encodeURIComponent(app.refs.document)}`, ".markdown"],
    [`/library/edit?ref=${encodeURIComponent(app.refs.document)}`, ".markdown-editor"],
    [`/review/${app.proposals.fresh}`, ".review-pane .document"],
    [`/review/${app.proposals.stale}`, ".change-preview"],
    ["/settings/config", "#library-settings"],
  ];
  for (const [route, ready] of routes) {
    await page.goto(`${app.origin}${route}`);
    await expect(page.locator(ready).first()).toBeVisible();
    const result = await page.evaluate(() => {
      const visible = (e) => Boolean(e.getClientRects().length) && !e.closest("[hidden]");
      const groups = [...document.querySelectorAll(".btn-row, .editor-tabs, .decision-row .btn-row")].filter(visible);
      const controls = [...document.querySelectorAll("button, a.btn")].filter(visible);
      return {
        sidebarWidth: document.querySelector(".sidebar").getBoundingClientRect().width,
        groupedHeights: groups
          .map((group) =>
            [...group.querySelectorAll(":scope > button, :scope > a.btn")]
              .filter(visible)
              .map((e) => ({ label: e.textContent.trim(), height: e.getBoundingClientRect().height })),
          )
          .filter((group) => group.length > 1),
        heavyBorders: controls
          .filter((e) => Number.parseFloat(getComputedStyle(e).borderTopWidth) > 1)
          .map((e) => e.textContent.trim()),
        glyphControls: controls
          .filter((e) => /^[\s←→↔⌄›▾▸×✕⋮]+$/.test(e.textContent) && !e.querySelector("svg"))
          .map((e) => e.textContent.trim()),
        crampedIcons: controls
          .filter(
            (e) =>
              e.querySelector(":scope > svg") &&
              e.textContent.trim() &&
              !(Number.parseFloat(getComputedStyle(e).columnGap) >= 6),
          )
          .map((e) => e.textContent.trim()),
        labels: [...document.querySelectorAll(".field-label")]
          .filter(visible)
          .map((e) => ({ transform: getComputedStyle(e).textTransform, font: getComputedStyle(e).fontFamily })),
      };
    });
    assert.ok(
      result.sidebarWidth <= 80,
      `${route}: the sections must leave the page its room at the native minimum width`,
    );
    assert.deepEqual(result.heavyBorders, [], `${route}: controls must not return to heavy double-width frames`);
    assert.deepEqual(result.glyphControls, [], `${route}: use the shared SVG icon vocabulary, not glyph-only controls`);
    assert.deepEqual(result.crampedIcons, [], `${route}: icons need consistent separation from action labels`);
    for (const group of result.groupedHeights)
      assert.ok(
        Math.max(...group.map((e) => e.height)) - Math.min(...group.map((e) => e.height)) <= 1,
        `${route}: action group heights differ: ${JSON.stringify(group)}`,
      );
    for (const label of result.labels) {
      assert.notEqual(label.transform, "uppercase");
      assert.ok(!/mono/i.test(label.font));
    }
  }
});

// One row design: the words of every list and table start where the page's title does, the fill under the pointer
// passes them by the same space on both sides, and what opens an item looks the same on every page.
test("every list draws its rows alike", { timeout: 120000 }, async (t) => {
  const app = await launchFixture({
    proposals: true,
    metrics: true,
    git: true,
    configureFixture: projectsAndConnections,
  });
  t.after(() => app.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const misses = [{ query: "restore a phone", count: 2, lastAt: new Date().toISOString() }];
  await page.route("**/api/search/misses?*", (route) =>
    route.fulfill({ json: { ok: true, data: { available: true, searches: 9, foundNothing: 2, misses } } }),
  );
  await page.goto(app.url);
  await expect(page.locator(".attention")).toBeVisible();
  for (const [route, row] of [
    ["/", ".changes > li"],
    ["/library/search", ".search-result"],
    ["/library/search?tab=misses", "tbody > tr"],
    ["/projects", "tbody > tr"],
    ["/activity/runs", "tbody > tr"],
    ["/activity/insights", "[data-opens] tbody > tr"],
    ["/settings/bundles", "tbody > tr"],
    ["/settings/connections", "tbody > tr"],
  ])
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${app.origin}${route}`);
      const first = page.locator(`main ${row}`).first();
      await expect(first, route).toBeVisible();
      await first.hover();
      const drawn = await first.evaluate((e) => {
        const link = getComputedStyle(e.querySelector("a[href]"));
        // The list of Insights stands in a column of its own, under a heading of its own.
        const title = (e.closest("[data-opens]") ?? document.querySelector("main h1")).getBoundingClientRect();
        const words = document.createRange();
        words.selectNodeContents(e.querySelector("a[href]"));
        return {
          from: Math.round(words.getBoundingClientRect().left - title.left),
          title: `${link.fontSize} ${link.fontWeight}`,
          accent: link.color !== getComputedStyle(document.body).color,
          fill: getComputedStyle(e).boxShadow.match(/-?\d+px 0px 0px 0px/g),
          sideways: document.documentElement.scrollWidth - innerWidth,
        };
      });
      assert.deepEqual(
        drawn,
        { from: 0, title: "14px 500", accent: false, fill: ["-12px 0px 0px 0px", "12px 0px 0px 0px"], sideways: 0 },
        `${route} at ${width}`,
      );
    }
});

// Phone controls are as high as a thumb needs, a row that goes on past the edge shows that it does, and words end on the margin.
test("shared parts keep their size and their edges at every width", { timeout: 120000 }, async (t) => {
  const app = await launchFixture({ metrics: true, git: true, configureFixture: projectsAndConnections });
  t.after(() => app.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(app.url);
  await expect(page.locator(".attention, #home-clear-title")).toBeVisible();
  const go = async (route, ready) => {
    await page.goto(`${app.origin}${route}`);
    await expect(page.locator(ready).first(), route).toBeVisible();
  };
  for (const [route, ready] of [
    ["/activity/runs", "tbody tr"],
    ["/activity/insights", "main select"],
    ["/activity/history", "main select"],
    ["/library/search", ".search-result"],
    ["/library/map", ".map-tools select"],
    ["/library/files?bundle=personal&path=knowledge", "main table tbody tr"],
  ]) {
    await go(route, ready);
    const low = await page
      .locator("main")
      .evaluate((main) =>
        [
          ...main.querySelectorAll(
            "button, .btn, summary, select, input:not([type=checkbox], [type=radio], [type=range])",
          ),
        ]
          .filter(
            (e) => e.getClientRects().length && e.getBoundingClientRect().height < (e.closest(".segmented") ? 42 : 44),
          )
          .map((e) => `${e.ariaLabel || e.textContent.trim() || e.tagName}: ${e.getBoundingClientRect().height}`),
      );
    assert.deepEqual(low, [], `controls lower than 44px on ${route}`);
  }

  // A narrow phone cannot hold five tabs.
  await page.setViewportSize({ width: 320, height: 700 });
  await go("/activity/runs", "tbody tr");
  const tabs = page.getByRole("navigation", { name: "Activity views" });
  await expect(tabs).toHaveClass(/more-after/);
  await tabs.evaluate((e) => e.scrollTo(e.scrollWidth, 0));
  await expect(tabs).toHaveClass(/more-before/);
  await expect(tabs, "the last one is whole").not.toHaveClass(/more-after/);
  await go("/settings/config", "main .check-label:visible");
  const [box, label] = await page.locator("main .check-label:visible").evaluate((e) => {
    const words = document.createRange();
    words.selectNode(e.lastChild);
    return [e.querySelector("input"), words].map((part) => part.getBoundingClientRect().toJSON());
  });
  assert.ok(label.left > box.right && label.top < box.bottom, "a label that wraps stays beside its box");

  // The save bar casts a shadow on what scrolls under it, and none over an empty page.
  await page.setViewportSize({ width: 1440, height: 400 });
  await go("/projects?add", ".sticky-footer");
  const shadow = () => page.locator(".sticky-footer").evaluate((e) => getComputedStyle(e, "::before").boxShadow);
  await expect.poll(shadow).not.toBe("none");
  await page.setViewportSize({ width: 1440, height: 2400 });
  await expect.poll(shadow).toBe("none");

  for (const [route, name] of [
    ["/activity/runs", "Refresh"],
    ["/library/search", "Searches with no results"],
  ]) {
    await go(route, "main .btn-quiet");
    const ends = await page
      .locator("main .btn-quiet")
      .filter({ hasText: name })
      .first()
      .evaluate((e) => {
        const words = document.createRange();
        words.selectNodeContents(e);
        return words.getBoundingClientRect().right - (innerWidth - 32);
      });
    assert.ok(Math.abs(ends) <= 1, `${name} on ${route} ends ${-ends}px from the edge`);
  }
});

// One way to end a form: what leaves it as it was, then the main action, at the form's right edge. What is missing is said at its field when
// the form is sent, and never by a main button that is off without a word.
test("every form ends alike and says at the field what is missing", { timeout: 120000 }, async (t) => {
  const app = await launchFixture({ git: true });
  t.after(() => app.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // Colours are read right after a click, so none may be on its way.
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  await page.goto(app.url);
  await expect(page.locator(".attention, #home-clear-title")).toBeVisible();
  const asset = `/library/search?ref=${encodeURIComponent(app.refs.document)}`;
  const press = (name) => page.getByRole("button", { name, exact: true }).click();
  const forms = [
    ["Add project", "/projects?add", ["Enter a name."]],
    ["Add bundle", "/settings/bundles?add", ["Enter a location."]],
    ["Create secret", "/library/new-sensitive?kind=secret&bundle=personal", ["Enter a name."]],
    ["Save setting", "/settings/config?section=advanced-settings", ["Enter a key.", "Enter a value."]],
    [
      "Make correction",
      asset,
      ["Enter the text to replace.", "Enter the new text.", "Say what is wrong.", "Say where it comes from."],
      () => page.getByRole("link", { name: "Correct a mistake" }).click(),
    ],
    ["Send feedback", asset, [], () => press("Not right")],
    ["Apply filters", "/library/search", [], () => page.locator(".search-filters > summary").click()],
    [
      "Save changes",
      "/settings/bundles?manage=personal",
      ["Enter a name."],
      () => page.getByLabel("Name", { exact: true }).fill(""),
    ],
    ["Create asset", "/library/files?bundle=personal&path=knowledge", ["Enter a name."], () => press("Create asset")],
    ["Create folder", "/library/files?bundle=personal&path=knowledge", ["Enter a name."], () => press("New folder")],
  ];
  for (const [action, route, missing, open] of forms) {
    await page.goto(`${app.origin}${route}`);
    await open?.();
    const main = page.locator("form .btn-row").getByRole("button", { name: action, exact: true });
    await expect(main, route).toBeEnabled();
    const end = () =>
      main.evaluate((e) => {
        const row = e.closest(".btn-row");
        const form = e.closest(".filter-panel") ?? e.form;
        const edge = form.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(form).paddingRight);
        return {
          last: row.lastElementChild === e,
          gap: Math.abs(Math.round(edge - e.getBoundingClientRect().right)) <= 1,
          before: e.previousElementSibling?.textContent.trim() ?? "Cancel",
          filled: [...document.querySelectorAll("main form :is(button, .btn), dialog[open] :is(button, .btn)")]
            .filter(
              (b) =>
                b.getClientRects().length &&
                getComputedStyle(b).backgroundColor === getComputedStyle(e).backgroundColor,
            )
            .map((b) => b.textContent.trim()),
        };
      });
    // A page that is its own form has nowhere to go back to: it takes the changes back.
    const before = action === "Save changes" ? "Discard changes" : "Cancel";
    const alike = { last: true, gap: true, before, filled: [action] };
    await expect.poll(end, `${route}: ${action}`).toEqual(alike);
    if (!missing.length) continue;
    await main.click();
    await expect(page.locator(".field > .field-error"), route).toHaveText(missing);
    assert.equal(
      await page.evaluate(() => document.activeElement.getAttribute("aria-invalid")),
      "true",
      `${route}: the keyboard is at the first field that needs an answer`,
    );
  }
});

// A knowledge document with a long title and an unbreakable token, for the headers that must wrap it.
const longName = "a-very-long-knowledge-file-name-that-keeps-going-for-breadcrumb-and-title-truncation-checks";
async function longDocument(fixture) {
  await writeFile(
    path.join(fixture.root, `personal/knowledge/${longName}.md`),
    `---\ntitle: Long reference with a wide table, long code and an unbreakable identifier ${"Z".repeat(40)}\ndescription: Synthetic long title\n---\n# Long reference\n\nBody.\n`,
  );
  // A file that is not an asset and a protected one, for the two plain file views.
  await writeFile(path.join(fixture.root, "personal/knowledge/plain-note.txt"), "A plain note.\n");
  await mkdir(path.join(fixture.root, "personal/env"), { recursive: true });
  await writeFile(
    path.join(fixture.root, "personal/env/example.env"),
    'EXAMPLE_KEY="synthetic-key-not-a-credential"\n',
  );
  execFileSync(process.execPath, [fixture.launcher, "index", "--full", "--format=json", "-q"], {
    env: fixture.env,
    stdio: "pipe",
  });
}

// The native window's minimum is 900×620; its content area is 593px tall on Linux. Short laptop browsers are shorter
// still. These are the sizes where the workspace pages, the review pane, the filter panel and the asset menu broke.
test("workspace pages, panels and menus fit the shortest windows", { timeout: 180000 }, async (t) => {
  const app = await launchFixture({ proposals: true, configureFixture: longDocument });
  t.after(() => app.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 900, height: 593 } });
  await page.goto(app.url);
  await expect(page.locator(".attention, #home-clear-title")).toBeVisible();
  const open = async (route, ready) => {
    await page.goto(`${app.origin}${route}`);
    await expect(page.locator(ready).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
  };
  const longRef = encodeURIComponent(`personal//knowledge/${longName}`);

  // The page must not scroll while its panes do: one scroll owner at the native minimum (and below). Files is ready
  // when its rows are.
  for (const [route, ready] of [
    ["/library/files?bundle=personal&path=knowledge", ".folder-table tbody tr"],
    [`/library/edit?ref=${longRef}`, ".markdown-editor"],
    [`/review/${app.proposals.fresh}`, ".review-pane .document"],
    [`/review/${app.proposals.stale}`, ".change-preview"],
  ]) {
    await open(route, ready);
    const geometry = await page.evaluate(() => ({
      pageHeight: document.documentElement.scrollHeight,
      viewport: innerHeight,
    }));
    assert.ok(
      geometry.pageHeight <= geometry.viewport,
      `${route}: the workspace shell must fit a ${geometry.viewport}px window exactly, not scroll the page (${geometry.pageHeight}px)`,
    );
  }

  // The inline diff wraps a proposal's prose inside its box instead of running sideways.
  await open(`/review/${app.proposals.stale}`, ".dcol.inline");
  const inline = await page
    .locator(".dcol.inline")
    .evaluate((e) => ({ scrollWidth: e.scrollWidth, clientWidth: e.clientWidth }));
  assert.ok(
    inline.scrollWidth <= inline.clientWidth + 1,
    `the inline diff must wrap long lines, not scroll sideways: ${JSON.stringify(inline)}`,
  );

  // A new asset is read as the document it will be, and its text is one choice away.
  await open(`/review/${app.proposals.fresh}`, ".review-pane .document");
  await expect(page.locator(".dcol")).toHaveCount(0);
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await expect(page.locator(".review-pane pre")).toContainText("---");

  // Short and wide (a laptop browser, the native minimum): what the change does, its decision, and the start of the
  // change are readable without scrolling.
  for (const viewport of [
    { width: 900, height: 593 },
    { width: 1280, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await open(`/review/${app.proposals.stale}`, ".dcol.inline");
    const { visibleRows, factsVisible } = await page.evaluate(() => {
      const inside = (box) => (el) => {
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.top >= box.top && r.bottom <= box.bottom;
      };
      const pane = document.querySelector(".review-scroll").getBoundingClientRect();
      return {
        visibleRows: [...document.querySelectorAll(".dcol .drow")].filter(inside(pane)).length,
        factsVisible: [
          ...document.querySelectorAll(".review-pane .page-header .facts, .review-pane .page-header button"),
        ].filter(inside({ top: 0, bottom: innerHeight })).length,
      };
    });
    assert.equal(
      factsVisible,
      3,
      `${viewport.width}×${viewport.height}: the facts, Reject and Accept must be visible without scrolling`,
    );
    assert.ok(
      visibleRows >= 3,
      `${viewport.width}×${viewport.height}: at least three diff rows must be visible without scrolling, saw ${visibleRows}`,
    );
  }
  await page.setViewportSize({ width: 900, height: 593 });

  // The filter panel's footer is reachable without scrolling the page at the native minimum.
  await open("/library/search", ".library-hit-content");
  await page.locator(".search-filters > summary").click();
  const apply = await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .evaluate((e) => ({ bottom: Math.round(e.getBoundingClientRect().bottom), viewport: innerHeight }));
  assert.ok(apply.bottom <= apply.viewport, `Apply filters must be inside the window: ${JSON.stringify(apply)}`);

  // A long title wraps inside the editor pane; the return link keeps one line and stays in view.
  for (const viewport of [
    { width: 900, height: 593 },
    { width: 1024, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await open(`/library/edit?ref=${longRef}`, ".markdown-editor");
    const header = await page.evaluate(() => {
      const pane = document.querySelector(".files-content");
      const link = document.querySelector(".files-content .page-header .actions a");
      const words = document.createRange();
      words.selectNodeContents(link.lastChild);
      return {
        sideways: pane.scrollWidth - pane.clientWidth,
        linkRight: Math.round(link.getBoundingClientRect().right),
        linkLines: new Set([...words.getClientRects()].map((line) => Math.round(line.top))).size,
        viewport: innerWidth,
      };
    });
    assert.ok(
      header.sideways <= 0,
      `${viewport.width}: the editor pane must not scroll sideways (${header.sideways}px)`,
    );
    assert.ok(
      header.linkRight <= header.viewport,
      `${viewport.width}: Cancel must be on screen: ${JSON.stringify(header)}`,
    );
    assert.ok(header.linkLines <= 1, `${viewport.width}: Cancel must stay on one line: ${JSON.stringify(header)}`);
  }
  await page.setViewportSize({ width: 900, height: 593 });

  // What can be done with an asset is one line of buttons at the native minimum window, each with a name and a tooltip.
  await open(`/library/search?ref=${encodeURIComponent(app.refs.document)}`, ".markdown");
  const tools = await page
    .locator(".page-header .tools > :is(a, button)")
    .evaluateAll((all) =>
      all.map((e) => ({ top: Math.round(e.getBoundingClientRect().top), title: e.title, name: e.ariaLabel })),
    );
  assert.equal(tools.length, 5);
  assert.equal(new Set(tools.map(({ top }) => top)).size, 1, JSON.stringify(tools));
  assert.ok(
    tools.every(({ title, name }) => title && name),
    JSON.stringify(tools),
  );
});

// The same window, with the keyboard only. Focus follows the order things are read in, an overlay does not stay open
// over the control that took focus from it and hands focus back when it is dismissed, changing the view does not drop
// focus on the page, and the automated accessibility rules pass where the usability suite does not run them.
test("keyboard order, focus hand-back and names at the shortest windows", { timeout: 240000 }, async (t) => {
  const app = await launchFixture({ proposals: true, metrics: true, configureFixture: longDocument });
  t.after(() => app.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 900, height: 593 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(app.url);
  await expect(page.locator(".attention")).toBeVisible();
  const open = async (route, ready) => {
    await page.goto(`${app.origin}${route}`);
    await expect(page.locator(ready).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
  };
  const longRef = encodeURIComponent(`personal//knowledge/${longName}`);
  const out = (stops, key) => stops.filter((stop) => stop[key]).map((stop) => `${stop.name}: ${stop[key]}`);

  // Review: Tab never moves up, or left on the same row, from the control before; and no focus ring is cut.
  await open(`/review/${app.proposals.stale}`, ".dcol.inline");
  await expect(page.locator(".review-pane").getByRole("button", { name: "Accept change", exact: true })).toBeVisible();
  const proposal = await tabStops(page, ".review-pane");
  assert.ok(proposal.length >= 4, `the proposal pane has its controls in the tab order (${proposal.length})`);
  assert.deepEqual(out(proposal, "moved"), [], "Review, short window: focus order is reading order in the proposal");
  assert.deepEqual(out(proposal, "clipped"), [], "Review, short window: no focus ring is cut in the proposal");
  // The diff is announced once: one named region around it, whichever layout it is in.
  const diffRegions = () =>
    page.evaluate(() => {
      const named = '[role="region"], section[aria-label], section[aria-labelledby]';
      let count = 0;
      for (
        let node = document.querySelector(".review-scroll :is(.dcol, .sbs)");
        node && !node.matches(".review-scroll");
      ) {
        if (node.matches(named)) count++;
        node = node.parentElement;
      }
      return count;
    });
  assert.equal(await diffRegions(), 1, "the inline diff is in one named region");
  await open(`/review/${app.proposals.stale}`, ".dcol.inline");
  await page.getByRole("button", { name: "Side by side", exact: true }).click();
  await expect(page.locator(".sbs")).toBeVisible();
  assert.equal(await diffRegions(), 1, "the side-by-side diff is in one named region");
  await open("/review", ".review-item");
  const heading = await tabStops(page, ".page-header");
  assert.ok(heading.length >= 3, `the Review heading has its controls in the tab order (${heading.length})`);
  assert.deepEqual(out(heading, "moved"), [], "Review: focus order is reading order across the heading row");
  const queue = await tabStops(page, ".review-list");
  assert.deepEqual(out(queue, "clipped"), [], "Review: no focus ring is cut in the queue");
  // Opening a proposal with the keyboard puts focus on it: here the queue it was opened from is no longer shown.
  await page.locator(".review-item").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".review-pane h1")).toBeFocused();

  // The filter panel: a named group; Escape and Apply hand focus back to Filters; tabbing out of it closes it.
  await open("/library/search", ".library-hit-content");
  const filters = page.locator(".search-filters > summary");
  const filterPanel = page.locator(".search-filters");
  const openFilters = async () => {
    if ((await filterPanel.getAttribute("open")) !== null) await page.keyboard.press("Escape");
    await filters.focus();
    await page.keyboard.press("Enter");
  };
  await openFilters();
  await expect(page.getByRole("group", { name: "Filters", exact: true })).toBeVisible();
  const unlabelled = await page.evaluate(
    () =>
      [...document.querySelectorAll(".filter-panel :is(select, input)")].filter(
        (field) => !field.labels?.length || ![...field.labels].some((label) => label.textContent.trim()),
      ).length,
  );
  assert.equal(unlabelled, 0, "every filter field has a visible label");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect(filters).toBeFocused();
  await expect(filterPanel).not.toHaveAttribute("open", "");
  await openFilters();
  await page.getByRole("button", { name: "Apply filters", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(filterPanel, "tabbing out of the filter panel closes it").not.toHaveAttribute("open", "");
  await openFilters();
  await page.locator(".library-filters select").first().selectOption("personal");
  await page.getByRole("button", { name: "Apply filters", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(filters, "Apply filters hands focus back to Filters").toBeFocused();
  await expect(filters).toContainText("(1)");
  await openFilters();
  await page.getByRole("link", { name: "Clear filters", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => !url.search);
  await expect(filters).not.toContainText("(1)");
  await expect(filters, "Clear filters hands focus back to Filters").toBeFocused();

  // The theme menu: Escape hands focus back to its button; tabbing out of it closes it.
  const more = page.getByRole("button", { name: /^Appearance/ });
  const menu = page.locator("#appearance");
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await menu.locator("button").last().focus();
  await page.keyboard.press("Tab");
  await expect(menu, "tabbing out of the menu closes it").toBeHidden();

  // A view change keeps focus on the tab that made it; a section link shows the section it moves focus to.
  await open("/activity/health", "#attention-title");
  const tabs = await tabStops(page, ".tabs");
  assert.deepEqual(out(tabs, "clipped"), [], "Activity: no focus ring is cut on the view tabs");
  const runs = page.locator(".tabs a", { hasText: "Runs" });
  await runs.focus();
  await page.keyboard.press("Enter");
  await expect(runs).toHaveAttribute("aria-current", "page");
  await expect(runs, "a view tab keeps focus when it is followed").toBeFocused();
  // Refresh is disabled while it loads, which drops focus: it has focus again when the page is back.
  await open("/activity/health", "#attention-title");
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await refresh.focus();
  const reloaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/health");
  await page.keyboard.press("Enter");
  await reloaded;
  await expect(refresh).toBeEnabled();
  await expect(refresh, "Refresh has focus again once the page is back").toBeFocused();
  // A link can name one check: the group that holds it opens, and the check is on screen with the focus.
  await open("/activity/health?check=state-db-schema", "#attention-title");
  const named = page.locator("#health-check-state-db-schema");
  await expect(named).toBeFocused();
  await expect(named, "the check a link names is on screen").toBeInViewport();

  // Every page has one h1, here where the section's own heading is not shown: a document, a file or the editor open in
  // Files, the reader, and a proposal in this short window.
  const files = "/library/files?bundle=personal&path=";
  const opened = encodeURIComponent(app.refs.document);
  for (const [state, route, ready] of [
    ["reader", `/library/search?ref=${opened}`, ".markdown"],
    ["document in Files", `${files}knowledge&file=knowledge%2Frestore-laptop.md&ref=${opened}&open=1`, ".markdown"],
    ["plain file in Files", `${files}knowledge&file=knowledge%2Fplain-note.txt&open=1`, "pre.code"],
    ["protected file in Files", `${files}env&file=env%2Fexample.env&open=1`, ".sensitive-reader header"],
    ["new protected file", "/library/new-sensitive?kind=env&bundle=personal", ".sensitive-editor form"],
    ["editor", `/library/edit?ref=${longRef}`, ".markdown-editor"],
    ["folder in Files", `${files}knowledge`, ".folder-table tbody tr"],
    ["proposal", `/review/${app.proposals.stale}`, ".change-preview"],
  ]) {
    await open(route, ready);
    const headings = await page.evaluate(() =>
      [...document.querySelectorAll("main h1")]
        .filter((h1) => h1.getClientRects().length)
        .map((h1) => h1.textContent.trim()),
    );
    assert.equal(headings.length, 1, `${state}: one h1 on the page, found ${JSON.stringify(headings)}`);
  }
  // In Files: the folder filter says what it is for, and the icon-only button says what it is on hover too.
  await open(`${files}knowledge`, ".folder-table tbody tr");
  const filterLabelled = await page
    .getByRole("searchbox", { name: "Filter this folder", exact: true })
    .getAttribute("placeholder");
  assert.equal(filterLabelled, "Filter this folder", "the field shows what it is for");
  await expect(page.getByRole("searchbox", { name: "Filter this folder", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Actions for / }).first()).toHaveAttribute("title", /^Actions for /);

  await open("/settings/bundles?add", "#bundle-source");
  const card = await tabStops(page, "main form");
  assert.ok(card.length >= 4, `the add-bundle form has its controls in the tab order (${card.length})`);
  assert.deepEqual(out(card, "clipped"), [], "Settings: no focus ring is cut in the add-bundle form");

  // axe at the native minimum, on the pages this window changed and with each overlay open. Software is left to
  // software-ui.test.mjs: the page runs the host's own tools, which can outlive this test and write into its fixture.
  const violations = [];
  const audit = async (state) => {
    // Colours ease over 120ms (a button coming back from busy), so contrast is measured once they have settled.
    await page.waitForFunction(() =>
      document.getAnimations().every((animation) => animation.effect?.getTiming().iterations === Infinity),
    );
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    violations.push(...results.violations.map(({ id, nodes }) => `${state}: ${id} ${nodes[0].target}`));
  };
  for (const [state, route, ready] of [
    ["files", "/library/files?bundle=personal&path=knowledge", ".folder-table tbody tr"],
    ["editor", `/library/edit?ref=${longRef}`, ".markdown-editor"],
    ["review queue", "/review", ".review-item"],
    ["review new asset", `/review/${app.proposals.fresh}`, ".review-pane .document"],
    ["review proposal", `/review/${app.proposals.stale}`, ".change-preview"],
    ["activity health", "/activity/health", "#attention-title"],
    ["activity runs", "/activity/runs", "tbody tr"],
    ["activity run", "/activity/run?improve=synthetic-improve", "tbody tr"],
    ["activity insights", "/activity/insights", "#search-title"],
    ["settings bundles", "/settings/bundles", "#configured-bundles"],
    ["settings bundle", "/settings/bundles?manage=personal", "main dl"],
    ["settings add bundle", "/settings/bundles?add", "#bundle-source"],
  ]) {
    await open(route, ready);
    await audit(state);
  }
  await open("/library/search", ".library-hit-content");
  await filters.click();
  await audit("filter panel open");
  await open(`/library/search?ref=${encodeURIComponent(app.refs.document)}`, ".markdown");
  await more.click();
  await audit("asset menu open");
  assert.deepEqual(violations, [], "axe at 900×593");
  assert.deepEqual(errors, [], "no browser runtime errors");
});
