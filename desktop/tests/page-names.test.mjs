// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PARAM_VALUES, USAGE_PAGES, usagePage } from "../src/lib/page-names.ts";

const routes = fileURLToPath(new URL("../src/routes", import.meta.url));

/** Every page route id in src/routes, as SvelteKit names it (`/settings/[section=settingsSection]`). */
function pageRoutes(dir = routes) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === "api" ? [] : pageRoutes(path.join(dir, entry.name));
    return entry.name === "+page.svelte" || entry.name === "+page.ts"
      ? [`/${path.relative(routes, dir).split(path.sep).join("/")}`.replace(/\/$/, "") || "/"]
      : [];
  });
}

test("a page is named by its route and closed values; a free value is never in the name", () => {
  assert.equal(usagePage("/", {}), "home");
  assert.equal(usagePage("/library/(asset)/files/(folder)", {}), "library/files");
  assert.equal(usagePage("/settings/[section=settingsSection]", { section: "bundles" }), "settings/bundles");
  assert.equal(usagePage("/review/[[id]]", { id: "a-proposal-id" }), "review");
  assert.equal(usagePage("/projects/[[name]]/[[sub=projectSub]]", { name: "acme", sub: "edit" }), "projects/edit");
  assert.equal(usagePage("/projects/[[name]]/[[sub=projectSub]]", { name: "acme" }), "projects");
});

test("every page of every route, with every closed value, has a name the counts take", () => {
  const ids = [...new Set(pageRoutes())];
  assert.ok(ids.includes("/settings/[section=settingsSection]"), ids.join(", "));
  for (const id of ids) {
    const closed = /\[\[?(\w+)=(\w+)\]\]?/.exec(id);
    const values = closed ? PARAM_VALUES[closed[2]] : [undefined];
    assert.ok(values, `no values for ${id}`);
    for (const value of values) {
      const name = usagePage(id, closed ? { [closed[1]]: value } : {});
      assert.ok(USAGE_PAGES.has(name), `${id} → ${name}`);
      assert.match(name, /^[a-z-]+(\/[a-z-]+)?$/);
      assert.ok(`desktop page ${name}`.length <= 40, name);
    }
  }
});
