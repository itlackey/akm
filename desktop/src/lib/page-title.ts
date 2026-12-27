// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The document title of every page: "<view> · <section> · AKM Desktop". After a navigation the route announcer reads
// the title out, so a view inside a section needs a title of its own for the change to be heard.

import { nameTitle } from "./format.ts";

const sections: Record<string, string> = {
  "": "Home",
  library: "Library",
  projects: "Projects",
  review: "Review",
  activity: "Activity",
  settings: "Settings",
  setup: "Set up",
};

/** What a title is made from: the path and the query of an address (a URL, or the read-only one Kit hands out). */
type Address = { pathname: string; searchParams: Pick<URLSearchParams, "get" | "getAll" | "has"> };

/** The views of an asset that are not its text. */
const assetViews: Record<string, string> = {
  related: "Related",
  history: "History",
  source: "Source",
  details: "Details",
  change: "Suggest a change",
};
const assetTitle = (ref: string, view: string) =>
  assetViews[view] ? `${assetViews[view]}, ${nameTitle(ref)}` : nameTitle(ref);
const fileName = (path: string) => path.split("/").at(-1) ?? "";

/** The name of the view an address shows inside its section; "" where the section is the whole page. */
export function viewTitle(url: Address): string {
  const [section = "", first = "", second = ""] = url.pathname.split("/").slice(1).map(decodeURIComponent);
  const query = url.searchParams;
  const ref = query.get("ref") ?? "";
  if (section === "library") {
    if (query.getAll("compare").length === 2) return "Compare assets";
    if (first === "edit") return `Edit ${ref ? nameTitle(ref) : fileName(query.get("file") ?? "")}`.trim();
    if (first === "new-sensitive") return query.get("kind") === "secret" ? "New secret" : "New environment file";
    const view = query.get("view") ?? "";
    if (first === "files") return ref ? assetTitle(ref, view) : fileName(query.get("file") ?? "") || "Files";
    if (first === "map") return "Map";
    if (ref) return assetTitle(ref, view);
    return query.get("tab") === "misses" ? "Searches with no results" : "Search";
  }
  if (section === "review")
    return first ? "Suggested change" : query.get("status") === "recent" ? "Recent decisions" : "Waiting";
  if (section === "activity") {
    // The names Activity gives its views.
    if (first === "improve") return "Improve impact";
    if (first === "history") return "Source history";
    if (first === "replay") return "Replay";
    const view = query.get("view") ?? "";
    return view === "runs" ? "Runs" : ["retrieval", "usage", "misses"].includes(view) ? "Usage & retrieval" : "Health";
  }
  if (section === "settings")
    return (
      { bundles: "Bundles and index", connections: "Connections", config: "Configuration", software: "Software" }[
        first
      ] ?? ""
    );
  if (section === "projects") {
    if (!first) return query.has("add") ? "Add a project" : "";
    return second === "edit" ? `Edit ${first}` : second ? `${first} assets` : first;
  }
  return "";
}

/** "<view> · <section> · AKM Desktop", without the view where the section is the whole page. */
export function pageTitle(url: Address): string {
  const section = sections[url.pathname.split("/")[1] ?? ""] ?? "Page not found";
  return [viewTitle(url), section, "AKM Desktop"].filter(Boolean).join(" · ");
}
