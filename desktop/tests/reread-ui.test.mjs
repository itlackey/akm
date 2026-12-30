// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A page is read again whenever its window is opened again, and an action may end after its page was left or before the
// lists are read again. What a person was doing stays, and only the write decides whether something was saved.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { go, launchFixture, projectsAndConnections } from "./support.mjs";

let server, browser;
before(async () => {
  server = await launchFixture({ proposals: true, git: true, configureFixture: projectsAndConnections });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.stop();
});

const envelope = (data) => ({ json: { ok: true, data } });
const REFUSED = { status: 500, json: { ok: false, code: "INTERNAL", error: "The disk is full." } };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const button = (page, name) => page.getByRole("button", { name, exact: true });
const said = (page, text) => page.locator("[data-toast]").filter({ hasText: text });
const url = (address) => (now) => now.pathname + now.search === address;

/** A page of the running app at `address`. Nothing it does may throw. */
async function visit(t, address, prepare) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const thrown = [];
  page.on("pageerror", (error) => thrown.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(thrown, []);
  });
  await prepare?.(page);
  await page.goto(server.url);
  await page.goto(server.origin + address);
  await page.waitForLoadState("networkidle");
  return page;
}
/** The window is opened again: everything on the page is read again. */
async function comeBack(page) {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await pause(200);
  await page.waitForLoadState("networkidle");
}
/** Holds the requests that `match`, until the function it returns is called. */
async function hold(page, match, answer = (route) => route.continue()) {
  let release;
  const until = new Promise((resolve) => (release = resolve));
  await page.route(match, async (route) => {
    await until;
    await answer(route);
  });
  return release;
}
/** akm's answer to a change it saved: with the config and the bundles as they are, after `change` when it is given. */
async function saved(page, change = () => {}) {
  const read = async (address) => (await (await page.request.get(`${server.origin}/api${address}`)).json()).data;
  const answer = { saved: true, config: await read("/config"), bundles: await read("/bundles?git=false") };
  change(answer);
  return envelope(answer);
}
const api = (path) => (address) => address.pathname === `/api${path}`;

test("a warning about the preferences is said once, and stays away when it is dismissed", async (t) => {
  for (const [title, answer] of [
    [
      "Saved preferences could not be read",
      envelope({ theme: "system", unreadable: { path: "/p.json", error: "It is not JSON." } }),
    ],
    ["Saved appearance could not be loaded", REFUSED],
  ]) {
    const page = await visit(t, "/projects", (page) =>
      page.route(api("/desktop/preferences"), (route) => route.fulfill(answer)),
    );
    await expect(said(page, title)).toHaveCount(1);
    await button(page, "Dismiss notification").click();
    await expect(said(page, title)).toHaveCount(0);
    await comeBack(page);
    await expect(said(page, title)).toHaveCount(0);
  }
});

const FORMS = [
  ["Configuration", "/settings/config?section=library-settings", "Archive undecided changes after (days)", "3"],
  ["a project", "/projects/docs", "Channel", "synthetic"],
  ["a new project", "/projects?add", "Name", "fresh"],
  ["a connection", "/settings/connections?name=lab", "Model 1", "mid-2"],
  ["a bundle", "/settings/bundles?manage=personal", "Name", "renamed"],
  ["a new bundle", "/settings/bundles?add", "Location", "~/notes"],
  ["Setup", "/setup", "Search your library", "post"],
];
for (const [name, address, label, text] of FORMS)
  test(`${name}: a field being typed in keeps its text and the caret when the page is read again`, async (t) => {
    const page = await visit(t, address);
    const step = page.getByRole("button", { name: "Check that it works" });
    if (address === "/setup" && !(await page.getByLabel(label).isVisible())) await step.click();
    const field = page.getByLabel(label, { exact: true }).last();
    await field.fill(text);
    // Another answer than before, and late: something else in akm's settings changed meanwhile.
    await page.route(api("/config"), async (route) => {
      const response = await route.fetch();
      await pause(100);
      await route.fulfill({ response, body: (await response.text()).replaceAll("127.0.0.1:9/lab", "127.0.0.1:9/lb") });
    });
    await field.press("ArrowLeft");
    await comeBack(page);
    await comeBack(page);
    await expect(field).toBeFocused();
    await page.keyboard.type("7");
    await expect(field).toHaveValue(`${text.slice(0, -1)}7${text.at(-1)}`);
  });

test("a refusal stays on the page when the page is read again", async (t) => {
  for (const [address, label, value, save, write, message] of [
    ["/projects/docs", "Channel", "x", "Save project", "/config/projects", "The project was not saved"],
    ["/settings/connections?name=lab", "Model 1", "x", "Save connection", "/config/connections/save", /not saved/],
    [
      "/settings/config?section=library-settings",
      "Archive undecided changes after (days)",
      "3",
      "Save changes",
      "/config/set",
      "The change was not saved",
    ],
    ["/settings/bundles?add", "Location", "~/x", "Add bundle", "/bundles/add", "The bundle was not added"],
  ]) {
    const page = await visit(t, address, (page) => page.route(api(write), (route) => route.fulfill(REFUSED)));
    await page.getByLabel(label, { exact: true }).fill(value);
    await button(page, save).click();
    const refusal = page.getByRole("alert").filter({ hasText: message });
    await expect(refusal, address).toBeVisible();
    await comeBack(page);
    await expect(refusal, address).toBeVisible();
    await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
  }
});

test("a dialog stays open, with the focus in it, when the page is read again", async (t) => {
  for (const [address, opens] of [
    ["/projects/docs", "Remove project…"],
    ["/settings/connections?name=lab", "Remove connection…"],
    ["/settings/bundles?manage=personal", "Remove bundle…"],
  ]) {
    const page = await visit(t, address);
    await button(page, opens).click();
    const cancel = page.locator("dialog[open]").getByRole("button").first();
    await cancel.focus();
    await comeBack(page);
    await expect(cancel, address).toBeFocused();
  }
});

/** The pending list without the changes in `gone`, `ms` late: they were decided in another window. */
const decidedElsewhere = (page, gone, ms = 0) =>
  page.route(api("/proposals"), async (route) => {
    const response = await route.fetch();
    const { data } = await response.json();
    const proposals = data.proposals.filter((one) => !gone.includes(one.id));
    await pause(ms);
    await route.fulfill(envelope({ ...data, proposals, totalCount: proposals.length, fullCount: proposals.length }));
  });
const rows = (page) => page.locator(".review-list").getByRole("link");
const idOf = async (row) => (await row.getAttribute("href")).split("/").at(-1).split("?")[0];
const marked = (page) => page.locator('.review-list a[aria-current="true"]');
const title = (page) => page.getByRole("region", { name: "Selected change" }).getByRole("heading", { level: 2 });

test("Review: a change rejected in a terminal does not open, however late the list comes", async (t) => {
  const page = await visit(t, "/review");
  const first = await idOf(rows(page).first());
  const next = await idOf(rows(page).nth(1));
  const nextTitle = await rows(page).nth(1).locator("strong").innerText();
  await go(page, "/projects");
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  await decidedElsewhere(page, [first], 400);
  await go(page, "/review");
  await expect(rows(page).first()).toHaveAttribute("href", new RegExp(next));
  await expect(marked(page)).toHaveAttribute("href", new RegExp(next));
  await expect(title(page)).toHaveText(nextTitle);
});

test("Review: the change that is read stays open while the list holds it, and gives way to the next one", async (t) => {
  const page = await visit(t, "/review");
  const ids = [await idOf(rows(page).nth(0)), await idOf(rows(page).nth(1)), await idOf(rows(page).nth(2))];
  // A change that came in meanwhile stands first; the one being read is still open.
  await page.route(api("/proposals"), async (route) => {
    const response = await route.fetch();
    const { data } = await response.json();
    await route.fulfill(envelope({ ...data, proposals: [data.proposals[2], ...data.proposals.toSpliced(2, 1)] }));
  });
  await comeBack(page);
  await expect(rows(page).first()).toHaveAttribute("href", new RegExp(ids[2]));
  await expect(marked(page)).toHaveAttribute("href", new RegExp(ids[0]));
  await page.unrouteAll();
  await comeBack(page);
  await decidedElsewhere(page, [ids[0]]);
  await comeBack(page);
  await expect(marked(page)).toHaveAttribute("href", new RegExp(ids[1]));
});

test("Review: a list that is late, or cannot be read, shows no change of the list before it", async (t) => {
  const page = await visit(t, "/review");
  await expect(title(page)).toBeVisible();
  const release = await hold(
    page,
    (address) => api("/proposals")(address) && address.searchParams.get("status") === "recent",
    (route) => route.fulfill(REFUSED),
  );
  await page.getByRole("link", { name: "Recent decisions" }).click();
  await expect(page).toHaveURL(/status=recent/);
  await expect(button(page, "Accept change")).toHaveCount(0);
  release();
  await expect(page.getByRole("alert").filter({ hasText: "The disk is full." })).toBeVisible();
  await expect(button(page, "Accept change")).toHaveCount(0);
});

test("Review: a link to a change that is decided opens among the decisions, and draws no other list on its way", async (t) => {
  const page = await visit(t, "/review");
  const id = await idOf(rows(page).first());
  const post = (action, data) =>
    page.request.post(`${server.origin}/api/proposals/${id}/${action}`, { data, headers: { Origin: server.origin } });
  assert.equal((await post("reject", { reason: "Synthetic" })).status(), 200);
  // Every list the page draws on its way.
  await page.addInitScript(() => {
    const seen = new Set();
    globalThis.tabsSeen = seen;
    new MutationObserver(() => {
      const tab = document.querySelector('main [aria-current="page"]')?.textContent?.trim();
      if (tab) seen.add(tab);
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });
  await page.goto(`${server.origin}/review/${id}`);
  await expect(page).toHaveURL(/status=recent/);
  await expect(button(page, "Reopen change")).toBeVisible();
  assert.deepEqual(await page.evaluate(() => [...globalThis.tabsSeen]), ["Recent decisions"]);
  assert.equal((await post("reopen", {})).status(), 200);
});

test("a cold start of Home and of Review reads the list of what waits once", async (t) => {
  for (const address of ["/", "/review"]) {
    const page = await visit(t, "/projects");
    const asked = [];
    page.on("request", (request) => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname === "/api/proposals" && searchParams.get("status") === "pending") asked.push(pathname);
    });
    await page.goto(server.origin + address);
    await page.waitForLoadState("networkidle");
    assert.equal(asked.length, 1, address);
  }
});

test("Review: while another change is on its way, nothing is decided about the one before it", async (t) => {
  const page = await visit(t, "/projects");
  const list = await page.request.get(`${server.origin}/api/proposals?status=pending`);
  const { proposals } = (await list.json()).data;
  const idFor = (ref) => proposals.find((one) => one.ref.endsWith(ref)).id;
  // Its text is late, also when the page reads it ahead, so the click on it has to wait.
  const release = await hold(page, api(`/proposals/${idFor("review-example")}`));
  const decided = [];
  await page.route(/\/api\/proposals\/[^/]+\/(accept|reject)$/, (route) => {
    decided.push(route.request().url());
    return route.fulfill(REFUSED);
  });
  // An update: accepting one asks nothing first.
  await go(page, `/review/${idFor("restore-laptop")}`);
  await expect(title(page)).toHaveText("Restore a laptop");
  await expect(button(page, "Accept change")).toBeEnabled();
  await page.evaluate(async () => {
    const named = (name) => [...document.querySelectorAll("button")].find((one) => one.textContent.startsWith(name));
    [...document.querySelectorAll(".review-list a")].find((one) => one.textContent.includes("Review example")).click();
    await new Promise((resolve) => setTimeout(resolve, 30));
    named("Accept change").click();
    named("Reject change").click();
  });
  await expect(page).toHaveURL(new RegExp(idFor("review-example")));
  release();
  await expect(title(page)).toHaveText("Review example");
  assert.deepEqual(decided, []);
  await button(page, "Reject change").click();
  await expect(page.getByRole("dialog", { name: "Reject Review example?" })).toBeVisible();
});

test("Review: a reason being written stays with its change, which stays open until the dialog is closed", async (t) => {
  const page = await visit(t, "/review");
  const first = await idOf(rows(page).first());
  const next = await idOf(rows(page).nth(1));
  await button(page, "Reject change").click();
  const dialog = page.locator("dialog[open]");
  const question = await dialog.getByRole("heading").innerText();
  await dialog.getByRole("radio", { name: "Wrong" }).check();
  const reason = dialog.getByRole("textbox");
  await reason.fill("The port is 5433");
  await comeBack(page);
  await expect(reason).toBeFocused();
  await decidedElsewhere(page, [first]);
  await comeBack(page);
  await expect(reason).toBeFocused();
  await expect(reason).toHaveValue("The port is 5433");
  await expect(dialog.getByRole("heading")).toHaveText(question);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(marked(page)).toHaveAttribute("href", new RegExp(next));
});

test("Review: a decision that ends after the person has moved on takes them nowhere", async (t) => {
  for (const [start, leave, stays] of [
    ["/review", "/activity/runs", "/activity/runs"],
    ["named", "/activity/runs", "/activity/runs"],
    ["named", "third", "third"],
  ]) {
    const page = await visit(t, "/review");
    const [first, third] = [await idOf(rows(page).first()), await idOf(rows(page).nth(2))];
    if (start === "named") await rows(page).first().click();
    const receipt = { proposal: { id: first, revertable: false }, results: [] };
    const release = await hold(page, /\/api\/proposals\/[^/]+\/reject$/, (route) => route.fulfill(envelope(receipt)));
    await button(page, "Reject change").click();
    const dialog = page.locator("dialog[open]");
    await dialog.getByRole("radio", { name: "Wrong" }).check();
    await dialog.getByRole("button", { name: "Reject change" }).click();
    const [to, there] = [leave, stays].map((one) => (one === "third" ? `/review/${third}` : one));
    await go(page, to);
    await page.waitForURL(url(there));
    release();
    await expect(said(page, "rejected")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await pause(300);
    assert.equal(new URL(page.url()).pathname, there);
    await expect(said(page, "did not refresh")).toHaveCount(0);
  }
});

test("Review: the next change opens as soon as a decision is made, before the lists are read again", async (t) => {
  const page = await visit(t, "/review");
  const first = await idOf(rows(page).first());
  const nextTitle = await rows(page).nth(1).locator("strong").innerText();
  await rows(page).first().click();
  await page.route(/\/api\/proposals\/[^/]+\/reject$/, (route) =>
    route.fulfill(envelope({ proposal: { id: first, revertable: false }, results: [] })),
  );
  const release = await hold(page, api("/proposals"), (route) => route.fulfill(REFUSED));
  await button(page, "Reject change").click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByRole("radio", { name: "Wrong" }).check();
  await dialog.getByRole("button", { name: "Reject change" }).click();
  await expect(title(page)).toHaveText(nextTitle, { timeout: 1500 });
  await expect(title(page)).toBeFocused();
  await expect(page.locator(`.review-list a[href*="${first}"]`)).toHaveCount(0);
  // The decision is saved, whatever becomes of the list.
  release();
  await expect(said(page, "The list did not refresh")).toBeVisible();
  await expect(page.getByText("The change was not rejected")).toHaveCount(0);
});

test("Projects and Settings: an action that ends after its page was left takes nobody back", async (t) => {
  for (const [address, write, act, message] of [
    [
      "/projects?add",
      "/config/projects",
      async (page) => {
        await page.getByLabel("Name", { exact: true }).fill("later");
        await page.getByLabel("Folders", { exact: true }).fill("/work/later");
        await button(page, "Add project").click();
      },
      "Project “later” added",
    ],
    [
      "/settings/bundles?add",
      "/bundles/add",
      async (page) => {
        await page.getByLabel("Location").fill("~/later");
        await button(page, "Add bundle").click();
      },
      "Bundle added",
    ],
    [
      "/settings/connections?name=lab",
      "/config/connections/save",
      async (page) => {
        await page.getByLabel("Model 1", { exact: true }).fill("mid-3");
        await button(page, "Save connection").click();
      },
      "Connection “lab” saved",
    ],
  ]) {
    const page = await visit(t, address);
    const release = await hold(page, api(write), async (route) => route.fulfill(await saved(page)));
    await act(page);
    await go(page, "/activity/runs");
    // A form that is not saved yet asks first.
    const discard = button(page, "Discard changes");
    await pause(300);
    if (await discard.isVisible()) await discard.click();
    await page.waitForURL(url("/activity/runs"));
    release();
    await expect(said(page, message), address).toBeVisible();
    await page.waitForLoadState("networkidle");
    await pause(300);
    assert.equal(new URL(page.url()).pathname, "/activity/runs", address);
  }
});

test("what was removed leaves its list at once, before akm's list is read again", async (t) => {
  for (const [address, list, name, opens, confirm, write, reads] of [
    ["/projects/docs", "/projects", "docs", "Remove project…", "Remove project", "/config/projects", "/config"],
    [
      "/settings/connections?name=lab",
      "/settings/connections",
      "lab",
      "Remove connection…",
      "Remove connection",
      "/config/connections/remove",
      "/config",
    ],
    [
      "/settings/bundles?manage=shared",
      "/settings/bundles",
      "shared",
      "Remove bundle…",
      "Remove bundle",
      "/bundles/remove",
      "/bundles",
    ],
  ]) {
    const page = await visit(t, address);
    const removed = await saved(page, (answer) => {
      answer.references = [];
      delete answer.config.config.projects[name];
      answer.config.connections = answer.config.connections.filter((one) => one.name !== name);
    });
    await page.route(api(write), (route) => route.fulfill(removed));
    const release = await hold(page, api(reads));
    await button(page, opens).click();
    await page.locator("dialog[open]").getByRole("button", { name: confirm }).click();
    await expect(said(page, `“${name}” removed`), address).toBeVisible();
    await expect(page).toHaveURL(server.origin + list);
    await expect(page.locator("main table a").first()).toBeVisible();
    await expect(page.locator("main table").getByRole("link", { name, exact: true })).toHaveCount(0, { timeout: 1 });
    release();
  }
});

test("Settings: what was saved is saved, also when it cannot be read again", async (t) => {
  for (const [address, act, write, message] of [
    [
      "/settings/config?section=library-settings",
      async (page) => {
        await page.getByLabel("Archive undecided changes after (days)").fill("30");
        await button(page, "Save changes").click();
      },
      "/config/set",
      "Settings saved",
    ],
    [
      "/settings/config?section=search-settings",
      async (page) => {
        await page.getByLabel("Use semantic search").click();
        await button(page, "Save changes").click();
      },
      /\/config\/(set|embedding)$/,
      "Settings saved",
    ],
    [
      "/settings/bundles?manage=shared",
      async (page) => {
        await page.getByLabel("akm uses this bundle").click();
        await button(page, "Save changes").click();
      },
      "/bundles/settings",
      "Bundle “shared” saved",
    ],
    [
      "/settings/bundles?manage=shared",
      (page) => button(page, "Update").click(),
      "/bundles/update",
      "Bundle “shared” updated",
    ],
    [
      "/settings/bundles?add",
      async (page) => {
        await page.getByLabel("Location").fill("~/more");
        await button(page, "Add bundle").click();
      },
      "/bundles/add",
      "Bundle added",
    ],
  ]) {
    const page = await visit(t, address);
    const answer = await saved(page);
    await page.route(typeof write === "string" ? api(write) : write, (route) => route.fulfill(answer));
    for (const read of ["/bundles", "/config"]) await page.route(api(read), (route) => route.fulfill(REFUSED));
    await act(page);
    await expect(said(page, message), address).toBeVisible();
    await expect(page.getByText(/was not (saved|added|updated)/), address).toHaveCount(0);
    // The settings of a bundle come back with the save; there is nothing to read again.
    if (write === "/bundles/settings") continue;
    // What could not be read again is an error of its own, with the way to try again.
    await expect(page.getByRole("alert").filter({ hasText: "The disk is full." }).first(), address).toBeVisible();
  }
});

test("Projects and Settings: an action that fails after its page was left is still said", async (t) => {
  for (const [address, act, write, message] of [
    [
      "/projects?add",
      async (page) => {
        await page.getByLabel("Name", { exact: true }).fill("later");
        await page.getByLabel("Folders", { exact: true }).fill("/work/later");
        await button(page, "Add project").click();
      },
      "/config/projects",
      "Project “later” not saved",
    ],
    [
      "/settings/connections?name=lab",
      async (page) => {
        await page.getByLabel("Model 1", { exact: true }).fill("mid-3");
        await button(page, "Save connection").click();
      },
      "/config/connections/save",
      "Connection “lab” not saved",
    ],
    [
      "/settings/bundles?add",
      async (page) => {
        await page.getByLabel("Location").fill("github:some/repository");
        await button(page, "Add bundle").click();
      },
      "/bundles/add",
      "The bundle was not added",
    ],
    [
      "/settings/bundles?manage=shared",
      (page) => button(page, "Update").click(),
      "/bundles/update",
      "Bundle “shared” not updated",
    ],
    [
      "/settings/bundles?manage=shared",
      async (page) => {
        await page.getByLabel("akm uses this bundle").uncheck();
        await button(page, "Save changes").click();
      },
      "/bundles/settings",
      "Bundle “shared” not saved",
    ],
    [
      "/settings/config",
      async (page) => {
        await page.getByLabel("Archive undecided changes after (days)").fill("30");
        await button(page, "Save changes").click();
      },
      "/config/set",
      "Settings not saved",
    ],
  ]) {
    const page = await visit(t, address);
    const fail = await hold(page, api(write), (route) => route.fulfill(REFUSED));
    await act(page);
    await page.getByRole("link", { name: "Review", exact: false }).first().click();
    await expect(page).toHaveURL(/\/review/);
    fail();
    await expect(said(page, message), address).toContainText("The disk is full.");
  }
});

test("Settings: an action that ends on another visit to its page leaves that visit alone", async (t) => {
  const page = await visit(t, "/settings/bundles?add");
  const end = await hold(page, api("/bundles/add"), (route) => route.fulfill(envelope({})));
  await page.getByLabel("Location").fill("github:some/repository");
  await button(page, "Add bundle").click();
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(page).toHaveURL(/projects/);
  await go(page, "/settings/bundles?add");
  await page.getByLabel("Location").fill("~/another");
  end();
  await expect(said(page, "Bundle added")).toBeVisible();
  await pause(300);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.getByLabel("Location")).toHaveValue("~/another");
});

test("Configuration: whichever answer is missing says why, and Try again opens the page", async (t) => {
  for (const missing of ["/bundles", "/config"]) {
    const page = await visit(t, "/settings/config", (page) =>
      page.route(api(missing), (route) => route.fulfill(REFUSED)),
    );
    const failure = page.getByRole("alert").filter({ hasText: "Settings could not load" });
    await expect(failure, missing).toBeVisible();
    await page.unrouteAll();
    await button(page, "Try again").first().click();
    await expect(page.getByLabel("Archive undecided changes after (days)"), missing).toBeVisible();
    await expect(failure, missing).toHaveCount(0);
  }
});

test("Software: the end of an action is shown also when every answer takes over a second", async (t) => {
  let phase = "installing";
  const page = await visit(t, "/projects");
  await page.route(api("/desktop/software"), async (route) => {
    const response = await route.fetch();
    const { data } = await response.json();
    const now = phase;
    await pause(1500);
    const host = { ...data.host, phase: now, action: now === "idle" ? undefined : "install-cli" };
    await route.fulfill(envelope({ ...data, host: { ...host, receipt: now === "idle" ? "akm is installed." : "" } }));
  });
  await go(page, "/settings/software");
  await expect(page.locator("main [aria-busy=true], main [role=status]").first()).toBeVisible({ timeout: 10000 });
  await pause(2500);
  phase = "idle";
  await expect(page.getByText("akm is installed.")).toBeVisible({ timeout: 6000 });
});

test("Settings: the list of bundles is read once, and git is asked only about the bundles on the page", async (t) => {
  const page = await visit(t, "/settings/bundles");
  await expect(page.getByRole("row", { name: /^personal/ })).toContainText(/file|Nothing|commit/);
  const asked = [];
  page.on("request", (request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith("/api/bundles")) asked.push(pathname + search);
  });
  await comeBack(page);
  assert.deepEqual(asked.sort(), ["/api/bundles/status?bundle=personal", "/api/bundles?git=false"]);
  asked.length = 0;
  await go(page, "/settings/bundles?add");
  await expect(page.getByLabel("Location")).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(asked, []);
});

test("Projects and Settings: a form shows what it saved as saved, also when akm can be asked nothing more", async (t) => {
  const unsaved = (page) => page.getByText(/\d+ unsaved changes?/);
  for (const [address, write, act, now] of [
    [
      "/projects/notes",
      "/config/projects",
      async (page) => {
        await page.getByLabel("Folders", { exact: true }).fill("/work/notes");
        await button(page, "Save project").click();
      },
      (page) => expect(page.getByLabel("Folders", { exact: true })).toHaveValue("/work/notes"),
    ],
    [
      "/settings/connections?name=lab",
      "/config/connections/save",
      async (page) => {
        await page.getByLabel("Model 1", { exact: true }).fill("mid-4");
        await button(page, "Save connection").click();
      },
      (page) => expect(page.getByLabel("Model 1", { exact: true })).toHaveValue("mid-4"),
    ],
    [
      "/settings/bundles?manage=shared",
      "/bundles/settings",
      async (page) => {
        await page.getByLabel("akm uses this bundle").uncheck();
        await button(page, "Save changes").click();
      },
      (page) => expect(page.getByLabel("akm uses this bundle")).not.toBeChecked(),
    ],
    [
      "/settings/config?section=library-settings",
      "/config/set",
      async (page) => {
        await page.getByLabel("Archive undecided changes after (days)").fill("31");
        await button(page, "Save changes").click();
      },
      (page) => expect(page.getByLabel("Archive undecided changes after (days)")).toHaveValue("31"),
    ],
    [
      "/settings/config?section=search-settings",
      "/config/set",
      async (page) => {
        await page.getByLabel("Use semantic search").click();
        await button(page, "Save changes").click();
      },
      (page) => expect(button(page, "Save changes")).toHaveCount(0),
    ],
  ]) {
    const page = await visit(t, address);
    for (const read of ["/bundles", "/config"]) await page.route(api(read), (route) => route.fulfill(REFUSED));
    const answered = page.waitForResponse((response) => api(write)(new URL(response.url())));
    await act(page);
    assert.equal((await answered).status(), 200, address);
    await expect(unsaved(page), address).toHaveCount(0);
    await now(page);
    await pause(200);
    await expect(unsaved(page), address).toHaveCount(0);
    // The save bar went, and the keyboard is still on the page.
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "BODY", address);
  }
});

test("Settings: a renamed bundle shows its new name, also when the list cannot be read again", async (t) => {
  const page = await visit(t, "/settings/bundles?manage=shared");
  t.after(() =>
    browser.newPage().then(async (other) => {
      await other.goto(server.url);
      await other.evaluate(() =>
        fetch("/api/bundles/rename", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ bundle: "team", name: "shared" }),
        }),
      );
      await other.close();
    }),
  );
  await page.route(api("/bundles"), (route) => route.fulfill(REFUSED));
  const release = await hold(page, api("/bundles/rename"));
  const name = page.getByLabel("Name", { exact: true });
  await name.fill("team");
  await button(page, "Save changes").click();
  // What akm is asked to plan is what the dialog asks about: the name cannot change in between.
  await expect(name).toBeDisabled();
  release();
  const question = page.getByRole("heading", { name: "Rename shared to team?" });
  await expect(question).toBeVisible();
  await button(page, "Cancel").click();
  await expect(name).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question).toBeVisible();
  await button(page, "Rename bundle").click();
  await expect(page).toHaveURL(url("/settings/bundles?manage=team"));
  await expect(name).toHaveValue("team");
  await expect(button(page, "Save changes")).toHaveCount(0);
});

test("Settings: a bundle's fields cannot change while they are being saved", async (t) => {
  const page = await visit(t, "/settings/bundles?manage=shared");
  const release = await hold(page, api("/bundles/settings"), async (route) => route.fulfill(await saved(page)));
  const fields = [page.getByLabel("Name", { exact: true }), page.getByLabel("akm uses this bundle")];
  await fields[1].click();
  await button(page, "Save changes").click();
  for (const field of fields) await expect(field).toBeDisabled();
  release();
  for (const field of fields) await expect(field).toBeEnabled();
});

test("Configuration: a section being saved hides neither another one's changes nor its own refusal", async (t) => {
  const page = await visit(t, "/settings/config?section=library-settings");
  const days = page.getByLabel("Archive undecided changes after (days)");
  const section = (name) => page.locator("main").getByRole("link", { name, exact: false });
  const refusal = page.getByText("The change was not saved");
  const typed = String(Number(await days.inputValue()) + 1);
  await days.fill(typed);
  await section("All settings").click();
  const release = await hold(page, api("/config/set"), (route) => route.fulfill(REFUSED));
  const form = page.locator('section[aria-labelledby="advanced-settings"] form');
  await form.locator("input").nth(0).fill("output.format");
  await form.locator("input").nth(1).fill("text");
  await form.getByRole("button", { name: "Save setting" }).click();
  for (const field of await form.locator("input").all()) await expect(field).toBeDisabled();
  const projects = page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: /^Projects/ });
  await projects.click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goBack();
  await expect(days).toHaveValue(typed);
  release();
  await expect(section("All settings")).toContainText("unsaved change");
  await expect(refusal).toHaveCount(0);
  await section("All settings").click();
  await expect(refusal).toBeVisible();
});

test("Projects and Settings: adding one says nothing about its name once it is saved", async (t) => {
  for (const [address, add, fill] of [
    [
      "/projects?add",
      "Add project",
      async (page) => {
        await page.getByLabel("Name", { exact: true }).fill("later");
        await page.getByLabel("Folders", { exact: true }).fill("/work/later");
      },
    ],
    [
      "/settings/connections?add",
      "Add connection",
      async (page) => {
        await page.getByLabel("Name", { exact: true }).fill("later");
        await page.getByLabel("Endpoint", { exact: true }).fill("http://127.0.0.1:9/v1");
        await page.getByLabel("Model", { exact: true }).fill("m");
      },
    ],
  ]) {
    const page = await visit(t, address);
    const alerts = await page.evaluateHandle(() => {
      const said = [];
      new MutationObserver(() => {
        for (const one of document.querySelectorAll("main [role=alert], main .field-error")) said.push(one.textContent);
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
      return said;
    });
    // The form stays while the page of what was added is on its way.
    await page.route(api("/projects/overview"), async (route) => {
      await pause(300);
      await route.continue();
    });
    await fill(page);
    await button(page, add).click();
    await expect(page.getByRole("heading", { level: 2, name: "later", exact: true })).toBeVisible();
    assert.deepEqual(await alerts.jsonValue(), [], address);
  }
});

test("on a first run nothing is read for Home before Setup opens", { timeout: 60000 }, async (t) => {
  const empty = await launchFixture({
    empty: true,
    configureFixture: async (fixture) => {
      await mkdir(path.join(fixture.root, "bin"));
      fixture.env.PATH = path.join(fixture.root, "bin");
    },
  });
  t.after(() => empty.stop());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  const asked = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await page.goto(empty.url);
  await expect(page.getByRole("heading", { name: "Set up akm", exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(
    asked.filter((one) => /^\/api\/(health|tasks|workflows|improve)/.test(one)),
    [],
  );
});
