// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Answer } from "../answers.svelte";
import { api, type PostResult } from "../client";
import { renameBundle } from "../drafts";
import { semanticState } from "../settings-presenter";
import { isUnconfigured, type Starter } from "../setup-model";

/** What the shell shows on every page, asked once for all of them. */
const desktop = new Answer((signal) => api("/desktop", {}, signal));
const preferences = new Answer((signal) => api("/desktop/preferences", {}, signal));
/** Without what git says of each bundle: that takes several commands a bundle (`gitOf`). */
const listing = new Answer((signal) => api("/bundles", { git: "false" }, signal));

export function askDesktop() {
  desktop.revisit();
  return desktop;
}
export function askPreferences() {
  preferences.revisit();
  return preferences;
}
/** The bundle list for a page's `load`. The shell and the page that asks for it while it is read share one answer. */
export function askBundles() {
  listing.revisit();
  return listing;
}
/** Settles when the bundle list has been read, for a page's `load` that needs a bundle from it. */
export const bundlesRead = (): Promise<void> => (listing.current ? listing.shown() : listing.revisit());

const THEME = "akm-ui-theme";
function storedTheme(): string {
  try {
    const saved = localStorage.getItem(THEME);
    if (saved && ["light", "dark", "system"].includes(saved)) return saved;
  } catch {
    /* System is the default. */
  }
  return "system";
}

/** Workspace-wide state the shell and the sections share. Per-view state stays in the page. */
class Workspace {
  readonly bundles = $derived(listing.current?.bundles ?? []);
  /** Where akm sends new content when no bundle is named: its own answer, empty when none resolves. */
  readonly defaultWriteTarget = $derived(listing.current?.writeTarget.name ?? "");
  /** The one to open when none is named: that of new content. */
  readonly firstBundle = $derived(this.defaultWriteTarget || (this.bundles.find((one) => one.enabled)?.name ?? ""));
  /** The starter bundle as akm reports it; null until the bundle list has been read. */
  readonly starter: Starter | null = $derived(listing.current?.starter ?? null);
  /** Nothing is configured: no bundle and no working library, so first-run setup is what comes next. */
  readonly unconfigured = $derived(listing.current !== undefined && isUnconfigured(listing.current));
  /** Whether search by meaning works; null until the bundle list has been read. */
  readonly semantic = $derived(listing.current ? semanticState(listing.current.index) : null);
  /** The saved one; until it has been read, the one this browser kept. */
  theme = $derived(preferences.current?.theme ?? storedTheme());
  /** The app runs in the Electron shell, which can show a file in the system file manager. */
  readonly native = $derived(desktop.current?.native ?? false);
  /**
   * A form with unsaved changes that is not a Library draft (Projects, Connections, a bundle): while `dirty`, leaving by
   * navigation, Back/Forward or closing the window asks first. `what` is the sentence the dialog shows. `configuration`
   * is for Settings → Configuration, which keeps what was typed while any part of Settings is open: leaving Settings asks.
   */
  guard = $state({ dirty: false, what: "", configuration: false });
  /** What the open page calls the thing it shows (`nameOpened`), for the window's title. */
  opened = $state("");
  /** Projects renamed in this session, old name to new, so Back to an old page finds the project. */
  renamedProjects = $state<Record<string, string>>({});
  /** Where each section was last left, so the primary navigation returns to it. */
  sectionHref = $state<Record<string, string>>({
    Home: "/",
    Library: "/library/search",
    Projects: "/projects",
    Review: "/review",
    Activity: "/activity/health",
    Settings: "/settings/bundles",
  });
}
export const workspace = new Workspace();

/** Without a library the other sections have nothing to show, so they lead to the setup that makes one. */
export const needsLibrary = (section: string) => workspace.unconfigured && section !== "settings";

/** The page's name for the one thing it shows, "" until it knows: `nameOpened(() => run?.name ?? "")`. */
export function nameOpened(name: () => string) {
  $effect(() => {
    workspace.opened = name();
    return () => {
      workspace.opened = "";
    };
  });
}

/** After something changed a bundle, or what akm holds of one. A list that cannot be read says so where it is shown. */
export const refreshBundles = () => listing.refresh();
/** The list as a change that akm saved leaves it. */
export const bundlesSaved = (list: PostResult<"/bundles/settings">["bundles"]) => listing.take(list);

export function applyTheme() {
  const root = document.documentElement;
  if (workspace.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = workspace.theme;
  try {
    localStorage.setItem(THEME, workspace.theme);
  } catch {
    /* the window preference still works */
  }
}

/** A removed bundle leaves the list at once; akm's next answer confirms it. */
export function bundleRemoved(name: string) {
  const list = listing.current;
  if (list) listing.current = { ...list, bundles: list.bundles.filter((bundle) => bundle.name !== name) };
}

/** A renamed bundle keeps its drafts, and Library returns to a location that exists. */
export function bundleRenamed(oldName: string, name: string) {
  renameBundle(oldName, name);
  workspace.sectionHref.Library = `/library/files?${new URLSearchParams({ bundle: name })}`;
}
