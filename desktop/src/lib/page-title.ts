// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The document title of every page: "<view> · <section> · AKM Desktop". After a navigation the route announcer reads
// the title out, so a view inside a section needs a title of its own for the change to be heard.

import { appHref } from "./client.ts";
import { nameTitle } from "./format.ts";
import { filesHref, parseFilesHref } from "./library-files-model.ts";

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

/** The views of each section, in the order of its tabs; the first one opens where an address names none. */
const sectionViews: Record<string, { name: string; path: string }[]> = {
  library: [
    { name: "Search", path: "/library/search" },
    { name: "Files", path: "/library/files" },
    { name: "Map", path: "/library/map" },
  ],
  review: [
    { name: "Waiting", path: "/review?status=pending" },
    { name: "Recent decisions", path: "/review?status=recent" },
  ],
  activity: [
    { name: "Health", path: "/activity/health" },
    { name: "Runs", path: "/activity/runs" },
    { name: "Insights", path: "/activity/insights" },
    { name: "Replay", path: "/activity/replay" },
    { name: "Source history", path: "/activity/history" },
  ],
  settings: [
    { name: "Bundles", path: "/settings/bundles" },
    { name: "Connections", path: "/settings/connections" },
    { name: "Configuration", path: "/settings/config" },
    { name: "Software", path: "/settings/software" },
  ],
};
const openView = (section: string, path: string) =>
  sectionViews[section]?.find((view) => view.path === path) ?? sectionViews[section]?.[0];

/** The header of a section, for `PageHeader`: its title, its tabs and the open one, whose path is `path`. */
export const sectionHead = (section: string, path: string) => ({
  title: sections[section] ?? "",
  ...(sectionViews[section] && {
    tabs: sectionViews[section].map((view) => ({ name: view.name, href: appHref(view.path) })),
    current: openView(section, path)?.name,
  }),
});
/** The path of the tab an address belongs to. */
function tabPath({ pathname, searchParams }: Address): string {
  const [section = "", first = ""] = pathname.split("/").slice(1);
  if (section === "review") return `/review?status=${searchParams.get("status")}`;
  if (section === "activity" && first === "run") return "/activity/runs";
  return `/${section}/${["edit", "new-sensitive"].includes(first) ? "files" : first}`;
}

/** `address` when it is a page of this application, else "": what an address says to go back to can be written by anyone. */
export function ownPage(address: string | null): string {
  if (!address?.startsWith("/") || !URL.canParse(address, "http://akm")) return "";
  const { host, pathname, search } = new URL(address, "http://akm");
  // "/.//elsewhere" is on this host, but its path "//elsewhere" is another one.
  const own = host === "akm" && !pathname.startsWith("//") && Object.hasOwn(sections, pathname.split("/")[1]);
  return own ? pathname + search : "";
}
/**
 * The way back from an asset or a comparison: the page it was opened from (`returnTo`), by the name of its tab, or the
 * search. `href` is "" for the search, whose words and filters are in the address with the asset.
 */
export function wayBack({ pathname, searchParams }: Address): { label: string; href: string } {
  const href = ownPage(searchParams.get("returnTo"));
  const from = new URL(href || pathname, "http://akm");
  const section = from.pathname.split("/")[1];
  const tab = openView(section, tabPath(from))?.name;
  if (tab !== "Search") return { label: (section !== "review" && tab) || sections[section], href };
  return { label: from.pathname === "/library/search" ? "Search results" : "Search", href: "" };
}

/** The folder of what is edited: the way back from an editor that was opened in Files. */
export function editedIn({ searchParams }: Address): { label: string; href: string } {
  const files = parseFilesHref(ownPage(searchParams.get("returnTo")));
  const [bundle, place = ""] = (searchParams.get("ref") ?? "").split("//");
  const path = files?.get("path") ?? (searchParams.get("file") ?? place).split("/").slice(0, -1).join("/");
  const name = files?.get("bundle") || searchParams.get("bundle") || bundle;
  return { label: path.split("/").at(-1) || name, href: filesHref({ bundle: name, path }) };
}
/** What the editor calls the file: its name, or the last part of the asset's ref, which is known before it is read. */
export const editedName = ({ searchParams }: Address) =>
  fileName(searchParams.get("ref") || searchParams.get("file") || "");

/** The views of an asset that are not its text. */
const assetViews: Record<string, string> = {
  related: "Related",
  history: "History",
  source: "Source",
  details: "Details",
  change: "Correct a mistake",
};
const assetTitle = (name: string, view: string) => (assetViews[view] ? `${assetViews[view]}, ${name}` : name);
const fileName = (path: string) => path.split("/").at(-1) ?? "";

/**
 * The name of the view an address shows inside its section; "" where the section is the whole page. `opened` is the name
 * of the thing the page shows, once the page has read it (`nameOpened`): an address holds only a ref or an id.
 */
export function viewTitle(url: Address, opened = ""): string {
  const [section = "", first = ""] = url.pathname.split("/").slice(1).map(decodeURIComponent);
  const query = url.searchParams;
  const ref = query.get("ref") ?? "";
  const asset = opened || nameTitle(ref);
  if (section === "library") {
    if (query.getAll("compare").length === 2) return "Compare assets";
    if (first === "edit") return `Edit ${ref ? asset : fileName(query.get("file") ?? "")}`.trim();
    if (first === "new-sensitive") return query.get("kind") === "secret" ? "New secret" : "New environment file";
    const view = query.get("view") ?? "";
    if (first === "files") return ref ? assetTitle(asset, view) : fileName(query.get("file") ?? "") || "Files";
    if (first === "map") return "Map";
    if (ref) return assetTitle(asset, view);
    if (query.get("tab") === "misses") return "Searches with no results";
  }
  if (section === "review" && first) return opened || "Suggested change";
  if (section === "activity" && first === "run")
    return (
      opened ||
      query.get("task") ||
      (query.has("workflow") ? "Workflow run" : query.has("improve") ? "Improve run" : "Run")
    );
  if (section === "settings") {
    if (query.has("add") && first === "bundles") return "Add a bundle";
    if (query.has("add") && first === "connections") return "Add a connection";
    const name = query.get(first === "bundles" ? "manage" : "name");
    if (name && first !== "software") return name;
  }
  if (section === "projects") {
    if (!first) return query.has("add") ? "Add a project" : "";
    return first;
  }
  return openView(section, tabPath(url))?.name ?? "";
}

/** "<view> · <section> · AKM Desktop", without the view where the section is the whole page. */
export function pageTitle(url: Address, opened = ""): string {
  const section = sections[url.pathname.split("/")[1] ?? ""] ?? "Page not found";
  return [viewTitle(url, opened), section, "AKM Desktop"].filter(Boolean).join(" · ");
}

/** The header an address has before its page is there: that of its section, or the name of one opened thing and the way back. */
export function pageHead(url: Address): {
  title: string;
  titleHidden?: boolean;
  crumbs?: { label: string; href: string }[];
  compact?: boolean;
} {
  const [section = "", first = ""] = url.pathname.split("/").slice(1).map(decodeURIComponent);
  const back = (label: string, path: string) => ({ title: viewTitle(url), crumbs: [{ label, href: appHref(path) }] });
  if (section === "setup") return { title: "Set up akm" };
  if (!section) return { title: "Home", titleHidden: true };
  if (section === "library" && first === "edit") {
    const read = ownPage(url.searchParams.get("readingFrom"));
    const { label, href } = read ? wayBack(new URL(read, "http://akm")) : editedIn(url);
    return { title: editedName(url), compact: true, crumbs: [{ label, href: appHref(href || "/library/search") }] };
  }
  const head = sectionHead(section, tabPath(url));
  if (section === "library" && head.current === "Search" && viewTitle(url) !== "Search")
    return back(url.searchParams.has("tab") ? "Search" : wayBack(url).label, wayBack(url).href || "/library/search");
  if (section === "activity" && first === "run") return back("Runs", "/activity/runs");
  return head;
}
