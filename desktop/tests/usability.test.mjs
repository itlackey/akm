// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { launchFixture, pickTheme, projectsAndConnections } from "./support.mjs";

// Automated floor, not a substitute for independent task/keyboard/visual review.
// Populated real AKM APIs; all sources and writes are confined to the fixture.
// Each theme is swept at the same time against a workspace of its own: the theme is a saved preference, so two
// sweeps of one workspace would change each other's.
test("populated workspace accessibility and reflow across both themes", { timeout: 300000 }, async (t) => {
  const launch = () =>
    launchFixture({
      proposals: true,
      metrics: true,
      assetCount: 30,
      git: true,
      configureFixture: projectsAndConnections,
    });
  const started = [launch(), launch()];
  // One hook stops both: a hook that fails ends the hooks after it, which would leave the other server running.
  t.after(() => Promise.all(started.map(async (app) => (await app.catch(() => null))?.stop())));
  const [light, dark] = await Promise.all(started);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const output = process.env.AKM_DESKTOP_UX_OUTPUT || path.join(light.root, "usability");
  await mkdir(output, { recursive: true });
  const sweeps = await Promise.all([sweep(browser, light, "light", output), sweep(browser, dark, "dark", output)]);
  const observations = sweeps.flatMap((s) => s.observations),
    failures = sweeps.flatMap((s) => s.failures),
    errors = sweeps.flatMap((s) => s.errors);
  await writeFile(
    path.join(output, "findings.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), observations, failures, errors }, null, 2),
  );
  console.info(`Usability evidence: ${output}`);
  assert.deepEqual(errors, [], "No browser runtime errors");
  assert.deepEqual(failures, [], `Accessibility/reflow failures; see ${output}/findings.json`);
});

/** Every state at every width in one theme: what was observed, what failed and the page's runtime errors. */
async function sweep(browser, app, theme, output) {
  // Without motion, a button that has just been enabled has its colours at once.
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const ref = encodeURIComponent(app.refs.document);
  const states = [
    { id: "home", route: "/", ready: ".attention" },
    { id: "library", route: "/library/search", ready: ".library-hit-content" },
    { id: "asset", route: `/library/search?ref=${ref}`, ready: ".markdown" },
    { id: "asset-details", route: `/library/search?ref=${ref}&view=details`, ready: ".kv" },
    { id: "searches-with-no-results", route: "/library/search?tab=misses", ready: "h1" },
    { id: "files", route: "/library/files?bundle=personal&path=knowledge", ready: '[role="tree"]' },
    {
      id: "files-document",
      route: `/library/files?${new URLSearchParams({ bundle: "personal", path: "knowledge", file: "knowledge/restore-laptop.md", ref: app.refs.document, open: "1" })}`,
      ready: ".document-body",
    },
    { id: "editor", route: `/library/edit?ref=${ref}`, ready: ".markdown-editor" },
    { id: "review-queue", route: "/review", ready: ".review-item" },
    { id: "review-detail", route: `/review/${app.proposals.stale}`, ready: ".change-preview" },
    { id: "activity", route: "/activity/health", ready: "#attention-title" },
    { id: "runs", route: "/activity/runs", ready: "tbody tr" },
    { id: "run", route: "/activity/run?improve=synthetic-improve", ready: "tbody tr" },
    { id: "insights", route: "/activity/insights", ready: "#search-title" },
    { id: "history", route: "/activity/history", ready: "main ol > li" },
    { id: "bundles", route: "/settings/bundles", ready: "#configured-bundles" },
    { id: "bundle", route: "/settings/bundles?manage=personal", ready: "main dl" },
    { id: "projects", route: "/projects", ready: "main table" },
    { id: "project", route: "/projects/docs", ready: "main table" },
    { id: "project-edit", route: "/projects/docs/edit", ready: ".project-form" },
    { id: "connections", route: "/settings/connections", ready: "main table" },
    { id: "connection", route: "/settings/connections?name=lab", ready: "main dl" },
    { id: "connection-edit", route: "/settings/connections?name=lab&edit", ready: ".connection-form" },
    { id: "config", route: "/settings/config", ready: "#library-settings" },
    { id: "setup", route: "/setup", ready: "#setup-try" },
  ];
  const observations = [],
    failures = [],
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(app.url);
  for (const state of states) {
    await page.goto(`${app.origin}${state.route}`);
    await expect(page.locator(state.ready).first()).toBeVisible();
    await pickTheme(page, theme === "dark" ? "Dark" : "Light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const width of [320, 360, 375, 390, 414, 480, 640, 768, 900, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 860 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate(() => window.scrollTo(0, 0));
      const geometry = await page.evaluate(() => ({
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      const label = `${state.id}-${theme}-${width}`;
      if (geometry.scrollWidth > width + 1) failures.push({ state: label, rule: "document-overflow", ...geometry });
      // Chart text stays inside its drawing: an axis title cut at the left edge is unreadable.
      const clipped = await page.evaluate(() =>
        [...document.querySelectorAll("main svg")].flatMap((svg) => {
          const box = svg.getBoundingClientRect();
          return [...svg.querySelectorAll("text")]
            .filter((text) => {
              const r = text.getBoundingClientRect();
              return (
                r.width > 0 &&
                (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1)
              );
            })
            .map((text) => text.textContent);
        }),
      );
      if (clipped.length) failures.push({ state: label, rule: "chart-text-clipped", clipped });
      // Wide screens: the title, the tabs and the content of every page start at one left edge, and prose keeps a measure.
      // An asset's are one column, in the middle of the room beside its properties.
      if (width === 1440) {
        const wide = await page.evaluate(() => {
          const main = document.querySelector("main");
          const start = main.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(main).paddingLeft);
          const article = main.querySelector(".article:has(h1)")?.getBoundingClientRect();
          const edge = article?.left ?? start;
          const findings = [];
          const beside = main.querySelector(".article:has(h1) ~ aside")?.getBoundingClientRect().left;
          if (beside && Math.abs(article.left - start - (beside - article.right)) > 48)
            findings.push(
              `the asset is ${article.left - start}px from the left and ${beside - article.right}px from its properties`,
            );
          for (const selector of ["main h1", "main .tabs", ".configuration-navigation", ".software", ".search-page"]) {
            const left = document.querySelector(selector)?.getBoundingClientRect().left;
            if (left !== undefined && Math.abs(left - edge) > 1)
              findings.push(`${selector} starts at ${Math.round(left)}px, the page at ${Math.round(edge)}px`);
          }
          for (const block of document.querySelectorAll("main p, main li")) {
            const w = block.getBoundingClientRect().width;
            if (!block.querySelector("p, div, ul, table, pre") && block.textContent.trim().length >= 150 && w > 1000)
              findings.push(`${Math.round(w)}px line: ${block.textContent.trim().slice(0, 60)}`);
          }
          return findings;
        });
        failures.push(...wide.map((finding) => ({ state: label, rule: "wide-layout", finding })));
      }
      let violations = [];
      if (width === 390 || width === 1280) {
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        violations = results.violations.map(({ id, impact, description, nodes }) => ({
          id,
          impact,
          description,
          nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
        }));
        failures.push(...violations.map((violation) => ({ state: label, rule: violation.id, nodes: violation.nodes })));
      }
      if ([390, 900, 1280].includes(width))
        await page.screenshot({ path: path.join(output, `${label}.png`), animations: "disabled", fullPage: false });
      observations.push({ state: state.id, theme, width, geometry, violations });
    }
    console.info(`Usability floor: ${state.id}, ${theme}`);
  }
  await context.close();
  return { observations, failures, errors };
}
