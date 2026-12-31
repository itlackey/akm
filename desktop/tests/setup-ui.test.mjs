// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { access, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { akm, answered, launchFixture, noStateDatabase } from "./support.mjs";

const ENGINE = JSON.parse(await readFile(new URL("../.core/package.json", import.meta.url), "utf8")).version;
const PLUGIN = "0.10.261020";
const here = path.dirname(new URL(import.meta.url).pathname);

/** A harness CLI that records its arguments and keeps its plugin state in a file, like the native one. */
const harness = (root, name) => `#!${process.execPath}
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(path.join(root, "commands.jsonl"))}, JSON.stringify({ name: ${JSON.stringify(name)}, args }) + '\\n');
const file = ${JSON.stringify(path.join(root, `${name}.json`))};
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const save = (next) => fs.writeFileSync(file, JSON.stringify({ ...state, ...next }));
const line = args.join(' ');
if (args[0] === '--version') console.log('2.1.283');
else if (line === 'plugin list --json') console.log(JSON.stringify(state.installed ? [{ id: 'akm@akm-plugins', version: ${JSON.stringify(PLUGIN)}, scope: 'user' }] : []));
else if (line === 'plugin marketplace list --json') console.log(JSON.stringify(state.marketplace ? [{ name: 'akm-plugins' }] : []));
else if (line.startsWith('plugin marketplace add')) { save({ marketplace: true }); console.log('{}'); }
else if (line.startsWith('plugin install')) { save({ installed: true }); console.log('{}'); }
else process.exitCode = 1;
`;

/** What the release installer writes: an akm that reports Desktop's version, as the installer of Desktop's own release does. */
const installer = `#!/usr/bin/env bash
set -e
# Absolute paths: the test's PATH holds only its stubs, so that no real harness, Bun or akm can be found.
/bin/mkdir -p "$AKM_INSTALL_DIR"
/bin/cat > "$AKM_INSTALL_DIR/akm" <<'AKM'
#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') console.log(${JSON.stringify(ENGINE)});
else console.log(JSON.stringify({ currentVersion: ${JSON.stringify(ENGINE)}, latestVersion: ${JSON.stringify(ENGINE)}, updateAvailable: false, currentChannel: "latest", plugins: [] }));
AKM
/bin/chmod +x "$AKM_INSTALL_DIR/akm"
`;

/** A `crontab` that keeps the table in a file of the fixture: the OS scheduler is never touched. */
const crontab = (root) => `#!/bin/sh
case "$1" in -l) [ -f "${path.join(root, "crontab.txt")}" ] && /bin/cat "${path.join(root, "crontab.txt")}" || exit 1;; -) /bin/cat > "${path.join(root, "crontab.txt")}";; esac
`;
const table = async (server) => readFile(path.join(server.root, "crontab.txt"), "utf8").catch(() => "");
/** The agents step's receipt is drawn from akm's answer to /api/setup/apply, which runs `akm setup` (and `akm task add`). */
const applied = (page) => answered(page, "/api/setup/apply");
const savedConfig = async (server) =>
  JSON.parse(await readFile(path.join(server.env.AKM_CONFIG_DIR, "config.json"), "utf8"));

/** The three steps of the page: one is open at a time, and its heading is the button that opens it. */
const step = (page, name) => page.getByRole("button", { name, exact: true });
const STEPS = ["Create your library", "Connect your agents", "Check that it works"];

const commands = async (server) =>
  (await readFile(path.join(server.root, "commands.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

test("first run on an empty computer ends with a library, the CLI, a connected agent and a search akm saw", {
  timeout: 240000,
}, async (t) => {
  let starter;
  const server = await launchFixture({
    empty: true,
    execArgv: ["--import", path.join(here, "stub-installer.mjs")],
    configureFixture: async (fixture) => {
      const bin = path.join(fixture.root, "bin");
      await mkdir(bin);
      await writeFile(path.join(bin, "claude"), harness(fixture.root, "claude"), { mode: 0o755 });
      await writeFile(path.join(bin, "crontab"), crontab(fixture.root), { mode: 0o755 });
      await writeFile(path.join(fixture.root, "install.sh"), installer);
      starter = path.join(fixture.root, "starter");
      await mkdir(path.join(starter, "knowledge"), { recursive: true });
      await writeFile(
        path.join(starter, "knowledge", "deploy-checklist.md"),
        "---\ntitle: Deploy checklist\ndescription: Synthetic starter guidance\n---\n# Deploy checklist\n\nVerify the rollback before every deploy.\n",
      );
      // Only the stubs are on PATH: no real harness, Bun or akm is ever found or run.
      fixture.env.PATH = bin;
      fixture.env.AKM_TEST_INSTALLER = path.join(fixture.root, "install.sh");
    },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const screenshots = process.env.AKM_DESKTOP_SCREENSHOTS || path.join(server.root, "screenshots");
  await mkdir(screenshots, { recursive: true });
  const shot = (name) => page.screenshot({ path: path.join(screenshots, `${name}.png`), fullPage: true });
  // The starter bundle is a GitHub download. The first try fails, as offline does; the second goes to a local folder.
  let tries = 0;
  await page.route("**/api/bundles/add", (route) =>
    ++tries === 1
      ? route.fulfill({ status: 502, json: { ok: false, code: "FETCH_FAILED", error: "Could not reach GitHub." } })
      : route.continue({ postData: JSON.stringify({ source: starter, name: "akm-stash" }) }),
  );

  // The local folder stands in for the download, so the listing reports it with the starter's identity.
  await page.route("**/api/bundles?*", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    // The page keeps refreshing while the test shuts the server down; a request that finds it gone is just dropped.
    const response = await route.fetch().catch(() => null);
    if (!response) return route.abort().catch(() => {});
    const body = await response.json();
    for (const bundle of body.data.bundles)
      if (bundle.name === "akm-stash") bundle.identity = body.data.starter.identity;
    await route.fulfill({ response, json: body });
  });

  await page.goto(server.url);
  // With no library the app opens on Setup, not on a Home full of failures.
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole("heading", { name: "Set up akm", exact: true })).toBeVisible();

  // 1. The library, and the starter bundle (pre-ticked). Only this step is open, and nothing is asked for in a later one.
  await expect(step(page, STEPS[0])).toHaveAttribute("aria-current", "step");
  await expect(step(page, STEPS[1])).not.toHaveAttribute("aria-current");
  await expect(step(page, STEPS[2])).not.toHaveAttribute("aria-current");
  await expect(page.getByText(/needs? Bun/)).toHaveCount(0);
  // The location is a value, not an example: what will be created is what the field says.
  await expect(page.getByLabel("Location")).toHaveValue(/\/akm$/);
  await expect(page.getByRole("checkbox", { name: /starter bundle/ })).toBeChecked();
  await shot("setup-02-library");
  await page.getByRole("button", { name: "Create library" }).click();
  await expect(page.getByText(/Library created at/)).toBeVisible();
  // A failed starter bundle does not undo or block the library; it can be tried again.
  const notAdded = page.getByRole("alert").filter({ hasText: "The starter bundle could not be added" });
  await expect(notAdded).toContainText("Could not reach GitHub.");
  // The button that started it is gone, so the focus is on the message and not lost.
  await expect(page.locator(":focus")).toContainText("The starter bundle could not be added");
  await expect(page.getByText("1 bundle", { exact: true })).toBeVisible();
  await expect(step(page, STEPS[0])).toHaveAttribute("aria-current", "step");
  await expect(page.getByRole("button", { name: "Continue without it" })).toBeVisible();
  await shot("setup-02b-starter-failed");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("Starter bundle added")).toBeVisible();
  assert.equal(tries, 2);
  const config = await savedConfig(server);
  assert.equal(config.harnesses, undefined, "nothing is enabled until the agents step is run");
  // Learning is off from the start: the one host-wide switch, so even a session-end extract is silent.
  assert.deepEqual(config.improve, { enabled: false });

  // The step is done, so the next one opens, with the keyboard focus.
  await expect(step(page, STEPS[0])).not.toHaveAttribute("aria-current");
  await expect(step(page, STEPS[1])).toHaveAttribute("aria-current", "step");
  await expect(step(page, STEPS[1])).toBeFocused();

  // 2. The CLI is pre-ticked with the version and place it installs to; Claude's plugin waits for Bun.
  const cli = page.getByRole("checkbox", { name: /Install .*akm.* to ~\/.local\/bin/ });
  await expect(cli).toBeChecked();
  await expect(page.getByRole("heading", { name: /Claude Code/ })).toBeVisible();
  const claudeBox = page.getByRole("checkbox", { name: /Install the akm plugin/ });
  await expect(claudeBox).toBeDisabled();
  // The box that cannot be ticked says why: the Bun note is its description.
  await expect(claudeBox).toHaveAccessibleDescription(/plugin needs Bun/);
  // Said once above the agents, and the step says it too: it is not done while an agent cannot run its plugin.
  await expect(page.getByText("The Claude Code plugin needs Bun.")).toHaveCount(1);
  await expect(page.getByText("1 agent needs Bun", { exact: true })).toBeVisible();
  await expect(page.getByText("curl -fsSL https://bun.sh/install | bash")).toBeVisible();
  // Keyboard and screen readers: a card is a named group, each control says what it acts on, and a hint is the
  // description of its control, not loose text beside it.
  const claudeCard = page.getByRole("group", { name: /^Claude Code/ });
  await expect(claudeCard).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Install the akm plugin for Claude Code/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Copy Bun's install command" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check again for Bun" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Let akm use Claude Code" })).toHaveAccessibleDescription(
    /akm can also run tasks on the agents you let it use/,
  );
  await expect(cli).toHaveAccessibleDescription(/needs no administrator password/);
  await shot("setup-03-agents-before");
  // The agent is offered as "let akm use it" (ticked); learning is a separate choice, off.
  await expect(page.getByRole("checkbox", { name: "Let akm use Claude Code" })).toBeChecked();
  await expect(page.getByRole("combobox", { name: "Let akm learn in the background" })).toHaveValue("");
  // Started from the keyboard: the results arrive in a live region and focus stays on the button that ran them.
  const installSelected = page.getByRole("button", { name: "Install selected" });
  await installSelected.focus();
  const enabling = applied(page);
  await page.keyboard.press("Enter");
  await expect(
    page.locator('[aria-live="polite"]').filter({ hasText: /akm is installed in ~\/.local\/bin/ }),
  ).toBeVisible();
  await expect(installSelected).toBeFocused();
  await expect(page.getByText(/akm is installed in ~\/.local\/bin/)).toBeVisible();
  // Enabled, and learning stays off: nothing is scheduled, and the learning switch stays off.
  await enabling;
  // Nothing is left to install while Bun is missing: the button keeps its name and is disabled.
  await expect(installSelected).toBeDisabled();
  await expect(page.getByText(/akm can use 1 agent\. Background learning is off\./)).toBeVisible();
  const enabledOnly = await savedConfig(server);
  assert.equal(enabledOnly.harnesses.claude.modelWork, undefined);
  assert.equal(enabledOnly.improve.harness, undefined);
  assert.equal(enabledOnly.improve.connection, undefined);
  assert.equal(enabledOnly.scheduler, undefined);
  await expect(page.getByText(`Version ${ENGINE}, in`)).toBeVisible();

  // The person installs Bun and checks again; Desktop never ran Bun's installer.
  const bun = path.join(server.root, "bin", "bun");
  await writeFile(bun, `#!${process.execPath}\nconsole.log('1.3.14');\n`);
  await chmod(bun, 0o755);
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(claudeBox).toBeEnabled();
  await expect(page.getByText(/needs Bun/)).toHaveCount(0);
  await expect(claudeBox).toBeChecked();
  const learning = page.getByRole("combobox", { name: "Let akm learn in the background" });
  await expect(learning).toHaveValue("");
  await expect(learning.getByRole("option")).toHaveText(["Off", "On, with a model connection", "On, with Claude Code"]);
  await learning.selectOption("On, with Claude Code");
  await expect(learning).toHaveAccessibleDescription(
    /model calls are limited to reading and searching|cannot be restricted/i,
  );
  // One line says what a model connection still needs.
  await learning.selectOption("On, with a model connection");
  await expect(page.getByText("Enter an endpoint and a model, or choose an agent.")).toBeVisible();
  // The learning choices and fields carry their hints as descriptions; a placeholder is an example, not the instruction.
  await expect(learning).toHaveAccessibleDescription(/a model you run, or a service you have a key for/);
  await expect(page.getByLabel("Model", { exact: true })).toHaveAccessibleDescription(
    /name the endpoint uses for the model/,
  );
  await expect(page.getByLabel("Model", { exact: true })).not.toHaveAttribute("placeholder", /endpoint serves/);
  await expect(page.getByLabel(/API key variable/)).toHaveAccessibleDescription(/variable that holds the key/);
  await expect(learning).toHaveAccessibleDescription(/uses your model quota/);
  await shot("setup-04-learning-needs-connection");
  // The fields belong to that choice: with an agent chosen they are gone.
  await learning.selectOption("On, with Claude Code");
  await expect(page.getByLabel("Endpoint")).toHaveCount(0);
  await expect(page.getByText("Enter an endpoint and a model, or choose an agent.")).toHaveCount(0);
  await learning.selectOption("On, with a model connection");
  // Enter a connection (the key's variable name only).
  await page.getByLabel("Endpoint").fill("http://localhost:11434");
  await page.getByLabel("Model", { exact: true }).fill("qwen3");
  await page.getByLabel(/API key variable/).fill("LAB_KEY");
  await expect(learning).toHaveValue("internal");
  await expect(page.getByText("Enter an endpoint and a model, or choose an agent.")).toHaveCount(0);
  await shot("setup-04b-learning-akm-itself");
  const onConnection = applied(page);
  await installSelected.click();
  await expect(page.getByText("The akm plugin is installed. Restart the agent to load it.")).toBeVisible();
  // The receipt is what akm reports afterwards, not the ticked boxes.
  await onConnection;
  await expect(page.getByText(/Background learning is on\. It runs on the connection “default”/)).toBeVisible();
  await expect(learning).toHaveValue("internal");
  const onItself = await savedConfig(server);
  assert.equal(onItself.improve.connection, "default");
  assert.equal(onItself.improve.harness, undefined);
  assert.equal(onItself.connections.default.endpoint, "http://localhost:11434/v1");
  assert.equal(onItself.connections.default.apiKey, "$LAB_KEY");
  assert.equal(onItself.improve.enabled, undefined);
  assert.match(onItself.scheduler.enabled[0], /tasks\/improve$/);
  assert.match(await table(server), /improve/);

  // Nothing is left to install, so the button says what it does now.
  const save = page.getByRole("button", { name: "Save choices" });
  // Choose the agent instead: improve runs on it, and akm's own words say what it can do there.
  await learning.selectOption("On, with Claude Code");
  await Promise.all([applied(page), save.click()]);
  await expect(page.getByText(/Background learning is on\. It runs on Claude Code/)).toBeVisible();
  await expect(learning.locator("option:checked")).toHaveText("On, with Claude Code");
  // No `akm upgrade --check` has run, so the plugin is named but not ticked as up to date.
  await expect(page.getByText(`akm plugin ${PLUGIN}`, { exact: true })).toBeVisible();
  await expect(page.getByText("Restart Claude Code")).toBeVisible();
  // The restart note belongs to its card: it is the card's description.
  await expect(claudeCard).toHaveAccessibleDescription(/Restart Claude Code, or run \/reload-plugins/);
  await shot("setup-05-learning-agent");
  const run = await commands(server);
  assert.ok(run.some((item) => item.args.join(" ") === "plugin marketplace add itlackey/akm-plugins"));
  assert.ok(run.some((item) => item.args.join(" ") === "plugin install akm@akm-plugins --scope user"));
  assert.ok(!run.some((item) => item.name === "bun"), "Bun's installer is never run");
  const onAgent = await savedConfig(server);
  assert.equal(onAgent.improve.harness, "claude");
  assert.equal(onAgent.improve.connection, undefined);
  assert.equal(onAgent.harnesses.claude.modelWork, undefined);

  // Off again: the one switch is written, so nothing runs; the schedule and the connection stay.
  await learning.selectOption("Off");
  await Promise.all([applied(page), save.click()]);
  await expect(page.getByText("Background learning is off.")).toBeVisible();
  const off = await savedConfig(server);
  assert.equal(off.improve.enabled, false);
  assert.match(off.scheduler.enabled[0], /tasks\/improve$/);
  assert.match(await table(server), /improve/);
  assert.equal(off.connections.default.apiKey, "$LAB_KEY");
  // And on again removes the switch: nothing is left behind.
  await learning.selectOption("On, with a model connection");
  await Promise.all([applied(page), save.click()]);
  await expect(page.getByText(/Background learning is on\. It runs on the connection “default”/)).toBeVisible();
  assert.equal((await savedConfig(server)).improve.enabled, undefined);

  // Every agent can run its plugin and nothing waits to be saved: the step is done, and the way on is the main action.
  await expect(page.getByText("1 connected", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(step(page, STEPS[2])).toBeFocused();

  // 3. Try it: a real search, and the agent check, which claims nothing until akm's count rises.
  await expect(page.getByRole("searchbox", { name: "Search your library" })).toHaveValue(/\w/);
  await page.getByRole("searchbox", { name: "Search your library" }).fill("deploy");
  const searchButton = page.getByRole("button", { name: "Search", exact: true });
  await searchButton.click();
  // How many there are is announced, with the ones shown when that is not all of them.
  const said = page.getByRole("status").filter({ hasText: /^\s*Found \d+ assets? for “deploy”\./ });
  await expect(said).toBeVisible();
  const shown = await page.getByRole("list", { name: "Search results" }).getByRole("listitem").count();
  const total = Number(/\d+/.exec(await said.innerText())[0]);
  assert.equal(shown, Math.min(total, 5));
  await expect(searchButton).toBeFocused();
  await expect(
    page.getByRole("list", { name: "Search results" }).getByRole("link", { name: "Deploy checklist" }),
  ).toHaveAttribute("href", /\/library\/asset\?ref=/);
  // A search with results is what the step is for; the agent's search is said below it.
  await expect(page.getByText("Search works", { exact: true })).toBeVisible();
  await expect(page.getByText("/akm-search deploy")).toBeVisible();
  await expect(page.getByText("Waiting for a search from an agent…")).toBeVisible();
  await expect(page.getByText(/A search reached akm/)).toHaveCount(0);
  await shot("setup-06-try");
  akm(server, ["search", "deploy"]);
  await expect(page.getByText(/A search reached akm at/)).toBeVisible({ timeout: 15000 });
  await shot("setup-07-observed");
  await expect(page.getByText("Your agent reached akm", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open your library" })).toHaveAttribute("href", /\/library\/search$/);

  // Setup is derived, not remembered: it can be run again from Settings and shows what is true now.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Software", exact: true }).click();
  await page.getByRole("link", { name: "Run setup again" }).click();
  await expect(page.getByText("2 bundles", { exact: true })).toBeVisible();
  await expect(page.getByText("1 connected", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await step(page, STEPS[0]).click();
  await expect(page.getByRole("link", { name: "Manage bundles" })).toBeVisible();
  await expect(page.getByText(/starter bundle/)).toHaveCount(0);
  for (const [width, height] of [
    [1280, 860],
    [900, 593],
    [600, 900],
    [390, 740],
  ]) {
    await page.setViewportSize({ width, height });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
      `overflow at ${width}`,
    );
    for (const name of STEPS) {
      if ((await step(page, name).getAttribute("aria-current")) !== "step") await step(page, name).click();
      const axe = await new AxeBuilder({ page }).analyze();
      assert.deepEqual(
        axe.violations.map((v) => v.id),
        [],
        `axe at ${width}×${height}, ${name}`,
      );
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot("setup-08-rerun");
  await page.goto(server.origin);
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await shot("setup-09-home-after");
  assert.deepEqual(errors, []);
});

/** An existing user: akm, Bun and Claude Code are installed, and the plugin is already there. */
async function withHostTools(fixture, { akmVersion = "0.10.261104", plugins = [] } = {}) {
  const bin = path.join(fixture.root, "bin");
  await mkdir(bin);
  await writeFile(path.join(bin, "claude"), harness(fixture.root, "claude"), { mode: 0o755 });
  await writeFile(path.join(fixture.root, "claude.json"), JSON.stringify({ marketplace: true, installed: true }));
  await writeFile(
    path.join(bin, "akm"),
    `#!${process.execPath}\nconst args = process.argv.slice(2);\nif (args[0] === '--version') console.log('${akmVersion}');\nelse console.log(JSON.stringify({ currentVersion: '${akmVersion}', latestVersion: '${akmVersion}', updateAvailable: false, currentChannel: "latest", channel: "latest", ...(args.includes('--check') ? {} : { upgraded: true, newVersion: '${akmVersion}' }), plugins: ${JSON.stringify(plugins)} }));\n`,
    { mode: 0o755 },
  );
  await writeFile(path.join(bin, "bun"), `#!${process.execPath}\nconsole.log('1.3.14');\n`, { mode: 0o755 });
  fixture.env.PATH = bin;
}

test("run again on an existing machine shows live state, offers the CLI update only when it is older, and tips after two minutes", {
  timeout: 120000,
}, async (t) => {
  const server = await launchFixture({ configureFixture: (fixture) => withHostTools(fixture) });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const screenshots = process.env.AKM_DESKTOP_SCREENSHOTS || path.join(server.root, "screenshots");
  await mkdir(screenshots, { recursive: true });
  await page.clock.install();
  await page.goto(server.url);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Software", exact: true }).click();
  await page.getByRole("link", { name: "Run setup again" }).click();
  // The library is there, so its step is one line and the agents are what opens.
  await expect(page.getByText(/^\d+ bundles?$/)).toBeVisible();
  await expect(step(page, STEPS[1])).toHaveAttribute("aria-current", "step");
  await expect(page.getByText("1 connected", { exact: true })).toBeVisible();
  await expect(page.getByText(`akm plugin ${PLUGIN}`, { exact: true })).toBeVisible();
  // The host akm is one build behind the engine: said once, with the update offered.
  await expect(page.getByText(/older than the one in AKM Desktop/)).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, "existing-machine-setup.png"), fullPage: true });
  await page.getByRole("button", { name: "Update akm and plugins" }).click();
  await expect(page.getByText(/akm is updated to 0\.10\.261104/)).toBeVisible();
  // The plugin is there, but akm's config does not enable Claude Code yet: that is the one thing still offered.
  await expect(page.getByRole("checkbox", { name: "Let akm use Claude Code" })).toBeChecked();
  await expect(page.getByRole("button", { name: "Save choices" })).toBeEnabled();
  // Its only agent (platform aider) has no row here and there is no connection, so learning runs there: said, not hidden.
  await expect(
    page.getByRole("combobox", { name: "Let akm learn in the background" }).locator("option:checked"),
  ).toHaveText("On, with aider");
  await expect(page.getByText(/It now runs on aider\./)).toBeVisible();
  await step(page, STEPS[2]).click();
  // No agent has searched: nothing is claimed, and after two minutes the page offers what to check.
  await expect(page.getByText("Waiting for a search from an agent…")).toBeVisible();
  await expect(page.getByText(/A search reached akm/)).toHaveCount(0);
  await page.clock.fastForward(125_000);
  await expect(page.getByText("No search has reached akm yet. Try these:")).toBeVisible();
  await expect(page.getByText(/A search reached akm/)).toHaveCount(0);
});

// "Up to date" on a plugin is akm's own answer: a plugin akm reports as current has it, one akm did not check
// (or did not list) has none.
for (const [name, plugins, ticked] of [
  [
    "a plugin akm reports as current says so, without akm's log of the run",
    [
      {
        harness: "claude-code",
        outcome: "current",
        message: "claude-code stays at 1.0.0; engine skew: bundles akm-cli",
      },
    ],
    true,
  ],
  ["a plugin akm did not check does not say it is up to date", [], false],
]) {
  test(`Setup: ${name}`, { timeout: 120000 }, async (t) => {
    const server = await launchFixture({ configureFixture: (fixture) => withHostTools(fixture, { plugins }) });
    t.after(() => server.stop());
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    await page.goto(server.url);
    await page.goto(`${server.origin}/setup`);
    await expect(page.getByText(`akm plugin ${PLUGIN}`)).toBeVisible();
    await expect(page.getByText(`akm plugin ${PLUGIN}, up to date`)).toHaveCount(ticked ? 1 : 0);
    await expect(page.getByText(/engine skew/)).toHaveCount(0);
  });
}

test("a machine with the same akm as the app is not offered an update", { timeout: 120000 }, async (t) => {
  const server = await launchFixture({ configureFixture: (fixture) => withHostTools(fixture, { akmVersion: ENGINE }) });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  await page.goto(server.url);
  await page.goto(`${server.origin}/setup`);
  await expect(page.getByText(`Version ${ENGINE}, in`)).toBeVisible();
  await expect(page.getByText(/older than the one in AKM Desktop/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Update akm and plugins" })).toHaveCount(0);
});

test("Setup: a sample search that arrives late leaves the text of a field the person is in", {
  timeout: 60000,
}, async (t) => {
  const server = await launchFixture();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await expect(page.locator(".attention, #home-clear-title")).toBeVisible();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const sample = (url) => url.pathname.endsWith("/search") && url.searchParams.get("limit") === "1";
  await page.route(sample, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${server.origin}/setup`);
  const last = step(page, STEPS[2]);
  await expect(last).toBeVisible();
  if ((await last.getAttribute("aria-current")) !== "step") await last.click();
  const field = page.getByRole("searchbox", { name: "Search your library" });
  await field.selectText();
  const arrived = page.waitForResponse((response) => sample(new URL(response.url())));
  release();
  await (await arrived).finished();
  await page.waitForTimeout(200);
  await page.keyboard.type("postgres");
  await expect(field).toHaveValue("postgres");
});

test("learning that is already on with no library says why its switch cannot be changed", {
  timeout: 120000,
}, async (t) => {
  const server = await launchFixture({
    empty: true,
    // A config that only names a model connection: learning runs on it, and there is no library yet. Nothing on PATH.
    configureFixture: async (fixture) => {
      await mkdir(path.join(fixture.root, "bin"));
      fixture.env.PATH = path.join(fixture.root, "bin");
      await mkdir(fixture.env.AKM_CONFIG_DIR, { recursive: true });
      await writeFile(
        path.join(fixture.env.AKM_CONFIG_DIR, "config.json"),
        JSON.stringify({ connections: { default: { endpoint: "http://127.0.0.1:9/v1", models: { fast: "small" } } } }),
      );
    },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto(server.url);
  await page.goto(`${server.origin}/setup`);
  await expect(page.getByRole("button", { name: "Create library" })).toBeVisible();
  await step(page, STEPS[1]).click();
  const learning = page.getByRole("combobox", { name: "Let akm learn in the background" });
  await expect(learning).toHaveValue("internal");
  await expect(learning).toBeDisabled();
  await expect(learning).toHaveAccessibleDescription(/Create your library first\./);
});

/** Every section a person looks into first, each with the words that say its reads were answered. */
const SECTIONS = [
  ["/", /^Home$/],
  ["/review", /^Review$/],
  ["/activity/health", /^Activity$/],
  ["/activity/runs", /^Activity$/],
  ["/activity/insights", /^Activity$/],
  ["/library/search", /^Library$/],
  ["/settings/bundles", /^Settings$/],
];
async function expectNoFailures(page, server) {
  for (const [address, name] of SECTIONS) {
    await page.goto(`${server.origin}${address}`);
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByRole("main").getByText(/^Loading|^Opening/)).toHaveCount(0);
    await expect(page.getByRole("alert"), address).toHaveCount(0);
    await expect(page.getByRole("main"), address).not.toContainText(/could not|is not working|needs an update/i);
  }
}

test("a library alone, with every other step skipped, leaves no section that says it failed", {
  timeout: 180000,
}, async (t) => {
  const server = await launchFixture({
    empty: true,
    // Nothing on PATH, so that no akm, harness or Bun of the machine running the test is found.
    configureFixture: async (fixture) => {
      await mkdir(path.join(fixture.root, "bin"));
      fixture.env.PATH = path.join(fixture.root, "bin");
    },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto(server.url);
  // No folder dialog in a browser: the button stays and says where it works. A folder akm refuses is said at the field.
  const location = page.getByLabel("Location");
  const browse = page.getByRole("button", { name: "Browse folders…" });
  await expect(browse).toHaveAttribute("aria-disabled", "true");
  await expect(browse).toHaveAccessibleDescription(/Browse folders opens only in the AKM Desktop app\.$/);
  await page.getByRole("checkbox", { name: /starter bundle/ }).uncheck();
  await location.fill("notes");
  await page.getByRole("button", { name: "Create library" }).click();
  await expect(location).toBeFocused();
  await expect(location).toHaveAccessibleDescription(/Enter the whole path of the folder\.$/);
  await location.fill("~/notes");
  await page.getByRole("button", { name: "Create library" }).click();
  await expect(page.getByText(`Library created at ${path.join(server.root, "home", "notes")}`)).toBeVisible();
  for (const file of ["index.db", "state.db"]) await access(path.join(server.env.AKM_DATA_DIR, file));
  await expectNoFailures(page, server);
});

test("a library akm has recorded nothing for has empty sections, not failed ones", { timeout: 180000 }, async (t) => {
  const server = await launchFixture({ configureFixture: noStateDatabase });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto(server.url);
  await expectNoFailures(page, server);
});

test("with no library, every section that needs one leads to Setup, and Settings stays open", {
  timeout: 120000,
}, async (t) => {
  const server = await launchFixture({
    empty: true,
    // Nothing on PATH, so that no akm, harness or Bun of the machine running the test is found.
    configureFixture: async (fixture) => {
      await mkdir(path.join(fixture.root, "bin"));
      fixture.env.PATH = path.join(fixture.root, "bin");
    },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const screenshots = process.env.AKM_DESKTOP_SCREENSHOTS || path.join(server.root, "screenshots");
  await mkdir(screenshots, { recursive: true });
  await page.goto(server.url);
  await expect(page.getByRole("heading", { name: "Set up akm", exact: true })).toBeVisible();
  // A section that needs a library says why it leads here; an address typed by hand leads here too.
  await page.getByRole("link", { name: /^Library/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Set up your library first" })).toBeVisible();
  await expect(page).toHaveURL(/\/setup$/);
  for (const address of ["/", "/library/search", "/projects", "/review", "/activity/health"]) {
    await page.goto(`${server.origin}${address}`);
    await expect(page, address).toHaveURL(/\/setup$/);
  }
  await expect(page.getByRole("heading", { name: "Set up akm", exact: true })).toBeVisible();
  // Registering a bundle with no library fails the same way, and says where to go.
  await page.goto(`${server.origin}/settings/bundles`);
  await expect(page.getByRole("main").getByRole("link", { name: "Set up your library" })).toBeVisible();
  await page.goto(`${server.origin}/settings/bundles?add`);
  await page.getByRole("textbox", { name: "Location" }).fill(server.root);
  await page.getByRole("button", { name: "Add bundle" }).click();
  await expect(page.getByRole("alert").getByRole("link", { name: "Set up your library" })).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, "settings-register-no-library.png"), fullPage: true });
  await page.goto(`${server.origin}/settings/software`);
  await expect(page.getByRole("link", { name: "Run setup again" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Install akm" })).toBeVisible();
  await page.screenshot({ path: path.join(screenshots, "software-nothing-installed.png"), fullPage: true });
});
