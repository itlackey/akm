// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomUUID } from "node:crypto";
import { plugins } from "akm-cli/workspace";
import { HostTools } from "./host-tools.js";
import { readPreferences, savedPluginChannel, savePreferences, type UpdateChannel } from "./preferences.js";

export const hostTools = new HostTools();
interface Waiting {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}
const pending = new Map<string, Waiting>();
/** Desktop's own update state, from the main process (electron-updater); absent in the web process. */
export interface UpdateState {
  state: string;
  version?: string;
  error?: string;
  /** Download progress, 0 to 100, while a release downloads. */
  percent?: number;
  /** What the error interrupted. */
  during?: "check" | "download";
  /** Why this run never checks. */
  reason?: "development" | "off" | "not-appimage";
  /** The release line followed: the saved choice, else the stage of the embedded version. */
  channel: "stable" | "prerelease";
}

export interface DesktopStatus {
  version?: string;
  update?: UpdateState;
  menu?: {
    supported: boolean;
    installed: boolean;
    busy: boolean;
    runningInstalledCopy?: boolean;
    replacesExistingCopy?: boolean;
    appImage?: string;
    error?: string;
  };
}

const native = () => Boolean(process.send) && process.env.AKM_DESKTOP_NATIVE === "1";
if (native())
  process.on("message", (message: { type?: string; id?: string; error?: string; data?: unknown }) => {
    if (message?.type !== "desktop-response" || !message.id) return;
    const item = pending.get(message.id);
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    pending.delete(message.id);
    if (message.error) item.reject(new Error(message.error));
    else item.resolve(message.data);
  });
/**
 * Ask Electron's main process for the app's version and menu-entry state, to install the menu entry, to pick a folder,
 * to show a file in the file manager, or to follow a release line for its own updates.
 */
export function desktopApp(): Promise<DesktopStatus>;
export function desktopApp(
  action: string,
  params?: { start?: string; path?: string; channel?: UpdateChannel | null },
): Promise<unknown>;
export function desktopApp(
  action = "status",
  params: { start?: string; path?: string; channel?: UpdateChannel | null } = {},
): Promise<unknown> {
  if (!native()) {
    if (action === "menu-install")
      return Promise.reject(new Error("Menu installation is available in the Linux AppImage."));
    if (action === "reveal")
      return Promise.reject(new Error("Showing a file in the file manager is available in the AKM Desktop app."));
    if (action === "pick-folder")
      return Promise.reject(
        new Error("The folder dialog is available in the AKM Desktop app. Type the folder path instead."),
      );
    return Promise.resolve({
      version: process.env.AKM_DESKTOP_VERSION,
      menu: { supported: false, installed: false, busy: false },
    });
  }
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    // A dialog waits for the person, so it has no timeout.
    const timer =
      action === "pick-folder"
        ? undefined
        : setTimeout(() => {
            pending.delete(id);
            reject(new Error("Desktop service did not respond."));
          }, 10_000);
    pending.set(id, { resolve, reject, timer });
    process.send?.({ type: "desktop-request", id, action, ...params });
  });
}
/** Tell the updater which release line to follow; `undefined` is the embedded version's own stage. Nothing to tell in the web process. */
export async function followUpdateChannel(channel: UpdateChannel | undefined): Promise<void> {
  if (!native()) return;
  await desktopApp("update-channel", { channel: channel ?? null });
}
// The saved choice reaches the updater before its first check; the main process is listening before it forks this one.
void readPreferences()
  .then((preferences) => followUpdateChannel(preferences.updateChannel))
  .catch(() => undefined);
// TODO(0.11:reader-conversions): an older AKM Desktop kept the channel of akm and its plugins in its own preferences.
// akm records it now, so it is carried over once: recorded in akm unless akm has a channel recorded already, then left
// out of the file the save rewrites. It leaves the preferences also when akm's config could not take it.
void savedPluginChannel()
  .then(async (channel) => {
    if (!channel) return;
    try {
      if (!plugins.savedChannel()) plugins.followChannel(channel);
    } finally {
      await savePreferences({});
    }
  })
  .catch(() => undefined);
