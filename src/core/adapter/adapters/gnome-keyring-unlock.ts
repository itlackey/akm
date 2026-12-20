// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Unlock a GNOME Keyring collection with its password, for a `secret-tool` bundle that has a `credential`.
 *
 * GNOME Keyring takes a password over D-Bus only through its own interface,
 * `org.gnome.keyring.InternalUnsupportedGuiltRiddenInterface.UnlockWithMasterPassword`, which no other Secret
 * Service has. Its secret names a session from `OpenSession`, and a session belongs to the connection that opened it,
 * so both calls must go over one connection: `busctl` makes one call per process and cannot. akm's adapters answer
 * synchronously, so a short child of akm's own runtime holds that connection, and akm waits for it. The child takes
 * the password on stdin, opens a `plain` session (the password crosses the session bus unencrypted, as every
 * Secret Service client's `plain` secrets do) and prints what the service answered.
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isBunStandaloneMain } from "../../../runtime";
import { ConfigError } from "../../errors";
import { STANDALONE_KEYRING_ARG } from "./gnome-keyring-entry";

/** How long the unlock is given: it needs no person, so a service that does not answer fails the command. */
const UNLOCK_TIMEOUT_MS = 15_000;

/** The errors a Secret Service answers with when it has no such interface or method: it is not GNOME Keyring. */
const NOT_GNOME = new Set([
  "org.freedesktop.DBus.Error.UnknownMethod",
  "org.freedesktop.DBus.Error.UnknownInterface",
  "org.freedesktop.DBus.Error.UnknownObject",
]);

/** GNOME Keyring's answer to a wrong password. */
const DENIED = "org.gnome.keyring.Error.Denied";

/** The session bus's socket: the first `unix:` address of `DBUS_SESSION_BUS_ADDRESS`, else `$XDG_RUNTIME_DIR/bus`, as `busctl --user` finds it. An abstract socket starts with a NUL. */
export function sessionBusSocket(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const address = env.DBUS_SESSION_BUS_ADDRESS;
  if (!address) return env.XDG_RUNTIME_DIR ? path.join(env.XDG_RUNTIME_DIR, "bus") : undefined;
  for (const entry of address.split(";")) {
    if (!entry.startsWith("unix:")) continue;
    const keys = new Map(
      entry
        .slice("unix:".length)
        .split(",")
        .map((pair) => [pair.slice(0, pair.indexOf("=")), decodeURIComponent(pair.slice(pair.indexOf("=") + 1))]),
    );
    const socket = keys.get("path") ?? (keys.has("abstract") ? `\0${keys.get("abstract")}` : undefined);
    if (socket) return socket;
  }
  return undefined;
}

/**
 * Unlock the collection at `collection` (the keyring `keyring` names) with `password`. Fails, never retrying and
 * never prompting, when the password is wrong or the Secret Service is not GNOME Keyring.
 */
export function unlockWithPassword(keyring: string, collection: string, password: string): void {
  const socket = sessionBusSocket();
  if (!socket) {
    throw new ConfigError(
      `Keyring "${keyring}" is locked, and akm finds no session bus to unlock it over: DBUS_SESSION_BUS_ADDRESS and XDG_RUNTIME_DIR are unset.`,
      "BUNDLE_UNREACHABLE",
    );
  }
  // Trimmed binaries cannot act as a general Bun runtime. Dispatch only the embedded client.
  const entry = isBunStandaloneMain()
    ? STANDALONE_KEYRING_ARG
    : fileURLToPath(new URL("../../../assets/gnome-keyring-client.cjs", import.meta.url));
  const result = spawnSync(process.execPath, [entry], {
    encoding: "utf8",
    input: JSON.stringify({ socket, collection, password }),
    timeout: UNLOCK_TIMEOUT_MS,
    killSignal: "SIGKILL",
    windowsHide: true,
  });
  const answer = readAnswer(result.stdout);
  if (result.error || result.status !== 0 || answer === undefined) {
    throw new ConfigError(
      `akm could not unlock keyring "${keyring}": ${(result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" ? `the Secret Service did not answer within ${UNLOCK_TIMEOUT_MS / 1000} s` : "its D-Bus client failed"}.`,
      "BUNDLE_UNREACHABLE",
    );
  }
  if (answer.error === DENIED) {
    throw new ConfigError(
      `Keyring "${keyring}" refused the bundle's credential: the password is wrong.`,
      "BUNDLE_UNREACHABLE",
      "Set the bundle's `credential` to a reference to the keyring's password.",
    );
  }
  if (answer.error !== undefined && NOT_GNOME.has(answer.error)) {
    throw new ConfigError(
      `Keyring "${keyring}" is locked, and unlocking it with the bundle's credential works only with GNOME Keyring: this Secret Service has no way to take a password.`,
      "BUNDLE_UNREACHABLE",
      "Remove the bundle's `credential` and unlock the keyring in your keyring manager, or let your login unlock it.",
    );
  }
  if (answer.error !== undefined || answer.message !== undefined) {
    throw new ConfigError(
      `akm could not unlock keyring "${keyring}": ${[answer.error, answer.message].filter(Boolean).join(": ")}`,
      "BUNDLE_UNREACHABLE",
    );
  }
}

function readAnswer(stdout: string): { error?: string; message?: string } | undefined {
  try {
    const answer: unknown = JSON.parse(stdout);
    return answer !== null && typeof answer === "object" ? (answer as { error?: string; message?: string }) : undefined;
  } catch {
    return undefined;
  }
}
