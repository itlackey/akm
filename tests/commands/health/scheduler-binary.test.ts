// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `scheduler-binary` advisory for `akm health` (#953). Injects the scheduler
 * backend and the `--version` runner so no real crontab/launchd/schtasks
 * inspection or process spawn ever happens — mirrors
 * `tests/commands/health/version-drift.test.ts`'s injected-seam pattern.
 */

import { describe, expect, mock, test } from "bun:test";
import { collectSchedulerBinaryAdvisory } from "../../../src/commands/health/scheduler-binary";

function fakeBackend(binding: string[]) {
  return {
    name: "cron" as const,
    install: () => {},
    uninstall: () => {},
    setEnabled: () => {},
    list: () => [{ id: "improve-nightly", binding }],
  };
}

describe("collectSchedulerBinaryAdvisory (#953)", () => {
  test("not probed: unknown, never inspects the scheduler", async () => {
    let listed = false;
    const result = await collectSchedulerBinaryAdvisory(false, {
      cliVersion: "0.9.15",
      backend: {
        name: "cron",
        install: () => {},
        uninstall: () => {},
        setEnabled: () => {},
        list: () => {
          listed = true;
          return [];
        },
      },
    });
    expect(listed).toBe(false);
    expect(result.name).toBe("scheduler-binary");
    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("not-probed");
    expect(result.message.toLowerCase()).toContain("not probed");
  });

  test("no scheduled task installed: unknown", async () => {
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.9.15",
      backend: { ...fakeBackend([]), list: () => [] },
    });
    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("off");
    expect(result.message.toLowerCase()).toContain("no scheduled task");
  });

  test("matching versions pass without opening a console for the probe", async () => {
    const probe = mock(() => ({ status: 0, stdout: "0.9.15\n", stderr: "" }));
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.9.15",
      backend: fakeBackend(["/usr/bin/node", "/opt/akm/dist/akm"]),
      spawnSync: probe as never,
    });
    expect(probe).toHaveBeenCalledWith(
      "/usr/bin/node",
      ["/opt/akm/dist/akm", "--version"],
      expect.objectContaining({ windowsHide: true }),
    );
    expect(result.status).toBe("pass");
    expect(result.evidence).toMatchObject({ scheduledVersion: "0.9.15", cliVersion: "0.9.15" });
  });

  test("mismatched versions warn, naming both versions and the remedy", async () => {
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.9.15",
      backend: fakeBackend(["/usr/bin/node", "/opt/akm/dist/akm"]),
      spawnSync: (() => ({ status: 0, stdout: "0.9.14\n", stderr: "" })) as never,
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain("0.9.14");
    expect(result.message).toContain("0.9.15");
    expect(result.message).toContain("akm doctor scheduler sync");
    expect(result.evidence).toMatchObject({ scheduledVersion: "0.9.14", cliVersion: "0.9.15" });
  });

  test.each([
    ["0.9.14", "0.9.15"],
    ["0.10.0-beta.1", "0.10.0-beta.2"],
    ["0.10.0-beta.2", "0.10.0"],
  ])("an older caller %s never recommends rebinding a newer scheduled CLI %s", async (cliVersion, scheduledVersion) => {
    const binding = ["/usr/bin/node", "/opt/newer-akm/dist/akm"];
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion,
      backend: fakeBackend(binding),
      spawnSync: (() => ({ status: 0, stdout: `${scheduledVersion}\n`, stderr: "" })) as never,
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain("scheduled CLI is newer");
    expect(result.message).toContain("Update the calling CLI or plugin");
    expect(result.message).not.toContain("sync --rebind");
    expect(result.evidence).toEqual({ binding, scheduledVersion, cliVersion });
  });

  test("a newer prerelease caller recommends rebinding an older prerelease", async () => {
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.10.0-beta.2",
      backend: fakeBackend(["/opt/akm"]),
      spawnSync: (() => ({ status: 0, stdout: "0.10.0-beta.1", stderr: "" })) as never,
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain("sync --rebind");
  });

  test("different build metadata reports equivalent precedence without suggesting rebind", async () => {
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.10.0+caller",
      backend: fakeBackend(["/opt/akm"]),
      spawnSync: (() => ({ status: 0, stdout: "0.10.0+scheduled", stderr: "" })) as never,
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain("equal semantic precedence");
    expect(result.message).not.toContain("ordering is unknown");
    expect(result.message).not.toContain("sync --rebind");
  });

  test("an unorderable version reports the mismatch without a rebind command", async () => {
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.10.0",
      backend: fakeBackend(["/opt/akm"]),
      spawnSync: (() => ({ status: 0, stdout: "development", stderr: "" })) as never,
    });
    expect(result.status).toBe("warn");
    expect(result.message).toContain("version ordering is unknown");
    expect(result.message).not.toContain("sync --rebind");
  });

  test("the recorded binary cannot be executed: unknown", async () => {
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.9.15",
      backend: fakeBackend(["/usr/bin/node", "/opt/akm/dist/akm"]),
      spawnSync: () => {
        throw new Error("ENOENT");
      },
    });
    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("blocked");
    expect(result.message.toLowerCase()).toContain("could not");
  });

  test("backend inspection failure degrades to unknown, never a false warn", async () => {
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.9.15",
      backend: {
        name: "cron",
        install: () => {},
        uninstall: () => {},
        setEnabled: () => {},
        list: () => {
          throw new Error("crontab not found");
        },
      },
    });
    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("blocked");
    expect(result.message).toContain("could not be inspected");
  });

  // A host with no scheduler binary runs no scheduled task, so the row says that instead of reading as a fault (F22).
  test("a missing scheduler binary is reported as no scheduler on this host", async () => {
    const result = await collectSchedulerBinaryAdvisory(true, {
      cliVersion: "0.9.15",
      backend: {
        name: "cron",
        install: () => {},
        uninstall: () => {},
        setEnabled: () => {},
        list: () => {
          throw new Error("crontab -l failed: the `crontab` binary was not found on PATH");
        },
      },
    });
    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("off");
    expect(result.message).toContain("No scheduler is available on this host");
    expect(result.message).toContain("crontab");
  });
});
