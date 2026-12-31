// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, session, shell } from "electron";
import electronUpdater from "electron-updater";
import { SHUTDOWN_WAIT_MS } from "../server/shutdown.mjs";
import { addServerAuthorization } from "./auth-header.mjs";
import { DESKTOP_ID, DesktopMenu } from "./menu-install.mjs";
import { createFolderPicker } from "./pick-folder.mjs";
import { createUpdater } from "./updater.mjs";

/** @typedef {{ type?: string, busy?: boolean, id?: string, action?: string, start?: string, path?: string, channel?: unknown, origin?: string }} ChildMessage */
/** @type {import("node:child_process").ChildProcess | undefined} */
let child;
/** @type {import("electron").BrowserWindow | undefined} */
let window;
let stopping = false;
let stopped = false;
/** @type {DesktopMenu | undefined} */
let desktopMenu;
/** @type {string | undefined} */
let menuError;
let hostOperation = false;
if (process.platform === "linux") app.setDesktopName(`${DESKTOP_ID}.desktop`);
const ownsInstance = app.requestSingleInstanceLock();
app.on("second-instance", () => {
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore();
    window.focus();
  }
});
function canClose() {
  if (!hostOperation && !desktopMenu?.busy()) return true;
  const options = {
    type: /** @type {const} */ ("info"),
    title: "Installation in progress",
    message: "Wait for the installation to finish before closing AKM Desktop.",
  };
  if (window) dialog.showMessageBoxSync(window, options);
  else dialog.showMessageBoxSync(options);
  return false;
}

async function stopServer() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const server = child;
  await new Promise((/** @type {(value?: unknown) => void} */ resolve) => {
    const timer = setTimeout(() => {
      server.kill("SIGKILL");
      resolve();
    }, SHUTDOWN_WAIT_MS);
    server.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    if (server.connected) server.send("shutdown");
    else server.kill("SIGTERM");
  });
}

app.on("before-quit", (event) => {
  if (stopped) return;
  event.preventDefault();
  if (!canClose()) return;
  if (window && !window.isDestroyed()) {
    window.close();
    return;
  }
  if (stopping) return;
  stopping = true;
  void stopServer().finally(() => {
    stopped = true;
    app.quit();
  });
});
app.on("window-all-closed", () => app.quit());

// Do not top-level-await ready: Electron must finish loading the ESM entry
// module before it can complete application readiness.
if (!ownsInstance) app.quit();
else
  void app.whenReady().then(async () => {
    try {
      desktopMenu = new DesktopMenu({
        platform: process.platform,
        packaged: app.isPackaged,
        appImage: process.env.APPIMAGE,
        home: app.getPath("home"),
        dataHome: process.env.XDG_DATA_HOME,
        icon: fileURLToPath(new URL("../resources/512x512.png", import.meta.url)),
      });
      const updater = createUpdater({
        autoUpdater: electronUpdater.autoUpdater,
        version: app.getVersion(),
        platform: process.platform,
        // electron-updater replaces a Linux AppImage in place and cannot update any other Linux layout.
        unsupportedReason: !app.isPackaged
          ? "development"
          : process.env.AKM_DESKTOP_UPDATES === "off"
            ? "off"
            : process.platform === "linux" && !process.env.APPIMAGE
              ? "not-appimage"
              : undefined,
      });
      const pickFolder = createFolderPicker({ dialog, window: () => window });
      // One secret per launch, held only here: the server takes it from its environment, the window's own session
      // adds it as a header. The renderer, logs and URLs never see it.
      const secret = randomBytes(32).toString("base64url");
      const server = fork(fileURLToPath(new URL("../server/server.mjs", import.meta.url)), [], {
        execPath: process.execPath,
        execArgv: [],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", AKM_DESKTOP_NATIVE: "1", AKM_WEB_SECRET: secret },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
      });
      child = server;
      const menu = desktopMenu;
      server.stderr?.on("data", (chunk) => process.stderr.write(chunk));
      server.stdout?.resume();
      server.on("message", async (raw) => {
        const message = /** @type {ChildMessage} */ (raw);
        if (message?.type === "desktop-host-operation") {
          hostOperation = message.busy === true;
          return;
        }
        if (message?.type !== "desktop-request" || typeof message.id !== "string") return;
        try {
          if (
            !message.action ||
            !["status", "menu-install", "pick-folder", "reveal", "update-channel", "update-check"].includes(
              message.action,
            )
          )
            throw new Error("Unknown software action.");
          if (message.action === "update-check") {
            updater.checkNow();
            if (server.connected) server.send({ type: "desktop-response", id: message.id, data: updater.status() });
            return;
          }
          if (message.action === "update-channel") {
            updater.follow(message.channel === "stable" || message.channel === "prerelease" ? message.channel : null);
            if (server.connected) server.send({ type: "desktop-response", id: message.id, data: updater.status() });
            return;
          }
          if (message.action === "pick-folder") {
            const folder = await pickFolder(message.start);
            if (server.connected) server.send({ type: "desktop-response", id: message.id, data: folder });
            return;
          }
          if (message.action === "reveal") {
            if (typeof message.path !== "string" || !path.isAbsolute(message.path))
              throw new Error("Choose a file to show.");
            shell.showItemInFolder(message.path);
            if (server.connected) server.send({ type: "desktop-response", id: message.id, data: true });
            return;
          }
          if (message.action === "menu-install") {
            if (menu.busy()) throw new Error("Wait for menu installation to finish.");
            menuError = undefined;
            // Return immediately; polling shows progress while native consent stays open.
            // Avoid a timed-out HTTP request that later performs an unexpected write.
            void menu
              .install(async () => {
                const options = {
                  type: /** @type {const} */ ("question"),
                  title: "Replace application menu copy",
                  message: `Replace the menu copy with AKM Desktop ${app.getVersion()}?`,
                  detail: `This replaces ${menu.paths.appImage} with this running download. The installed copy may be newer. Cancel and open AKM Desktop from the application menu to keep it. Your knowledge and settings are unchanged.`,
                  buttons: ["Cancel", "Replace menu copy"],
                  defaultId: 0,
                  cancelId: 0,
                };
                const result = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
                return result.response === 1;
              })
              .catch((/** @type {Error} */ error) => {
                menuError = error.message;
              });
          }
          if (server.connected)
            server.send({
              type: "desktop-response",
              id: message.id,
              data: {
                version: app.getVersion(),
                menu: { ...(await menu.status()), error: menuError },
                update: updater.status(),
              },
            });
        } catch (error) {
          if (server.connected)
            server.send({ type: "desktop-response", id: message.id, error: /** @type {Error} */ (error).message });
        }
      });
      const ready = await new Promise((/** @type {(value: ChildMessage) => void} */ resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Local server startup timed out.")), 30000);
        const failed = (/** @type {Error} */ error) => {
          clearTimeout(timer);
          reject(error);
        };
        server.once("error", failed);
        server.once("exit", (code) => failed(new Error(`Local server stopped (${code}).`)));
        server.on("message", (raw) => {
          const message = /** @type {ChildMessage} */ (raw);
          if (message?.type === "ready" && typeof message.origin === "string") {
            clearTimeout(timer);
            resolve(message);
          }
        });
      });
      const origin = String(ready.origin);
      const appSession = session.fromPartition(`akm-desktop-${process.pid}-${Date.now()}`);
      // The document editor's Copy buttons and its menu's Paste use the clipboard. No other permission is given.
      const allowed = (/** @type {string} */ permission, /** @type {string} */ from) =>
        ["clipboard-read", "clipboard-sanitized-write"].includes(permission) && from.startsWith(`${origin}/`);
      appSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
        callback(allowed(permission, details.requestingUrl)),
      );
      appSession.setPermissionCheckHandler((_contents, permission, from) => allowed(permission, from));
      appSession.on("will-download", (event) => event.preventDefault());
      const removeAuthorization = addServerAuthorization(appSession, origin, secret);
      const win = new BrowserWindow({
        width: 1280,
        height: 860,
        minWidth: 900,
        minHeight: 620,
        title: "AKM Desktop",
        show: false,
        icon: fileURLToPath(new URL("../resources/512x512.png", import.meta.url)),
        webPreferences: {
          session: appSession,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
        },
      });
      window = win;
      win.on("closed", removeAuthorization);
      win.on("close", (event) => {
        if (!canClose()) event.preventDefault();
      });
      const openExternal = (/** @type {string} */ destination) => {
        try {
          const url = new URL(destination);
          if (url.origin !== origin && ["http:", "https:"].includes(url.protocol)) void shell.openExternal(url.href);
        } catch {
          /* Never hand invalid or custom-scheme URLs to the operating system. */
        }
      };
      win.webContents.setWindowOpenHandler(({ url }) => {
        openExternal(url);
        return { action: "deny" };
      });
      win.webContents.on("will-navigate", (event, destination) => {
        if (new URL(destination).origin !== origin) {
          event.preventDefault();
          openExternal(destination);
        }
      });
      win.webContents.on("will-attach-webview", (event) => event.preventDefault());
      win.webContents.on("will-prevent-unload", (event) => {
        const choice = dialog.showMessageBoxSync(win, {
          type: "question",
          title: "Unsaved changes",
          message: "Quit with unsaved changes?",
          detail: "Return to your document to save it before closing.",
          buttons: ["Keep editing", "Quit without saving"],
          defaultId: 0,
          cancelId: 0,
        });
        if (choice === 1) event.preventDefault();
      });
      server.on("exit", () => {
        if (!stopping) app.quit();
      });
      await win.loadURL(`${origin}/`);
      win.show();
      updater.start();
    } catch (error) {
      dialog.showErrorBox("AKM Desktop could not start", error instanceof Error ? error.message : String(error));
      app.quit();
    }
  });
