// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { launchFixture } from "./support.mjs";

test("Software uses authenticated native actions, shows receipts, preserves the workspace and fits the established UI", {
  timeout: 240000,
}, async (t) => {
  const server = await launchFixture({
    configureFixture: async (fixture) => {
      const bin = path.join(fixture.root, "fake-tools");
      await mkdir(bin);
      fixture.env.PATH = bin;
      // Executable fixtures, not production host commands or replaced HTTP responses. `akm upgrade` takes a moment,
      // as the real one does, so that the busy state is there to be read.
      for (const name of ["akm", "codex", "bun"])
        await writeFile(
          path.join(bin, name),
          `#!${process.execPath}
import fs from 'node:fs';
const args=process.argv.slice(2),name=${JSON.stringify(name)};
fs.appendFileSync(${JSON.stringify(path.join(fixture.root, "commands.jsonl"))},JSON.stringify({name,args})+'\\n');
const installed=${JSON.stringify(path.join(fixture.root, "plugin-installed"))};
const upgraded=${JSON.stringify(path.join(fixture.root, "akm-upgraded"))};
const failOnce=${JSON.stringify(path.join(fixture.root, "fail-once"))};
const slowOnce=${JSON.stringify(path.join(fixture.root, "slow-once"))};
const OLD='0.10.261104',NEW='0.10.261105';
const plugin=fs.existsSync(installed)?fs.readFileSync(installed,'utf8'):undefined;
if(args[0]==='--version')console.log(name==='akm'&&fs.existsSync(upgraded)?NEW:OLD);
else if(name==='akm'){
  // akm as it answers: a check says what an update would do, an update does it, and the next check finds nothing left.
  const slow=args[0]==='upgrade'&&fs.existsSync(slowOnce);
  if(slow)fs.rmSync(slowOnce);
  await new Promise((done)=>setTimeout(done,slow?3000:700));
  // The channel saved in akm's config, as akm itself reads it.
  let channel='latest';
  try{channel=JSON.parse(fs.readFileSync(${JSON.stringify(path.join(fixture.root, "config", "config.json"))},'utf8')).upgrade.channel??'latest'}catch{}
  const check=args.includes('--check'),done=fs.existsSync(upgraded);
  // The channel akm and the plugin follow: stable until an update moves them to the one asked for.
  const follows=done?fs.readFileSync(upgraded,'utf8'):'latest';
  const entry=(outcome,on,from,to)=>plugin?[{harness:'codex',outcome,channel:on,targetChannel:channel,from,to}]:[];
  if(check)console.log(JSON.stringify({currentVersion:done?NEW:OLD,latestVersion:NEW,updateAvailable:!done,channel,currentChannel:follows,plugins:plugin===NEW?entry('current',follows,NEW,NEW):entry('pending',follows,OLD,NEW)}));
  else if(fs.existsSync(failOnce)){
    // An update that stops at the plugin: nothing changes, and akm exits nonzero with its result.
    fs.rmSync(failOnce);
    console.log(JSON.stringify({currentVersion:OLD,newVersion:OLD,upgraded:false,channel,currentChannel:follows,plugins:entry('failed',follows,OLD).map((item)=>({...item,message:'\`codex plugin marketplace upgrade akm-plugins\` failed: no network'}))}));
    process.exitCode=1;
  }
  else{
    fs.writeFileSync(upgraded,channel);
    if(plugin)fs.writeFileSync(installed,NEW);
    console.log(JSON.stringify({currentVersion:OLD,newVersion:NEW,upgraded:true,channel,currentChannel:'latest',plugins:entry('updated',channel,OLD,NEW)}));
  }
}
else if(args[1]==='marketplace'&&args[2]==='list')console.log(JSON.stringify({marketplaces:[{name:'akm-plugins'}]}));
else if(args[1]==='list')console.log(JSON.stringify({installed:plugin?[{pluginId:'akm@akm-plugins',version:plugin}]:[]}));
else if(args[1]==='add'){fs.writeFileSync(installed,OLD);console.log('{}')}
else {process.exitCode=1}
`,
          { mode: 0o755 },
        );
    },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(server.url);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Software", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Programs", exact: true })).toBeVisible();
  // The state is words: no middle dot standing in for "is".
  await expect(page.getByText("Version 0.10.261105 is available", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Check the releases page" })).toHaveAttribute(
    "href",
    "https://github.com/itlackey/akm/releases",
  );
  // Nothing on the page is akm's own bookkeeping: no path, installer, command or time of the last check.
  await expect(page.getByRole("definition")).toHaveCount(0);
  await expect(page.getByText(/Last command|Installed by|akm upgrade/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add to application menu", exact: true })).toHaveCount(0);
  assert.equal((await server.call("/api/desktop/software", { action: "desktop-menu-install" })).status, 400);

  // Keyboard and screen readers.
  const channels = page.getByRole("region", { name: "Release channel" });
  const updates = channels.getByLabel("AKM Desktop", { exact: true });
  const pluginChannel = channels.getByLabel("akm and its plugins", { exact: true });
  // The channel of akm and its plugins is akm's own: a choice is recorded in akm's config, the plan for it is asked
  // for at once, focus stays on the control, and a reload shows the recorded value.
  await pluginChannel.focus();
  await pluginChannel.selectOption("next");
  await expect(page.locator('section[aria-labelledby="host-cli"]')).toHaveAttribute("aria-busy", "false");
  assert.equal(
    JSON.parse(await readFile(path.join(server.root, "config", "config.json"), "utf8")).upgrade.channel,
    "next",
  );
  const ran = async () =>
    (await readFile(path.join(server.root, "commands.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((item) => item.name === "akm")
      .map((item) => item.args.join(" "));
  assert.ok((await ran()).includes("upgrade --check --format json"));
  await expect(pluginChannel).toBeFocused();
  // A choice made while the check of an earlier one runs is not taken: the select goes back to the channel akm follows.
  const recorded = async () =>
    JSON.parse(await readFile(path.join(server.root, "config", "config.json"), "utf8")).upgrade.channel;
  await writeFile(path.join(server.root, "slow-once"), "");
  await pluginChannel.selectOption("latest");
  await expect.poll(recorded).toBe("latest");
  await expect(pluginChannel).toHaveAttribute("aria-disabled", "true");
  // The select stays focusable and can be changed while busy. From the keyboard: `selectOption` waits until it is free.
  await pluginChannel.evaluate((select) =>
    select.addEventListener("change", () => (select.dataset.chosen = select.value), { once: true }),
  );
  await pluginChannel.press("ArrowDown");
  await expect(pluginChannel).toHaveAttribute("data-chosen", "next");
  await expect(pluginChannel).toHaveValue("latest");
  await expect(pluginChannel).toHaveAttribute("aria-disabled", "false");
  assert.equal(await recorded(), "latest");
  await pluginChannel.selectOption("next");
  await expect.poll(recorded).toBe("next");
  await expect(pluginChannel).toHaveAttribute("aria-disabled", "false");
  // AKM Desktop's own channel is its preference: saved, and said in a live region.
  await updates.focus();
  const savedChannel = page.waitForResponse("**/api/desktop/preferences");
  await updates.selectOption("prerelease");
  assert.equal((await savedChannel).status(), 200);
  await expect(page.getByRole("status").filter({ hasText: "Release channel saved" }).first()).toBeVisible();
  await expect(updates).toBeFocused();
  await page.reload();
  await expect(updates).toHaveValue("prerelease");
  await expect(pluginChannel).toHaveValue("next");

  // Saved preferences that cannot be read are said beside AKM Desktop's choice, and choosing it again moves the file
  // aside and recovers. akm's channel is not in that file: it still shows, and a check still runs.
  await writeFile(path.join(server.root, "xdg-config", "akm-desktop", "preferences.json"), "{ not json");
  await page.reload();
  const unreadable = page.getByRole("alert").filter({ hasText: "The saved channel of AKM Desktop could not be read" });
  await expect(unreadable).toBeVisible();
  await expect(pluginChannel).toHaveValue("next");
  const checksBefore = (await ran()).length;
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator('section[aria-labelledby="host-cli"]')).toHaveAttribute("aria-busy", "false");
  assert.ok((await ran()).length > checksBefore, "the check ran");
  assert.equal((await ran()).at(-1), "upgrade --check --format json");
  await expect(page.locator('section[aria-labelledby="host-cli"]').getByRole("alert")).toHaveCount(0);
  await updates.selectOption("prerelease");
  await expect(unreadable).toHaveCount(0);

  // The harness rows are a list; each item starts with the harness and says its state in words.
  const rows = page.getByRole("list", { name: "Agent plugins" }).getByRole("listitem");
  await expect(rows.filter({ hasText: "Codex" })).toHaveText(/^\s*Codex\s*akm plugin not installed/);
  // An agent that is not on this computer has nothing to install: named once, below the list.
  await expect(page.getByText(/^Not on this computer: .*Claude Code/)).toBeVisible();
  assert.ok(!(await page.locator(".plugin-list").innerText()).includes("·"), "no middle dot between state and channel");
  // Every button says what it acts on, so no two share a name.
  const names = await page
    .locator("main button")
    .evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label") || b.textContent.trim()));
  assert.equal(new Set(names).size, names.length, `every button has its own name: ${names.join(" | ")}`);

  // A check started from the keyboard exposes its busy state, says what it is doing, and keeps focus on its button.
  const hostCli = page.locator('section[aria-labelledby="host-cli"]');
  const check = page.getByRole("button", { name: "Check for updates" });
  await check.focus();
  await page.keyboard.press("Enter");
  await expect(hostCli).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("status").filter({ hasText: "Checking akm and the plugins…" })).toBeVisible();
  await expect(hostCli).toHaveAttribute("aria-busy", "false");
  await expect(check).toBeFocused();

  // An install started from the keyboard: the result is announced, and when its button goes away focus moves to the
  // row it belonged to instead of dropping to the page.
  const install = page.getByRole("button", { name: "Install plugin for Codex", exact: true });
  await install.focus();
  await page.keyboard.press("Enter");
  // The fixture already lists the akm-plugins marketplace and the prerelease channel is chosen: the install stops to say
  // the marketplace keeps its own channel, and goes on only when the person agrees.
  await expect(
    page.getByRole("alert").filter({ hasText: "already set up and keeps its own release channel" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Install from the marketplace you have", exact: true }).click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "The akm plugin is installed. Run /hooks in Codex and trust the akm hooks." }),
  ).toBeVisible();
  await expect(install).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^Codex/ })).toBeFocused();
  // The row is the agent, its plugin's version, and one sentence: what Update does with the plugin on the chosen
  // channel, as akm's check after the install answered.
  await expect(rows.filter({ hasText: "Codex" })).toHaveText(
    /^\s*Codex\s*0\.10\.261104\s*Update installs 0\.10\.261105\./,
  );
  await expect(hostCli).toHaveAttribute("aria-busy", "false");

  const upgrade = page.getByRole("button", { name: "Update akm and plugins", exact: true });
  // A button's label colour changes together with its fill, so coming back from busy it has no frame of an enabled
  // label on the disabled fill.
  const changing = await upgrade.evaluate((button) => getComputedStyle(button).transitionProperty.split(", "));
  assert.ok(
    !changing.includes("background-color") || changing.includes("color"),
    `label and fill change together: ${changing.join(", ")}`,
  );
  const output = process.env.AKM_DESKTOP_SCREENSHOTS || path.join(server.root, "screenshots");
  await mkdir(output, { recursive: true });
  // The page as a person finds it: the notifications of the steps above are dismissed.
  const dismiss = page.getByRole("button", { name: "Dismiss notification" });
  while (await dismiss.count()) await dismiss.first().click();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  await page.screenshot({ path: path.join(output, "software-update-available.png"), fullPage: true });
  // An update akm reports as not finished: the page says so, shows what a fresh check found, and Update is still
  // there to try again. The update's own result is never read as the plan.
  await writeFile(path.join(server.root, "fail-once"), "");
  await upgrade.focus();
  await page.keyboard.press("Enter");
  // The plugin that failed is named, with akm's reason for it under the sentence.
  await expect(hostCli.getByRole("alert")).toContainText(
    "The update did not finish: the Codex plugin could not be updated. The versions shown are the ones installed now.",
  );
  await expect(hostCli.locator("pre.original")).toHaveText(
    "Codex: `codex plugin marketplace upgrade akm-plugins` failed: no network",
  );
  await expect(hostCli).toHaveAttribute("aria-busy", "false");
  await expect(page.getByText(/could not be verified/)).toHaveCount(0);
  await expect(upgrade).toHaveAttribute("aria-disabled", "false");
  await expect(rows.filter({ hasText: "Codex" })).toContainText("Update installs 0.10.261105.");
  await page.screenshot({ path: path.join(output, "software-update-failed.png"), fullPage: true });
  await upgrade.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("akm is updated to 0.10.261105.", { exact: true })).toBeVisible();
  // The upgrade ends with a re-check, and then the page says one thing: what is installed is the newest, with nothing
  // left to press. The button is gone, so focus is on the row it belonged to.
  await expect(hostCli).toHaveAttribute("aria-busy", "false");
  await expect(upgrade).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^akm/ })).toBeFocused();
  await expect(hostCli).toContainText(/akm\s*0\.10\.261105\s*Up to date/);
  await expect(page.getByText(/is available/)).toHaveCount(0);
  await expect(rows.filter({ hasText: "Codex" })).toHaveText(/^\s*Codex\s*0\.10\.261105\s*Up to date\./);
  await page.waitForFunction(() => document.getAnimations().length === 0);
  const commands = (await readFile(path.join(server.root, "commands.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(commands.some((item) => item.name === "akm" && item.args.join(" ") === "upgrade --format json"));
  assert.ok(commands.some((item) => item.name === "codex" && item.args.join(" ") === "plugin add akm@akm-plugins"));
  // Update runs akm's plan for the one chosen channel (prerelease here); no other flag depends on state.
  assert.ok(!commands.some((item) => item.name === "akm" && item.args.includes("--next")));
  assert.ok(!commands.some((item) => item.args.includes("trust") || item.args.includes("--allow-downgrade")));

  for (const [width, height] of [
    [1280, 860],
    [900, 593],
    [600, 860],
    [390, 740],
  ]) {
    await page.setViewportSize({ width, height });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
      `No horizontal overflow at ${width}`,
    );
    const axe = await new AxeBuilder({ page }).analyze();
    assert.deepEqual(
      axe.violations.map((v) => v.id),
      [],
      `axe at ${width}×${height}`,
    );
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: path.join(output, `software-${width}.png`), fullPage: true });
  }

  // Desktop's own update state (only the app's main process has one) is a single live region whose text changes, so
  // every state is heard, not only repainted; the link says where it goes.
  await page.setViewportSize({ width: 1280, height: 860 });
  let update = { state: "checking", channel: "stable" };
  let prereleaseBuild = false;
  let refused = false;
  let unverifiedTarget = false;
  let otherAgents = false;
  await page.route("**/api/desktop/software", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.data.desktop.update = update;
    if (unverifiedTarget) {
      body.data.hostVersion.upgrade = "unknown";
      body.data.host.upgrade.updateAvailable = true;
      body.data.host.upgrade.channel = body.data.channel;
      delete body.data.host.upgrade.latestVersion;
    }
    if (otherAgents) {
      const on = body.data.host.upgrade.channel;
      // OpenCode's config names the plugin, and akm read the build OpenCode fetched.
      Object.assign(
        body.data.host.harnesses.find((item) => item.id === "opencode"),
        { installed: true, runnable: true, plugin: { state: "configured" } },
      );
      // Claude Code lists the user's installation; akm's plan is for the oldest one, in a project.
      Object.assign(
        body.data.host.harnesses.find((item) => item.id === "claude"),
        { installed: true, runnable: true, plugin: { state: "installed", version: "0.10.200" } },
      );
      body.data.host.upgrade.plugins.push(
        { harness: "opencode", outcome: "current", channel: on, from: "0.10.261105", to: "0.10.261105" },
        { harness: "claude-code", outcome: "pending", channel: on, from: "0.10.100", to: "0.10.200" },
      );
    }
    if (prereleaseBuild) body.data.desktop.version = "0.10.261106-beta.1";
    if (refused) {
      body.data.host.cli.runnable = false;
      body.data.host.harnesses.find((item) => item.id === "codex").plugin = { state: "missing" };
      Object.assign(
        body.data.host.harnesses.find((item) => item.id === "claude"),
        { installed: true, runnable: true, plugin: { state: "missing" } },
      );
    }
    await route.fulfill({ response, json: body });
  });
  const status = page.locator("#desktop-update-status");
  /** The page reads the state again each second while something runs, and after each thing done on it. */
  const busy = () => ["checking", "downloading"].includes(update.state);
  const readAgain = async (following) => {
    if (following) return page.clock.fastForward(1000);
    await updates.selectOption((await updates.inputValue()) === "stable" ? "prerelease" : "stable");
  };
  await readAgain(false);
  await expect(status).toHaveAttribute("role", "status");
  await expect(status).toHaveText("Checking for updates…");
  await status.evaluate((element) => {
    element.dataset.sameNode = "yes";
  });
  const version = "0.10.261106";
  // Strings, so the comparison ignores how the template wraps its lines.
  for (const [next, text] of [
    [{ state: "downloading", version }, "Downloading version 0.10.261106. It installs when you quit AKM Desktop."],
    [{ state: "downloaded", version }, "Version 0.10.261106 is ready. It installs when you quit AKM Desktop."],
    [{ state: "error", during: "download", version, error: "disk full" }, "Could not download version 0.10.261106."],
    [{ state: "error", during: "check", error: "offline" }, "Could not check for updates."],
    // Why this copy does not update is the state, said once.
    [{ state: "unsupported", reason: "off" }, "Update checks are turned off by AKM_DESKTOP_UPDATES=off."],
    [{ state: "unsupported", reason: "not-appimage" }, "On Linux, only the AppImage updates itself."],
    [{ state: "unsupported", reason: "development" }, "A development run does not update itself."],
    [{ state: "current" }, "Up to date"],
    [{ state: "available", version }, "Version 0.10.261106 is available."],
  ]) {
    const following = busy();
    update = { ...next, channel: "stable" };
    await readAgain(following);
    await expect(status).toContainText(text);
    assert.equal(await status.getAttribute("data-same-node"), "yes", `${next.state}: the same live region`);
  }
  await expect(page.getByRole("link", { name: "Download version 0.10.261106", exact: true })).toHaveAttribute(
    "href",
    "https://github.com/itlackey/akm/releases/tag/v0.10.261106",
  );
  // Nothing runs, so nothing is asked.
  let asked = 0;
  const count = (request) => (asked += Number(request.url().endsWith("/api/desktop/software")));
  page.on("request", count);
  await page.clock.fastForward(30_000);
  await page.waitForLoadState("networkidle");
  page.off("request", count);
  assert.equal(asked, 0);
  // A prerelease build that follows stable releases: the note that it is never downgraded is the select's description.
  prereleaseBuild = true;
  await updates.selectOption("prerelease");
  await updates.selectOption("stable");
  await expect(updates).toHaveAccessibleDescription(/never replaced by an older one/);
  unverifiedTarget = true;
  await readAgain(false);
  const installUpdate = page.getByRole("button", { name: "Update akm and plugins", exact: true });
  await expect(installUpdate).toBeDisabled();
  await expect(installUpdate).toHaveAccessibleDescription(/could not/);
  // Verified, and akm and the plugin are already the newest: nothing is left to press.
  unverifiedTarget = false;
  await readAgain(false);
  await expect(installUpdate).toHaveCount(0);
  // A row's version is the build its sentence is about, and the sentence is one state: an OpenCode plugin akm read
  // says only that, and a Claude Code plugin with an older installation in a project shows that one.
  otherAgents = true;
  await readAgain(false);
  await expect(rows.filter({ hasText: "OpenCode" })).toHaveText(/^\s*OpenCode\s*0\.10\.261105\s*Up to date\.\s*$/);
  await expect(rows.filter({ hasText: "Claude Code" })).toHaveText(
    /^\s*Claude Code\s*0\.10\.100\s*Update installs 0\.10\.200\.\s*$/,
  );
  await expect(installUpdate).toBeEnabled();
  otherAgents = false;
  await readAgain(false);
  // An install the host will refuse is not a dead button (it used to be disabled with no reason given when the host
  // CLI could not run): it is operable, the reason arrives as an alert, and focus stays on the button.
  refused = true;
  await readAgain(false);
  const again = page.getByRole("button", { name: "Install plugin for Codex", exact: true });
  await again.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Nothing was changed." })).toBeVisible();
  await expect(again).toBeFocused();
  // The longest install button fits the narrowest supported width: its name wraps instead of widening the page.
  await page.setViewportSize({ width: 320, height: 740 });
  await expect(page.getByRole("button", { name: "Install plugin for Claude Code", exact: true })).toBeVisible();
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
    "No horizontal overflow at 320",
  );
  // The server stops before the browser closes, so a software read still in flight would reach the route above after
  // the server has gone and its route.fetch() would reject with nothing to catch it.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
