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

export async function refreshBundles() {
  // Git is asked about one bundle, by the page that shows what it says.
  const data = await api("/bundles", { git: "false" });
  workspace.bundles = data.bundles;
  workspace.unconfigured = isUnconfigured(data);
  // Where akm sends new content when no bundle is named: its own answer, empty when none resolves.
  workspace.defaultWriteTarget = data.writeTarget.name ?? "";
  workspace.starter = data.starter;
  workspace.semantic = semanticState(data.index);
}

let firstRead: Promise<void> | undefined;
/** The bundle list, read once for the shell and for a page whose `load` needs it before the shell has started. */
export function bundlesRead(): Promise<void> {
  firstRead ??= refreshBundles().catch((cause) => {
    firstRead = undefined;
    throw cause;
  });
  return firstRead;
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
