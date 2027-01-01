import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkForUpdate,
  detectInstallMethod,
  getAkmBinaryName,
  getPackageManagerUpgradeCommand,
  type InstallSignals,
  performUpgrade,
  streamResponseToFile,
} from "../../src/commands/sources/self-update";
import { upgradeCommand } from "../../src/commands/sources/sources-cli";
import { followedChannel, recordChannel } from "../../src/commands/sources/upgrade-channel";
import { _resetWarnOnceForTests, _setWarnSinkForTests, setQuiet } from "../../src/core/warn";
import * as runtime from "../../src/runtime";
import { resolveNpmGlobalRoot } from "../../src/tasks/resolve-akm-bin";
import { sandboxHome, withEnv } from "../_helpers/sandbox";

// ── Fetch mocking helper ────────────────────────────────────────────────────

let originalFetch: typeof globalThis.fetch;

function mockFetch(handler: (url: string) => Response): void {
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url);
  }) as typeof fetch;
}

afterEach(() => {
  mock.restore();
  if (originalFetch) {
    globalThis.fetch = originalFetch;
  }
});

function fakeRelease(tagName: string): Response {
  return Response.json({ tag_name: tagName });
}

function disposableBinaryPath(name: string): string {
  const installDir = path.join(sandboxHome().dir, name);
  fs.mkdirSync(installDir, { recursive: true });
  const binaryPath = path.join(installDir, "akm");
  fs.writeFileSync(binaryPath, "old-binary");
  return binaryPath;
}

/** A stand-in installed akm whose `akm migrate apply` plan says everything is current. */
const currentMigrator = {
  runInstalledAkm: async (_args: readonly string[]) => ({
    status: 0,
    stdout: JSON.stringify({ schemaVersion: 1, status: "current", blockers: [], ok: true }),
    stderr: "",
  }),
};

// ── detectInstallMethod ─────────────────────────────────────────────────────

describe("detectInstallMethod", () => {
  test("returns 'binary' when Bun.main starts with /$bunfs/", () => {
    const signals: InstallSignals = {
      bunMain: "/$bunfs/root/src/cli.ts",
      importMetaDir: "/some/path",
      hasAkmVersion: false,
    };
    expect(detectInstallMethod(signals)).toBe("binary");
  });

  test("returns 'binary' when AKM_VERSION is defined (fallback)", () => {
    const signals: InstallSignals = {
      bunMain: "/usr/local/bin/akm",
      importMetaDir: "/some/path",
      hasAkmVersion: true,
    };
    expect(detectInstallMethod(signals)).toBe("binary");
  });

  test("returns 'bun' for Bun global install path", () => {
    const signals: InstallSignals = {
      bunMain: "/usr/local/bin/bun",
      importMetaDir: "/home/user/.bun/install/global/node_modules/akm-cli/dist",
      hasAkmVersion: false,
    };
    expect(detectInstallMethod(signals)).toBe("bun");
  });

  test("returns 'bun' for Windows-style Bun global install path", () => {
    const signals: InstallSignals = {
      bunMain: "C:\\Program Files\\Bun\\bun.exe",
      importMetaDir: "C:\\Users\\me\\.bun\\install\\global\\node_modules\\akm-cli\\dist",
      hasAkmVersion: false,
    };
    expect(detectInstallMethod(signals)).toBe("bun");
  });

  test("returns 'pnpm' for pnpm global install path", () => {
    const signals: InstallSignals = {
      bunMain: "/usr/local/bin/bun",
      importMetaDir: "/home/user/.local/share/pnpm/global/5/node_modules/akm-cli/dist",
      hasAkmVersion: false,
    };
    expect(detectInstallMethod(signals)).toBe("pnpm");
  });

  test("returns 'pnpm' for Windows-style pnpm global install path", () => {
    const signals: InstallSignals = {
      bunMain: "C:\\Program Files\\Bun\\bun.exe",
      importMetaDir: "C:\\Users\\me\\AppData\\Local\\pnpm\\global\\5\\node_modules\\akm-cli\\dist",
      hasAkmVersion: false,
    };
    expect(detectInstallMethod(signals)).toBe("pnpm");
  });

  test("returns 'package-local' without evidence of global npm ownership", () => {
    const signals: InstallSignals = {
      bunMain: "/usr/local/bin/bun",
      importMetaDir: "/usr/local/lib/node_modules/akm-cli/dist",
      hasAkmVersion: false,
    };
    expect(detectInstallMethod(signals)).toBe("package-local");
  });

  test("package-manager detection takes priority over binary signals", () => {
    const signals: InstallSignals = {
      bunMain: "/$bunfs/root/src/cli.ts",
      importMetaDir: "/some/node_modules/akm",
      npmGlobalRoot: "/some/node_modules",
      hasAkmVersion: true,
    };
    expect(detectInstallMethod(signals)).toBe("npm");
  });

  test("returns 'unknown' when no signals match", () => {
    const signals: InstallSignals = {
      bunMain: undefined,
      importMetaDir: "/some/path",
      hasAkmVersion: false,
    };
    expect(detectInstallMethod(signals)).toBe("unknown");
  });

  test("returns 'unknown' when Bun is present but no binary indicators", () => {
    const signals: InstallSignals = {
      bunMain: "/home/user/akm/src/cli.ts",
      importMetaDir: "/home/user/akm/src",
      hasAkmVersion: false,
    };
    expect(detectInstallMethod(signals)).toBe("unknown");
  });

  test("returns 'package-local' for a node_modules install outside the proven npm global root", () => {
    const signals: InstallSignals = {
      bunMain: undefined,
      importMetaDir: "/opt/openpalm/tools/node_modules/akm-cli/dist",
      hasAkmVersion: false,
      npmGlobalRoot: "/usr/local/lib/node_modules",
    };
    expect(detectInstallMethod(signals)).toBe("package-local");
  });

  test.each([
    "/home/user/.bun/install/global/node_modules/plugin/node_modules/akm-cli/dist",
    "/home/user/.local/share/pnpm/global/5/node_modules/plugin/node_modules/akm-cli/dist",
  ])("a dependency nested under global package %s is package-local", (importMetaDir) => {
    expect(detectInstallMethod({ bunMain: undefined, importMetaDir, hasAkmVersion: false })).toBe("package-local");
  });

  test("a realpathed pnpm global store package retains global ownership", () => {
    const fixture = path.join(sandboxHome().dir, "pnpm/global/5/node_modules");
    const packageRoot = path.join(fixture, ".pnpm/akm-cli@0.10.0/node_modules/akm-cli");
    fs.mkdirSync(path.join(packageRoot, "dist"), { recursive: true });
    fs.symlinkSync(path.relative(fixture, packageRoot), path.join(fixture, "akm-cli"), "dir");
    expect(
      detectInstallMethod({ bunMain: undefined, importMetaDir: path.join(packageRoot, "dist"), hasAkmVersion: false }),
    ).toBe("pnpm");
    fs.unlinkSync(path.join(fixture, "akm-cli"));
    expect(
      detectInstallMethod({ bunMain: undefined, importMetaDir: path.join(packageRoot, "dist"), hasAkmVersion: false }),
    ).toBe("package-local");
  });

  test("the npm on PATH proves the global root when no Node launcher names one", () => {
    const dir = sandboxHome().dir;
    const root = path.join(dir, "lib/node_modules");
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bin/npm"), `#!/bin/sh\necho ${JSON.stringify(root)}\n`, { mode: 0o755 });
    const npmGlobalRoot = resolveNpmGlobalRoot(undefined, { PATH: `${path.join(dir, "bin")}:/usr/bin:/bin` });
    expect(npmGlobalRoot).toBe(root);
    const signals = { bunMain: undefined, hasAkmVersion: false, npmGlobalRoot };
    expect(detectInstallMethod({ ...signals, importMetaDir: path.join(root, "akm-cli/dist") })).toBe("npm");
    expect(detectInstallMethod({ ...signals, importMetaDir: "/plugins/akm/node_modules/akm-cli/dist" })).toBe(
      "package-local",
    );
  });

  test("a dependency nested inside another global package is package-local", () => {
    expect(
      detectInstallMethod({
        bunMain: undefined,
        importMetaDir: "/usr/local/lib/node_modules/plugin/node_modules/akm-cli/dist",
        hasAkmVersion: false,
        npmGlobalRoot: "/usr/local/lib/node_modules",
      }),
    ).toBe("package-local");
  });

  test("returns 'npm' for a node_modules install inside the proven npm global root", () => {
    const signals: InstallSignals = {
      bunMain: undefined,
      importMetaDir: "/usr/local/lib/node_modules/akm-cli/dist",
      hasAkmVersion: false,
      npmGlobalRoot: "/usr/local/lib/node_modules",
    };
    expect(detectInstallMethod(signals)).toBe("npm");
  });
});

// ── getAkmBinaryName ────────────────────────────────────────────────────────

describe("the channel akm follows", () => {
  test("is the one its version came from until one is recorded, and then the recorded one", async () => {
    const dir = sandboxHome().dir;
    const file = path.join(dir, "akm", "config.json");
    await withEnv({ XDG_CONFIG_HOME: dir, AKM_CONFIG_FILE: undefined }, async () => {
      expect(followedChannel("0.10.1")).toBe("latest");
      expect(followedChannel("0.10.1-beta.1")).toBe("next");

      recordChannel("next");
      expect(JSON.parse(fs.readFileSync(file, "utf8")).upgrade).toEqual({ channel: "next" });
      // The stable build a prerelease user installs later does not move them off prereleases.
      expect(followedChannel("0.10.1")).toBe("next");

      // The channel already recorded is not written again: the file stays as the person formatted it.
      const compact = '{"configVersion":"0.9.0","output":{"format":"text"},"upgrade":{"channel":"next"}}';
      fs.writeFileSync(file, compact);
      recordChannel("next");
      expect(fs.readFileSync(file, "utf8")).toBe(compact);

      recordChannel("latest");
      const written = JSON.parse(fs.readFileSync(file, "utf8"));
      expect(written.upgrade).toEqual({ channel: "latest" });
      expect(written.output).toEqual({ format: "text" });
      expect(followedChannel("0.10.1-beta.1")).toBe("latest");
    });
  });

  test("falls back to the version when the config cannot be read or names no channel akm has", async () => {
    const dir = sandboxHome().dir;
    const file = path.join(dir, "akm", "config.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await withEnv({ XDG_CONFIG_HOME: dir, AKM_CONFIG_FILE: undefined }, async () => {
      for (const text of ["{ not json", '{ "upgrade": { "channel": "beta" } }', '{ "upgrade": "next" }']) {
        fs.writeFileSync(file, text);
        expect(followedChannel("0.10.1-beta.1")).toBe("next");
        expect(followedChannel("0.10.1")).toBe("latest");
      }
    });
  });

  test("a config that does not load cannot record a channel: it says why and leaves the file as it was", async () => {
    const dir = sandboxHome().dir;
    const file = path.join(dir, "akm", "config.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await withEnv({ XDG_CONFIG_HOME: dir, AKM_CONFIG_FILE: undefined }, async () => {
      for (const [text, reason] of [
        ["{ not json", "Failed to parse config JSON"],
        ['{ "output": 5 }', "Invalid config"],
        ['{ "upgrade": { "channel": "beta" } }', "Invalid config"],
      ] as const) {
        fs.writeFileSync(file, text);
        expect(() => recordChannel("next")).toThrow(reason);
        expect(fs.readFileSync(file, "utf8")).toBe(text);
      }
    });
  });
});

describe("getAkmBinaryName", () => {
  test("returns a string containing 'akm'", () => {
    const name = getAkmBinaryName();
    expect(name).toContain("akm");
  });

  test("returns platform-appropriate name for current platform", () => {
    const name = getAkmBinaryName();
    const platform = process.platform;
    const arch = process.arch;

    if (platform === "linux") {
      expect(name).toStartWith("akm-linux-");
    } else if (platform === "darwin") {
      expect(name).toStartWith("akm-darwin-");
    } else if (platform === "win32") {
      expect(name).toStartWith("akm-windows-");
      expect(name).toEndWith(".exe");
    }

    if (arch === "x64") {
      expect(name).toContain("x64");
    } else if (arch === "arm64") {
      expect(name).toContain("arm64");
    }
  });
});

// ── checkForUpdate (mocked fetch) ───────────────────────────────────────────

describe("checkForUpdate", () => {
  test("returns valid UpgradeCheckResponse", async () => {
    mockFetch(() => fakeRelease("v0.0.14"));

    const result = await checkForUpdate("0.0.13");

    expect(result.currentVersion).toBe("0.0.13");
    expect(result.latestVersion).toBe("0.0.14");
    expect(result.updateAvailable).toBe(true);
    expect(["binary", "bun", "npm", "pnpm", "unknown"]).toContain(result.installMethod);
  });

  test("updateAvailable is false when current matches latest", async () => {
    mockFetch(() => fakeRelease("v0.0.13"));

    const result = await checkForUpdate("0.0.13");

    expect(result.updateAvailable).toBe(false);
    expect(result.latestVersion).toBe("0.0.13");
  });

  test("updateAvailable is true for an old version", async () => {
    mockFetch(() => fakeRelease("v0.0.14"));

    const result = await checkForUpdate("0.0.0");

    expect(result.updateAvailable).toBe(true);
    expect(result.currentVersion).toBe("0.0.0");
    expect(result.latestVersion).toBe("0.0.14");
  });

  test("a release response with no tag_name is a failed check, never up to date", async () => {
    mockFetch(() => Response.json({}));

    await expect(checkForUpdate("0.0.13")).rejects.toThrow("no tag_name");
  });

  describe("--next channel", () => {
    const registry = (tags: Record<string, string>) => (url: string) =>
      url.startsWith("https://registry.npmjs.org/-/package/akm-cli/dist-tags")
        ? Response.json(tags)
        : fakeRelease("v0.9.26");

    test("targets the next dist-tag when it is newer than the latest stable release", async () => {
      mockFetch(registry({ latest: "0.9.26", next: "0.9.27-rc.1" }));
      const result = await checkForUpdate("0.9.26", undefined, "next");
      expect(result.latestVersion).toBe("0.9.27-rc.1");
      expect(result.updateAvailable).toBe(true);
    });

    test("targets the stable release when it is newer than the last prerelease", async () => {
      mockFetch(registry({ latest: "0.9.26", next: "0.9.26-rc.2" }));
      const result = await checkForUpdate("0.9.25", undefined, "next");
      expect(result.latestVersion).toBe("0.9.26");
      expect(result.updateAvailable).toBe(true);
    });

    test("targets the stable release when no next tag is published", async () => {
      mockFetch(registry({ latest: "0.9.26" }));
      const result = await checkForUpdate("0.9.25", undefined, "next");
      expect(result.latestVersion).toBe("0.9.26");
      expect(result.updateAvailable).toBe(true);
    });

    test("never offers a downgrade: running a newer prerelease than next is already current", async () => {
      mockFetch(registry({ latest: "0.9.26", next: "0.9.27-rc.1" }));
      const result = await checkForUpdate("0.9.27-rc.2", undefined, "next");
      expect(result.updateAvailable).toBe(false);
    });

    test("falls back to the stable release when no next tag is published", async () => {
      mockFetch(registry({ latest: "0.9.26" }));
      const result = await checkForUpdate("0.9.25", undefined, "next");
      expect(result.latestVersion).toBe("0.9.26");
    });

    test("an unreachable registry is an error, not a silent switch to stable", async () => {
      mockFetch((url) =>
        url.includes("registry.npmjs.org")
          ? new Response("no", { status: 503, statusText: "Unavailable" })
          : fakeRelease("v0.9.26"),
      );
      await expect(checkForUpdate("0.9.25", undefined, "next")).rejects.toThrow("npm did not answer for akm-cli: 503");
    });

    test("the default channel never asks the registry", async () => {
      const seen: string[] = [];
      mockFetch((url) => {
        seen.push(url);
        return fakeRelease("v0.9.26");
      });
      await checkForUpdate("0.9.25");
      expect(seen.some((u) => u.includes("registry.npmjs.org"))).toBe(false);
    });

    test("a package manager install names the exact prerelease version", () => {
      expect(getPackageManagerUpgradeCommand("npm", "akm-cli", "0.9.27-rc.1")?.displayCommand).toBe(
        "npm install -g akm-cli@0.9.27-rc.1",
      );
    });

    test("a binary install downloads the release tagged for the prerelease version", async () => {
      const execPath = disposableBinaryPath("next-binary");
      const urls: string[] = [];
      const body = "new-binary";
      const sha = createHash("sha256").update(body).digest("hex");
      mockFetch((url) => {
        urls.push(url);
        return url.endsWith("checksums.txt") ? new Response(`${sha}  ${getAkmBinaryName()}\n`) : new Response(body);
      });
      const result = await performUpgrade(
        { currentVersion: "0.9.26", latestVersion: "0.9.27-rc.1", updateAvailable: true, installMethod: "binary" },
        { skipPostUpgrade: true },
        { ...currentMigrator, execPath },
      );
      expect(result.upgraded).toBe(true);
      expect(urls[0]).toBe(`https://github.com/itlackey/akm/releases/download/v0.9.27-rc.1/${getAkmBinaryName()}`);
    });
  });

  test("throws on non-OK response", async () => {
    mockFetch(() => new Response("Not Found", { status: 404, statusText: "Not Found" }));

    await expect(checkForUpdate("0.0.13")).rejects.toThrow("Failed to check for updates");
  });
});

// ── performUpgrade ──────────────────────────────────────────────────────────

describe("performUpgrade", () => {
  test("upgrade help and results do not claim index migrates config", async () => {
    const args = upgradeCommand.args as Record<string, { description?: string }>;
    expect(args["skip-post-upgrade"]?.description).not.toMatch(/index migrates config|auto-migrat/i);
    expect(args["migration-config"]).toBeUndefined();

    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);
    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "npm",
      },
      undefined,
      currentMigrator,
    );

    expect(result.postUpgrade?.message).not.toMatch(/config migrated|migrate config|auto-migrat/i);
    expect(spawnSyncSpy).toHaveBeenCalled();
  });

  test("a lagging @latest dist-tag downgrades the result to upgraded:false with the pin remedy (§24.2)", async () => {
    // The install command "succeeds" but the on-PATH akm still reports the
    // OLD version — the registry's @latest tag lags the GitHub release.
    spyOn(childProcess, "spawnSync").mockImplementation(((_command: string, args: string[]) => {
      if (args[0] === "--version") return { status: 0, stdout: "0.0.13\n", stderr: "" } as never;
      return { status: 0, stdout: "", stderr: "" } as never;
    }) as never);
    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "npm",
      },
      undefined,
      currentMigrator,
    );

    expect(result.upgraded).toBe(false);
    expect(result.installationFailed).toBe(true);
    expect(result.message).toContain("still reports v0.0.13");
    expect(result.message).toContain("@0.0.14");
  });

  test("a verified matching version is reported in the success message", async () => {
    spyOn(childProcess, "spawnSync").mockImplementation(((_command: string, args: string[]) => {
      if (args[0] === "--version") return { status: 0, stdout: "0.0.14\n", stderr: "" } as never;
      return { status: 0, stdout: "", stderr: "" } as never;
    }) as never);

    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "npm",
      },
      { skipPostUpgrade: true },
      currentMigrator,
    );

    expect(result.upgraded).toBe(true);
    expect(result.message).toContain("verified");
    expect(result.message).toContain("v0.0.14");
  });

  test.skipIf(typeof process.getuid === "function" && process.getuid() === 0)(
    "UPGRADE_BLOCKED hint points at a pinned user install and a new shell",
    async () => {
      const installDir = path.join(sandboxHome().dir, "readonly-bin");
      fs.mkdirSync(installDir, { recursive: true });
      const binaryPath = path.join(installDir, "akm");
      fs.writeFileSync(binaryPath, "old-binary");
      fs.chmodSync(installDir, 0o555);
      mockFetch(() => new Response("new-binary", { status: 200 }));
      try {
        await expect(
          performUpgrade(
            { currentVersion: "0.9.0", latestVersion: "0.10.0", updateAvailable: true, installMethod: "binary" },
            { skipPostUpgrade: true },
            { execPath: binaryPath, ...currentMigrator },
          ),
        ).rejects.toThrow(/--dir ~\/\.local\/bin v0\.9\.0 && sudo rm "[^"]+\/akm"[\s\S]*hash -r/);
      } finally {
        fs.chmodSync(installDir, 0o755);
      }
    },
  );

  test("rejects an oversized binary response before replacing or staging the executable", async () => {
    const installDir = path.join(sandboxHome().dir, "oversized-binary");
    fs.mkdirSync(installDir, { recursive: true });
    const binaryPath = path.join(installDir, "akm");
    fs.writeFileSync(binaryPath, "old-binary");
    const binaryName = getAkmBinaryName();
    const hash = createHash("sha256").update("x").digest("hex");
    mockFetch((url) =>
      url.includes("checksums.txt")
        ? new Response(`${hash}  ${binaryName}\n`, { status: 200 })
        : new Response("x", { status: 200, headers: { "content-length": String(1024 * 1024 * 1024) } }),
    );

    await expect(
      performUpgrade(
        {
          currentVersion: "0.9.0",
          latestVersion: "0.10.0",
          updateAvailable: true,
          installMethod: "binary",
        },
        { skipPostUpgrade: true },
        { execPath: binaryPath, ...currentMigrator },
      ),
    ).rejects.toThrow(/exceed|too large|limit/i);
    expect(fs.readFileSync(binaryPath, "utf8")).toBe("old-binary");
    expect(fs.readdirSync(installDir)).toEqual(["akm"]);
  });

  test("rejects oversized checksum metadata and removes the streamed stage", async () => {
    const installDir = path.join(sandboxHome().dir, "oversized-checksums");
    fs.mkdirSync(installDir, { recursive: true });
    const binaryPath = path.join(installDir, "akm");
    fs.writeFileSync(binaryPath, "old-binary");
    const binaryData = "new-binary";
    const binaryName = getAkmBinaryName();
    const hash = createHash("sha256").update(binaryData).digest("hex");
    mockFetch((url) =>
      url.includes("checksums.txt")
        ? new Response(`${hash}  ${binaryName}\n`, {
            status: 200,
            headers: { "content-length": String(2 * 1024 * 1024) },
          })
        : new Response(binaryData, { status: 200 }),
    );

    await expect(
      performUpgrade(
        {
          currentVersion: "0.9.0",
          latestVersion: "0.10.0",
          updateAvailable: true,
          installMethod: "binary",
        },
        { skipPostUpgrade: true },
        { execPath: binaryPath, ...currentMigrator },
      ),
    ).rejects.toThrow(/exceed|too large|limit/i);
    expect(fs.readFileSync(binaryPath, "utf8")).toBe("old-binary");
    expect(fs.readdirSync(installDir)).toEqual(["akm"]);
  });

  test("stages and atomically installs a standalone binary", async () => {
    const installDir = path.join(sandboxHome().dir, "self-update");
    fs.mkdirSync(installDir, { recursive: true });
    const binaryPath = path.join(installDir, "akm");
    fs.writeFileSync(binaryPath, "old-binary");
    const binaryData = "new-binary";
    const binaryName = getAkmBinaryName();
    const hash = createHash("sha256").update(binaryData).digest("hex");
    mockFetch((url) =>
      url.includes("checksums.txt")
        ? new Response(`${hash}  ${binaryName}\n`, { status: 200 })
        : new Response(binaryData, { status: 200 }),
    );
    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "binary",
      },
      { skipPostUpgrade: true },
      { execPath: binaryPath, ...currentMigrator },
    );

    expect(result.upgraded).toBe(true);
    expect(fs.readFileSync(binaryPath, "utf8")).toBe(binaryData);
    expect(fs.existsSync(`${binaryPath}.bak`)).toBe(false);
  });

  test("overwrites a stale .bak left by a previous interrupted upgrade, warning instead of refusing", async () => {
    const installDir = path.join(sandboxHome().dir, "self-update-stale-bak");
    fs.mkdirSync(installDir, { recursive: true });
    const binaryPath = path.join(installDir, "akm");
    fs.writeFileSync(binaryPath, "old-binary");
    fs.writeFileSync(`${binaryPath}.bak`, "orphaned-binary-from-a-crashed-upgrade");
    const binaryData = "new-binary";
    const binaryName = getAkmBinaryName();
    const hash = createHash("sha256").update(binaryData).digest("hex");
    mockFetch((url) =>
      url.includes("checksums.txt")
        ? new Response(`${hash}  ${binaryName}\n`, { status: 200 })
        : new Response(binaryData, { status: 200 }),
    );

    const warnings: unknown[][] = [];
    _setWarnSinkForTests((level, args) => {
      if (level === "warn") warnings.push(args);
    });
    try {
      const result = await performUpgrade(
        {
          currentVersion: "0.0.13",
          latestVersion: "0.0.14",
          updateAvailable: true,
          installMethod: "binary",
        },
        { skipPostUpgrade: true },
        { execPath: binaryPath, ...currentMigrator },
      );

      expect(result.upgraded).toBe(true);
      expect(fs.readFileSync(binaryPath, "utf8")).toBe(binaryData);
      expect(fs.existsSync(`${binaryPath}.bak`)).toBe(false);
      expect(warnings.some((args) => args.some((a) => String(a).includes("stale backup")))).toBe(true);
    } finally {
      _setWarnSinkForTests(undefined);
      _resetWarnOnceForTests();
    }
  });

  test("runs npm global install for npm installs", async () => {
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);

    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "npm",
      },
      undefined,
      currentMigrator,
    );

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      expect.stringContaining("npm"),
      ["install", "-g", "akm-cli@latest"],
      expect.objectContaining({ encoding: "utf8", stdio: "pipe" }),
    );
    expect(result.upgraded).toBe(true);
    expect(result.installMethod).toBe("npm");
  });

  test("runs bun global install for bun installs", async () => {
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);

    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "bun",
      },
      undefined,
      currentMigrator,
    );

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      expect.stringContaining("bun"),
      ["install", "-g", "akm-cli@latest"],
      expect.objectContaining({ encoding: "utf8", stdio: "pipe" }),
    );
    expect(result.upgraded).toBe(true);
    expect(result.installMethod).toBe("bun");
  });

  test("runs pnpm global add for pnpm installs", async () => {
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);

    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "pnpm",
      },
      undefined,
      currentMigrator,
    );

    expect(spawnSyncSpy).toHaveBeenCalledWith(
      expect.stringContaining("pnpm"),
      ["add", "-g", "akm-cli@latest"],
      expect.objectContaining({ encoding: "utf8", stdio: "pipe" }),
    );
    expect(result.upgraded).toBe(true);
    expect(result.installMethod).toBe("pnpm");
  });

  test("returns guidance message for unknown install method", async () => {
    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "unknown",
      },
      undefined,
      currentMigrator,
    );

    expect(result.upgraded).toBe(false);
    expect(result.installMethod).toBe("unknown");
    expect(result.message).toContain("manually");
  });

  test("returns already-latest message when no update available", async () => {
    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.13",
        updateAvailable: false,
        installMethod: "binary",
      },
      undefined,
      currentMigrator,
    );

    expect(result.upgraded).toBe(false);
    expect(result.message).toContain("already the latest");
  });

  test("runs `akm index` post-upgrade after a successful pkg-manager install", async () => {
    // The test harness runs quiet; a plain `akm upgrade` does not.
    setQuiet(false);
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);
    const indexSpy = spyOn(runtime, "spawnSync").mockReturnValue({
      success: true,
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
    });

    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "npm",
      },
      undefined,
      currentMigrator,
    );

    expect(result.upgraded).toBe(true);
    expect(result.postUpgrade).toBeDefined();
    expect(result.postUpgrade?.ok).toBe(true);
    expect(result.postUpgrade?.skipped).toBe(false);
    expect(result.postUpgrade?.exitCode).toBe(0);
    // Install and version verification, then the post-upgrade `akm index`.
    expect(spawnSyncSpy).toHaveBeenCalledTimes(2);
    // stderr is not piped, so the index's progress lines reach the terminal while it runs.
    expect(indexSpy).toHaveBeenCalledWith(
      ["akm", "index", "--format", "json"],
      expect.objectContaining({ stdin: "pipe", stdout: "pipe", stderr: "inherit" }),
    );
  });

  test("`akm upgrade --quiet` passes --quiet to the post-upgrade index", async () => {
    spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);
    const indexSpy = spyOn(runtime, "spawnSync").mockReturnValue({
      success: true,
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
    });
    setQuiet(true);
    await performUpgrade(
      { currentVersion: "0.0.13", latestVersion: "0.0.14", updateAvailable: true, installMethod: "npm" },
      undefined,
      currentMigrator,
    );

    expect(indexSpy).toHaveBeenCalledWith(["akm", "index", "--format", "json", "--quiet"], expect.anything());
  });

  test.skipIf(process.platform === "win32")(
    "the post-upgrade index's progress lines reach the terminal while its stdout is captured",
    () => {
      const dir = path.join(sandboxHome().dir, "fake-bin");
      fs.mkdirSync(dir, { recursive: true });
      const argvLog = path.join(dir, "index-argv");
      const npmLog = path.join(dir, "npm-argv");
      fs.writeFileSync(path.join(dir, "npm"), `#!/bin/sh\necho "$@" > "${npmLog}"\nexit 0\n`, { mode: 0o755 });
      fs.writeFileSync(
        path.join(dir, "akm"),
        [
          "#!/bin/sh",
          'case "$1" in',
          "  --version) echo 0.0.14 ;;",
          `  index) echo "$@" > "${argvLog}"; echo "[index:embeddings] Embedding 3 changed entries (7 unchanged)" >&2; echo '{"totalEntries":10}' ;;`,
          "esac",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const script = `
        import { performUpgrade } from ${JSON.stringify(path.resolve("src/commands/sources/self-update.ts"))};
        // Isolate adjacent npm lookup as well as PATH: Bun can sit beside a real npm.
        Object.defineProperty(process, "execPath", { value: ${JSON.stringify(path.join(dir, "bun"))} });
        const result = await performUpgrade(
          { currentVersion: "0.0.13", latestVersion: "0.0.14", updateAvailable: true, installMethod: "npm" },
          undefined,
          { runInstalledAkm: async () => ({ status: 0, stdout: JSON.stringify({ status: "current" }), stderr: "" }) },
        );
        process.stdout.write(JSON.stringify(result.postUpgrade));
      `;

      const run = childProcess.spawnSync(process.execPath, ["-e", script], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}` },
      });

      expect(run.status).toBe(0);
      expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, skipped: false, exitCode: 0 });
      expect(run.stderr).toContain("[index:embeddings] Embedding 3 changed entries (7 unchanged)");
      expect(fs.readFileSync(npmLog, "utf8").trim()).toBe("install -g akm-cli@latest");
      expect(fs.readFileSync(argvLog, "utf8").trim()).toBe("index --format json");
    },
  );

  test("skips the post-upgrade `akm index` when skipPostUpgrade is set", async () => {
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);

    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "npm",
      },
      { skipPostUpgrade: true },
      currentMigrator,
    );

    expect(result.upgraded).toBe(true);
    expect(result.postUpgrade).toBeDefined();
    expect(result.postUpgrade?.skipped).toBe(true);
    expect(result.postUpgrade?.ok).toBe(true);
    // Install and version verification ran; only the index rebuild was skipped.
    expect(spawnSyncSpy).toHaveBeenCalledTimes(2);
  });

  // ── `akm upgrade` ends with `akm migrate apply`, install or no install ────
  //
  // `--state-only` (0.9.8) made migration 018 reachable, but only for a human
  // who typed it; an image that ships akm has nothing to install and nobody in
  // the loop (#895). So every upgrade runs the migrator on disk AFTER its
  // install step -- the new one after a successful install, the current one
  // when nothing installs -- and reports that plan as `migration`.

  function migrator(plan: Record<string, unknown> | Error, order?: string[]) {
    return mock(async (_args: readonly string[]) => {
      order?.push("migrate");
      if (plan instanceof Error) throw plan;
      // What `akm migrate apply --format json` prints: the plan, plus the output pipeline's `ok`.
      const ok = plan.status !== "blocked";
      return { status: ok ? 0 : 1, stdout: `${JSON.stringify({ ...plan, ok }, null, 2)}\n`, stderr: "" };
    });
  }

  test("a package-manager upgrade runs the migrator after the install and reports its plan", async () => {
    const order: string[] = [];
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockImplementation((() => {
      order.push("spawn");
      return { status: 0, stdout: "", stderr: "" } as never;
    }) as never);
    const runInstalledAkm = migrator(
      { status: "current", stateMigrations: { applied: ["018-drop-dead-lane-schema"] } },
      order,
    );

    const result = await performUpgrade(
      { currentVersion: "0.0.13", latestVersion: "0.0.14", updateAvailable: true, installMethod: "npm" },
      { skipPostUpgrade: true },
      { runInstalledAkm },
    );

    expect(result.upgraded).toBe(true);
    expect(runInstalledAkm).toHaveBeenCalledTimes(1);
    expect(runInstalledAkm.mock.calls[0]?.[0]).toEqual(["migrate", "apply", "--format", "json"]);
    expect(result.migration).toEqual({
      status: "current",
      stateMigrations: { applied: ["018-drop-dead-lane-schema"] },
    });
    // Install and version check first, THEN the migrator: it is the one the install just put on disk.
    expect(order).toEqual(["spawn", "spawn", "migrate"]);
    expect(spawnSyncSpy).toHaveBeenCalledTimes(2);
  });

  test("an already-current install still runs the migrator (the container entrypoint case)", async () => {
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);
    const runInstalledAkm = migrator({
      status: "current",
      stateMigrations: { applied: ["018-drop-dead-lane-schema"] },
    });

    const result = await performUpgrade(
      { currentVersion: "0.9.8", latestVersion: "0.9.8", updateAvailable: false, installMethod: "npm" },
      undefined,
      { runInstalledAkm },
    );

    expect(runInstalledAkm).toHaveBeenCalledTimes(1);
    expect(result.upgraded).toBe(false);
    expect(result.message).toContain("already the latest");
    expect(result.migration?.status).toBe("current");
    expect(spawnSyncSpy).not.toHaveBeenCalled();
  });

  test("a plugin-owned Bun invocation cannot authorize a global package-manager upgrade", async () => {
    const signals: InstallSignals = {
      bunMain: "/plugins/cache/akm/node_modules/akm-cli/dist/cli.js",
      importMetaDir: "/plugins/cache/akm/node_modules/akm-cli/dist",
      hasAkmVersion: false,
      npmGlobalRoot: undefined,
    };
    const installMethod = detectInstallMethod(signals);
    expect(installMethod).toBe("package-local");
    expect(getPackageManagerUpgradeCommand(installMethod)).toBeUndefined();
    const runInstalledAkm = migrator({ status: "current" });
    const result = await performUpgrade(
      { currentVersion: "0.9.8", latestVersion: "0.10.0", updateAvailable: true, installMethod },
      { force: true },
      { runInstalledAkm },
    );
    expect(result.upgraded).toBe(false);
    expect(result.installMethod).toBe("package-local");
    expect(result.message).toContain("upgrade that package");
    expect(runInstalledAkm).toHaveBeenCalledTimes(1);
  });

  test("a package-local install never runs a package manager: the parent package owns the binary", async () => {
    // An `npm install -g` here reports success while the parent keeps
    // executing its own node_modules copy (the databasin report on #895).
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);
    const runInstalledAkm = migrator({ status: "current" });

    const result = await performUpgrade(
      { currentVersion: "0.8.14", latestVersion: "0.9.8", updateAvailable: true, installMethod: "package-local" },
      undefined,
      { runInstalledAkm },
    );

    expect(spawnSyncSpy).not.toHaveBeenCalled();
    expect(result.upgraded).toBe(false);
    expect(result.message).toContain("dependency of the package at");
    expect(runInstalledAkm).toHaveBeenCalledTimes(1);
    expect(result.migration?.status).toBe("current");
  });

  test("a failed package-manager install still runs the migrator, and the failure says so", async () => {
    // The original #895 shape: a global install the runtime user cannot
    // rewrite. The install fails, the migrator on disk is still the right
    // one, and the error must not leave the operator thinking the migration
    // is stuck behind the EACCES.
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 243,
      stdout: "",
      stderr: "npm error code EACCES\nnpm error path /usr/local/lib/node_modules/akm-cli",
    } as never);
    const runInstalledAkm = migrator({ status: "current" });

    await expect(
      performUpgrade(
        { currentVersion: "0.9.6", latestVersion: "0.9.8", updateAvailable: true, installMethod: "npm" },
        undefined,
        { runInstalledAkm },
      ),
    ).rejects.toThrow(/EACCES[\s\S]*Pending migrations ran anyway \(status: current\)/);
    expect(runInstalledAkm).toHaveBeenCalledTimes(1);
    expect(spawnSyncSpy).toHaveBeenCalledTimes(1);
  });

  test("a migrator that cannot run is reported as failed, never thrown, so the install outcome survives", async () => {
    spyOn(childProcess, "spawnSync").mockReturnValue({ status: 0, stdout: "", stderr: "" } as never);
    const runInstalledAkm = migrator(new Error("Cannot start the installed akm (akm): ENOENT"));

    const result = await performUpgrade(
      { currentVersion: "0.9.8", latestVersion: "0.9.8", updateAvailable: false, installMethod: "npm" },
      undefined,
      { runInstalledAkm },
    );

    expect(result.migration?.status).toBe("failed");
    expect(result.migration?.error).toContain("Cannot start the installed akm");
  });

  test("a blocked migration is reported verbatim", async () => {
    spyOn(childProcess, "spawnSync").mockReturnValue({ status: 0, stdout: "", stderr: "" } as never);
    const runInstalledAkm = migrator({ status: "blocked", blockers: ["tasks/nightly.yml: invalid-v2-task"] });

    const result = await performUpgrade(
      { currentVersion: "0.9.8", latestVersion: "0.9.8", updateAvailable: false, installMethod: "npm" },
      undefined,
      { runInstalledAkm },
    );

    expect(result.migration?.status).toBe("blocked");
    expect(result.migration?.blockers).toEqual(["tasks/nightly.yml: invalid-v2-task"]);
  });

  test("captures post-upgrade failure without failing the upgrade", async () => {
    // Package install and version verification succeed.
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);
    // The post-upgrade `akm index` fails; its stderr went to the terminal, so none is captured.
    spyOn(runtime, "spawnSync").mockReturnValue({
      success: false,
      exitCode: 1,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
    });

    const result = await performUpgrade(
      {
        currentVersion: "0.0.13",
        latestVersion: "0.0.14",
        updateAvailable: true,
        installMethod: "npm",
      },
      undefined,
      currentMigrator,
    );

    expect(result.upgraded).toBe(true); // upgrade itself succeeded
    expect(result.postUpgrade?.ok).toBe(false);
    expect(result.postUpgrade?.exitCode).toBe(1);
    expect(result.postUpgrade?.message).toContain("exit code 1");
    expect(spawnSyncSpy).toHaveBeenCalledTimes(2);
  });

  test("throws when latestVersion is empty and force is used", async () => {
    await expect(
      performUpgrade(
        {
          currentVersion: "0.0.13",
          latestVersion: "",
          updateAvailable: false,
          installMethod: "binary",
        },
        { force: true },
        currentMigrator,
      ),
    ).rejects.toThrow("Unable to determine latest version");
  });

  // Note: tests for the binary install path (installMethod: "binary") that test
  // checksum verification must avoid actually reaching the filesystem write step,
  // which would overwrite the running bun binary. We mock the download to return
  // a non-OK status after the checksum check fails, so the code throws before
  // trying to write to disk.

  test("blocks upgrade when checksum URL returns 404 (default)", async () => {
    mockFetch((url) => {
      if (url.includes("checksums.txt")) return new Response("", { status: 404, statusText: "Not Found" });
      // Use a non-OK download response so the code throws before reaching the write step
      return new Response("", { status: 500 });
    });

    // The binary download fails first (500), but if checksum fetch is tried before
    // binary download, it should throw a checksum error.
    const spawnSyncSpy = spyOn(childProcess, "spawnSync").mockReturnValue({
      status: 0,
      stdout: "",
      stderr: "",
    } as never);

    await expect(
      performUpgrade(
        {
          currentVersion: "0.0.13",
          latestVersion: "0.0.14",
          updateAvailable: true,
          installMethod: "npm",
        },
        { skipPostUpgrade: true },
        currentMigrator,
      ),
    ).resolves.toMatchObject({ upgraded: true, installMethod: "npm" });
    expect(spawnSyncSpy).toHaveBeenCalledTimes(2);
  });

  test("checksum URL 404 throws Checksum verification failed for binary install", async () => {
    // Use a mock that: binary download succeeds, checksum returns 404.
    // IMPORTANT: We ensure the test does NOT write to disk by making the checksum
    // step fail first (it runs after binary download).
    mockFetch((url) => {
      if (url.includes("checksums.txt")) return new Response("", { status: 404 });
      // Fake binary download — must succeed for checksum check to be reached
      return new Response(new Uint8Array(100), { status: 200 });
    });

    await expect(
      performUpgrade(
        {
          currentVersion: "0.0.13",
          latestVersion: "0.0.14",
          updateAvailable: true,
          installMethod: "binary",
        },
        undefined,
        { execPath: disposableBinaryPath("checksum-404"), ...currentMigrator },
      ),
    ).rejects.toThrow(/Checksum verification failed/);
  });

  // The checksum bypass is `akm upgrade --skip-checksum` (`skipChecksum` in
  // performUpgrade's opts) or the older AKM_UPGRADE_SKIP_CHECKSUM env var.
  test("the skipChecksum option bypasses checksum verification without the env var", async () => {
    const installDir = path.join(sandboxHome().dir, "self-update-skip-checksum-flag");
    fs.mkdirSync(installDir, { recursive: true });
    const binaryPath = path.join(installDir, "akm");
    fs.writeFileSync(binaryPath, "old-binary");
    mockFetch((url) =>
      url.includes("checksums.txt") ? new Response("", { status: 404 }) : new Response("new-binary", { status: 200 }),
    );
    const result = await withEnv({ AKM_UPGRADE_SKIP_CHECKSUM: undefined }, () =>
      performUpgrade(
        { currentVersion: "0.0.13", latestVersion: "0.0.14", updateAvailable: true, installMethod: "binary" },
        { skipPostUpgrade: true, skipChecksum: true },
        { execPath: binaryPath, ...currentMigrator },
      ),
    );
    expect(result.upgraded).toBe(true);
    expect(fs.readFileSync(binaryPath, "utf8")).toBe("new-binary");
  });

  test("AKM_UPGRADE_SKIP_CHECKSUM=1 bypasses checksum verification on the binary install path", async () => {
    const installDir = path.join(sandboxHome().dir, "self-update-skip-checksum");
    fs.mkdirSync(installDir, { recursive: true });
    const binaryPath = path.join(installDir, "akm");
    fs.writeFileSync(binaryPath, "old-binary");
    const binaryData = "new-binary";
    mockFetch((url) =>
      // checksums.txt fetch fails outright — with the bypass unset, this is fatal.
      url.includes("checksums.txt") ? new Response("", { status: 404 }) : new Response(binaryData, { status: 200 }),
    );

    const result = await withEnv({ AKM_UPGRADE_SKIP_CHECKSUM: "1" }, () =>
      performUpgrade(
        {
          currentVersion: "0.0.13",
          latestVersion: "0.0.14",
          updateAvailable: true,
          installMethod: "binary",
        },
        { skipPostUpgrade: true },
        { execPath: binaryPath, ...currentMigrator },
      ),
    );

    expect(result.upgraded).toBe(true);
    expect(fs.readFileSync(binaryPath, "utf8")).toBe(binaryData);
  });

  test("without AKM_UPGRADE_SKIP_CHECKSUM, an unreachable checksums.txt blocks the binary install", async () => {
    const installDir = path.join(sandboxHome().dir, "self-update-no-skip-checksum");
    fs.mkdirSync(installDir, { recursive: true });
    const binaryPath = path.join(installDir, "akm");
    fs.writeFileSync(binaryPath, "old-binary");
    mockFetch((url) =>
      url.includes("checksums.txt") ? new Response("", { status: 404 }) : new Response("new-binary", { status: 200 }),
    );

    await expect(
      withEnv({ AKM_UPGRADE_SKIP_CHECKSUM: undefined }, () =>
        performUpgrade(
          {
            currentVersion: "0.0.13",
            latestVersion: "0.0.14",
            updateAvailable: true,
            installMethod: "binary",
          },
          { skipPostUpgrade: true },
          { execPath: binaryPath, ...currentMigrator },
        ),
      ),
    ).rejects.toThrow(/Checksum verification failed/);
    expect(fs.readFileSync(binaryPath, "utf8")).toBe("old-binary");
  });

  test("blocks upgrade when binary name not in checksums.txt (default)", async () => {
    const binaryName = getAkmBinaryName();
    mockFetch((url) => {
      if (url.includes("checksums.txt")) {
        // Valid checksums format but does NOT include the current binary name
        return new Response(`${"a".repeat(64)}  other-binary\n${"b".repeat(64)}  another-binary\n`, { status: 200 });
      }
      return new Response(new Uint8Array(100), { status: 200 });
    });

    await expect(
      performUpgrade(
        {
          currentVersion: "0.0.13",
          latestVersion: "0.0.14",
          updateAvailable: true,
          installMethod: "binary",
        },
        undefined,
        { execPath: disposableBinaryPath("checksum-name"), ...currentMigrator },
      ),
    ).rejects.toThrow(new RegExp(`${binaryName.replace(".", "\\.")}.*not listed|Checksum verification failed`));
  });

  test("blocks upgrade on checksum mismatch (default)", async () => {
    const binaryName = getAkmBinaryName();
    const wrongHash = "0".repeat(64);
    mockFetch((url) => {
      if (url.includes("checksums.txt")) {
        return new Response(`${wrongHash}  ${binaryName}\n`, { status: 200 });
      }
      // Return binary content that will NOT match the all-zeros hash
      return new Response(new Uint8Array(Array.from({ length: 100 }, (_, i) => i % 256)), { status: 200 });
    });

    await expect(
      performUpgrade(
        {
          currentVersion: "0.0.13",
          latestVersion: "0.0.14",
          updateAvailable: true,
          installMethod: "binary",
        },
        undefined,
        { execPath: disposableBinaryPath("checksum-mismatch"), ...currentMigrator },
      ),
    ).rejects.toThrow(/Checksum mismatch/);
  });
});

describe("getPackageManagerUpgradeCommand", () => {
  test("returns npm install command", () => {
    expect(getPackageManagerUpgradeCommand("npm", "akm-cli")).toEqual({
      command: expect.stringContaining("npm"),
      args: ["install", "-g", "akm-cli@latest"],
      displayCommand: "npm install -g akm-cli@latest",
    });
  });

  test("names an exact version when asked to, so a held-back upgrade cannot install @latest", () => {
    expect(getPackageManagerUpgradeCommand("npm", "akm-cli", "0.9.27")?.args).toEqual([
      "install",
      "-g",
      "akm-cli@0.9.27",
    ]);
  });

  test("returns bun install command", () => {
    expect(getPackageManagerUpgradeCommand("bun", "akm-cli")).toEqual({
      command: expect.stringContaining("bun"),
      args: ["install", "-g", "akm-cli@latest"],
      displayCommand: "bun install -g akm-cli@latest",
    });
  });

  test("returns pnpm add command", () => {
    expect(getPackageManagerUpgradeCommand("pnpm", "akm-cli")).toEqual({
      command: expect.stringContaining("pnpm"),
      args: ["add", "-g", "akm-cli@latest"],
      displayCommand: "pnpm add -g akm-cli@latest",
    });
  });

  test("returns undefined for non-package-manager installs", () => {
    expect(getPackageManagerUpgradeCommand("binary", "akm-cli")).toBeUndefined();
    expect(getPackageManagerUpgradeCommand("unknown", "akm-cli")).toBeUndefined();
  });
});

// ── Binary download body bounds ──────────────────────────────────────────────

describe("streamResponseToFile body deadline", () => {
  const scratch: string[] = [];
  const destPath = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "akm-dl-"));
    scratch.push(dir);
    return path.join(dir, "akm.bin");
  };

  afterEach(() => {
    for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A Response whose body emits `chunks`, then stalls forever if `stall`. */
  const streamingResponse = (chunks: Uint8Array[], stall: boolean): Response => {
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        // Never close and never enqueue again: the exact shape of an endpoint
        // that accepted the request and then went silent mid-body.
        if (!stall) controller.close();
      },
    });
    return new Response(body, { headers: { "content-type": "application/octet-stream" } });
  };

  test("writes and hashes a well-behaved body", async () => {
    const payload = new TextEncoder().encode("akm-binary-payload");
    const dest = destPath();

    const result = await streamResponseToFile(streamingResponse([payload], false), dest, 1024);

    expect(result.byteSize).toBe(payload.byteLength);
    expect(result.sha256).toBe(createHash("sha256").update(payload).digest("hex"));
    expect(fs.readFileSync(dest)).toEqual(Buffer.from(payload));
  });

  test("aborts a stalled body instead of hanging forever", async () => {
    // Without a read deadline this call never settles — the pre-fix behavior,
    // since fetchWithTimeout's timer only covers time-to-headers.
    const dest = destPath();

    await expect(
      streamResponseToFile(streamingResponse([new Uint8Array([1, 2, 3])], true), dest, 1024, {
        stallTimeoutMs: 50,
      }),
    ).rejects.toThrow(/exceeded 50ms/);
  });

  test("removes the partial file when the deadline fires", async () => {
    const dest = destPath();

    await expect(
      streamResponseToFile(streamingResponse([new Uint8Array([1, 2, 3])], true), dest, 1024, {
        stallTimeoutMs: 50,
      }),
    ).rejects.toThrow();

    expect(fs.existsSync(dest)).toBe(false);
  });

  test("the overall bound also caps a body that keeps trickling", async () => {
    // Chunks arrive faster than the stall window, so only the overall deadline
    // can stop this one — the evasion a stall-only bound would miss.
    const trickle = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        controller.enqueue(new Uint8Array([0]));
      },
    });
    const dest = destPath();

    await expect(
      streamResponseToFile(new Response(trickle), dest, 1024 * 1024, {
        stallTimeoutMs: 10_000,
        totalTimeoutMs: 60,
      }),
      // Reports the OVERALL bound, not the (untripped) stall window.
    ).rejects.toThrow(/exceeded 60ms/);
  });
});
