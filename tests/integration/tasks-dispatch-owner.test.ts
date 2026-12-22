// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Whose dispatch row is it: the config it names, and, when neither side names one, the home its log folder shows.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import type { InstalledSchedulerBinding } from "../../src/tasks/backends/types";
import { schedulerModeOf } from "../../src/tasks/dispatch-mode";
import type { ScheduledRowEnvironment } from "../../src/tasks/scheduler-invocation";
import { makeSandboxDir } from "../_helpers/sandbox";

const SAVED = ["HOME", "AKM_BUNDLE_DIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "AKM_CACHE_DIR"] as const;
let saved: Record<string, string | undefined>;

/** This process as a user whose own home is `home`, with no variable that moves a directory. */
function runAsHome(home: string): void {
  process.env.HOME = home;
  for (const name of SAVED.slice(1)) delete process.env[name];
}

beforeEach(() => {
  saved = Object.fromEntries(SAVED.map((name) => [name, process.env[name]]));
});

afterEach(() => {
  for (const name of SAVED) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

function dispatchRow(home: string, environment?: ScheduledRowEnvironment, logPath?: string): InstalledSchedulerBinding {
  return {
    id: "dispatch",
    nativeId: "dispatch",
    binding: ["/opt/other/akm"],
    invocation: ["task", "dispatch"],
    ...(environment ? { environment } : {}),
    logPath: logPath ?? path.join(home, ".cache", "akm", "tasks", "logs", "dispatch.log"),
  };
}

const owns = (row: InstalledSchedulerBinding, own?: ScheduledRowEnvironment) =>
  schedulerModeOf([row], own, undefined).ownDispatchRow !== undefined;

describe("a dispatch row that names no config", () => {
  test("is this installation's when it logs to this home's default folder", () => {
    runAsHome("/home/alice");
    expect(owns(dispatchRow("/home/alice"))).toBe(true);
  });

  test("is another home's when it logs to that home's folder, whatever XDG variables this process sets", () => {
    runAsHome("/tmp/sandbox");
    process.env.XDG_CONFIG_HOME = "/tmp/sandbox/.config";
    process.env.XDG_CACHE_HOME = "/tmp/sandbox/.cache";
    const row = dispatchRow("/home/alice");
    expect(owns(row)).toBe(false);
    expect(() => schedulerModeOf([row], undefined, true)).toThrow(
      /home that logs to "\/home\/alice\/\.cache\/akm\/tasks\/logs"/,
    );
    expect(schedulerModeOf([row], undefined, false).dispatch).toBe(false);
  });

  test("is this installation's when this process reaches its home through a symlink", () => {
    const sandbox = makeSandboxDir("akm-owner-link-");
    try {
      const real = path.join(sandbox.dir, "real");
      fs.mkdirSync(real);
      fs.symlinkSync(real, path.join(sandbox.dir, "link"));
      runAsHome(path.join(sandbox.dir, "link"));
      expect(owns(dispatchRow(real))).toBe(true);
    } finally {
      sandbox.cleanup();
    }
  });

  test("is this installation's in a container whose HOME is not the account's, when it was written from that HOME", () => {
    runAsHome("/srv/app-home");
    expect(owns(dispatchRow("/srv/app-home"))).toBe(true);
  });

  test("stays this installation's after only its cache directory moved", () => {
    runAsHome("/home/alice");
    process.env.XDG_CACHE_HOME = "/mnt/fast/cache";
    expect(owns(dispatchRow("/home/alice"), { AKM_CACHE_DIR: "/mnt/fast/cache/akm" })).toBe(true);
  });

  test("is this installation's when it sets its own AKM_CACHE_DIR, wherever it logs", () => {
    runAsHome("/home/alice");
    expect(
      owns(dispatchRow("/home/alice", { AKM_CACHE_DIR: "/mnt/c/akm" }, "/mnt/c/akm/tasks/logs/dispatch.log")),
    ).toBe(true);
  });

  test("is this installation's when it names no log file", () => {
    runAsHome("/home/alice");
    const { logPath: _none, ...row } = dispatchRow("/home/bob");
    expect(owns(row)).toBe(true);
  });
});

describe("a dispatch row that names a config", () => {
  test("is this installation's when this one reads the same config, wherever it logs", () => {
    runAsHome("/home/alice");
    const config = { AKM_CONFIG_DIR: "/srv/akm-config" };
    expect(owns(dispatchRow("/home/bob", config), config)).toBe(true);
  });

  test("is another installation's when this one reads a different config, or the default one", () => {
    runAsHome("/home/alice");
    const row = dispatchRow("/home/alice", { AKM_CONFIG_DIR: "/srv/akm-config" });
    expect(owns(row, { AKM_CONFIG_DIR: "/srv/other" })).toBe(false);
    expect(owns(row, undefined)).toBe(false);
    expect(owns(dispatchRow("/home/alice"), { AKM_CONFIG_DIR: "/srv/akm-config" })).toBe(false);
  });
});
