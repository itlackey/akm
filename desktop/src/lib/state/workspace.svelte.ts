// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { api, apiState } from "../client";
import { renameBundle } from "../drafts";
import { semanticState } from "../settings-presenter";
import { isUnconfigured, type Starter } from "../setup-model";
import type { Bundle } from "../types";

/** Workspace-wide state the shell and the sections share. Per-view state stays in the page. */
export const workspace = $state({
  bundles: [] as Bundle[],
  defaultWriteTarget: "",
  /** The starter bundle as akm reports it; null until the bundle list has been read. */
  starter: null as Starter | null,
  /** Nothing is configured: no bundle and no working library, so first-run setup is what comes next. */
  unconfigured: false,
  /** Whether search by meaning works; null until the bundle list has been read. */
  semantic: null as ReturnType<typeof semanticState> | null,
  /** Bumped when the bundle list changes, so a view showing derived results knows to look again. */
  bundleRevision: 0,
  /** Pending proposals; null when the queue could not be read (not the same as zero). */
  pendingCount: null as number | null,
  theme: "system",
  /** The app runs in the Electron shell, which can show a file in the system file manager. */
  native: false,
  /**
   * A form with unsaved changes that is not a Library draft (Projects, Connections, a bundle): while `dirty`, leaving by
   * navigation, Back/Forward or closing the window asks first. `what` is the sentence the dialog shows. `configuration`
   * is for Settings → Configuration, which keeps what was typed while any part of Settings is open: leaving Settings asks.
   */
  guard: { dirty: false, what: "", configuration: false },
  /** What the open page calls the thing it shows (`nameOpened`), for the window's title. */
  opened: "",
  /** Projects renamed in this session, old name to new, so Back to an old page finds the project. */
  renamedProjects: {} as Record<string, string>,
  /** Where each section was last left, so the primary navigation returns to it. */
  sectionHref: {
    Home: "/",
    Library: "/library/search",
    Projects: "/projects",
    Review: "/review",
    Activity: "/activity/health",
    Settings: "/settings/bundles",
  } as Record<string, string>,
});

/** The page's name for the one thing it shows, "" until it knows: `nameOpened(() => run?.name ?? "")`. */
export function nameOpened(name: () => string) {
  $effect(() => {
    workspace.opened = name();
    return () => {
      workspace.opened = "";
    };
  });
}

export async function refreshPending() {
  try {
    workspace.pendingCount = (await apiState("/proposals", { status: "pending", limit: "1" })).fullCount;
  } catch {
    workspace.pendingCount = null;
  }
}

export async function refreshBundles(onlyIfChanged = false) {
  const data = await api("/bundles");
  // Where akm sends new content when no bundle is named: its own answer, empty when none resolves.
  const target = data.writeTarget.name ?? "";
  const changed =
    JSON.stringify(workspace.bundles) !== JSON.stringify(data.bundles) || workspace.defaultWriteTarget !== target;
  workspace.bundles = data.bundles;
  workspace.unconfigured = isUnconfigured(data);
  workspace.defaultWriteTarget = target;
  workspace.starter = data.starter;
  workspace.semantic = semanticState(data.index);
  if (!onlyIfChanged || changed) workspace.bundleRevision++;
}

export function applyTheme() {
  const root = document.documentElement;
  if (workspace.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = workspace.theme;
  try {
    localStorage.setItem("akm-ui-theme", workspace.theme);
  } catch {
    /* the window preference still works */
  }
}

/** A renamed bundle keeps its drafts, and Library returns to a location that exists. */
export function bundleRenamed(oldName: string, name: string) {
  renameBundle(oldName, name);
  workspace.sectionHref.Library = `/library/files?${new URLSearchParams({ bundle: name })}`;
}
