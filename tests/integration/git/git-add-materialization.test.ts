// INTEGRATION TEST — opens a real index and shells out to Git while exercising
// the real bundle-add command. A process-scoped Git insteadOf rule maps the
// HTTPS-shaped CLI input to a local fixture repository, so no network is used.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveStashDir } from "../../../src/core/common";
import { loadConfig, primaryBundlePath, saveConfig } from "../../../src/core/config/config";
import { getDataDir } from "../../../src/core/paths";
import { runCliCapture } from "../../_helpers/cli";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;

function git(args: string[]): void {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
}

function createRemoteFixture(): string {
  const repo = path.join(storage.root, "remote");
  fs.mkdirSync(path.join(repo, "skills", "private-demo"), { recursive: true });
  fs.writeFileSync(
    path.join(repo, "skills", "private-demo", "SKILL.md"),
    "---\ndescription: Private Git materialization fixture\n---\n\n# Private demo\n",
  );
  git(["init", "--initial-branch=main", repo]);
  git(["-C", repo, "config", "user.name", "AKM Test"]);
  git(["-C", repo, "config", "user.email", "akm@example.test"]);
  git(["-C", repo, "config", "commit.gpgsign", "false"]);
  git(["-C", repo, "add", "."]);
  git(["-C", repo, "commit", "-m", "seed"]);
  return repo;
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  saveConfig({ semanticSearchMode: "off" });
});

afterEach(() => {
  storage.cleanup();
});

describe("akm bundle add --provider git", () => {
  test("the first remote can become the working bundle without a local directory", async () => {
    const remote = "https://fixture.invalid/project.git";
    await withEnv(
      {
        HOME: storage.root,
        AKM_BUNDLE_DIR: undefined,
        GIT_ALLOW_PROTOCOL: "file",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${pathToFileURL(createRemoteFixture()).href}.insteadOf`,
        GIT_CONFIG_VALUE_0: remote,
      },
      async () => {
        const added = await runCliCapture(["bundle", "add", remote, "--name", "project", "--writable"]);
        expect(added.code, added.stderr).toBe(0);
        const checkout = path.join(getDataDir(), "bundles", "project");
        expect(loadConfig().defaultBundle).toBe("project");
        expect(resolveStashDir()).toBe(checkout);
        expect(primaryBundlePath(loadConfig())).toBe(checkout);
        expect(JSON.parse(added.stdout).index.totalEntries).toBeGreaterThan(0);
        const write = await runCliCapture(["remember", "Project-specific setup instructions"]);
        expect(write.code, write.stderr).toBe(0);
        expect(fs.readdirSync(path.join(checkout, "memories")).length).toBeGreaterThan(0);
      },
    );
  });

  test("materializes, indexes, and preserves writable/auth settings before reporting success (#968/#970/#977)", async () => {
    const fixture = createRemoteFixture();
    const remoteUrl = "https://fixture.invalid/private-team.git";
    const fileUrl = pathToFileURL(fixture).href;

    const result = await withEnv(
      {
        GIT_ALLOW_PROTOCOL: "file",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${fileUrl}.insteadOf`,
        GIT_CONFIG_VALUE_0: remoteUrl,
        AKM_TEST_GIT_TOKEN: "test-only-token",
      },
      () =>
        runCliCapture([
          "bundle",
          "add",
          remoteUrl,
          "--provider",
          "git",
          "--name",
          "private-team",
          "--writable",
          "--credential",
          "$AKM_TEST_GIT_TOKEN",
          "--format=json",
        ]),
      30_000,
    );

    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    const output = JSON.parse(result.stdout) as { added: boolean; index?: { totalEntries?: number } };
    expect(output.added).toBe(true);
    expect(output.index?.totalEntries).toBeGreaterThan(0);

    expect(loadConfig().defaultBundle).toBeUndefined();
    const bundle = loadConfig().bundles?.["private-team"];
    expect(bundle?.writable).toBe(true);
    expect(bundle?.credential).toBe("$AKM_TEST_GIT_TOKEN");
    const checkout = path.join(getDataDir(), "bundles", "private-team");
    expect(fs.existsSync(path.join(checkout, ".git"))).toBe(true);
    expect(fs.existsSync(path.join(checkout, "skills", "private-demo", "SKILL.md"))).toBe(true);
  });
});

describe("sync of a managed Git default", () => {
  const remote = "https://fixture.invalid/project.git";

  test("a read-only default is pulled once without attempting a commit", async () => {
    const fixture = createRemoteFixture();
    await withEnv(
      {
        HOME: storage.root,
        AKM_BUNDLE_DIR: undefined,
        GIT_ALLOW_PROTOCOL: "file",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${pathToFileURL(fixture).href}.insteadOf`,
        GIT_CONFIG_VALUE_0: remote,
      },
      async () => {
        const added = await runCliCapture(["bundle", "add", remote, "--name", "project"]);
        expect(added.code, added.stderr).toBe(0);
        fs.writeFileSync(path.join(fixture, "incoming"), "remote");
        git(["-C", fixture, "add", "incoming"]);
        git(["-C", fixture, "commit", "-m", "incoming"]);
        const sync = await runCliCapture(["sync"]);
        expect(sync.code, sync.stderr).toBe(0);
        expect(JSON.parse(sync.stdout).bundles).toEqual([
          { name: "project", readOnly: true, outcome: "fast-forwarded" },
        ]);
        expect(fs.readFileSync(path.join(resolveStashDir(), "incoming"), "utf8")).toBe("remote");
      },
    );
  });

  test("unnamed local sync commits a nested Git default and respects the working directory override", async () => {
    const checkout = path.join(getDataDir(), "bundles", "project");
    git(["clone", createRemoteFixture(), checkout]);
    git(["-C", checkout, "config", "user.name", "AKM Test"]);
    git(["-C", checkout, "config", "user.email", "akm@example.test"]);
    saveConfig({
      semanticSearchMode: "off",
      defaultBundle: "project",
      bundles: { project: { git: remote, root: "skills", writable: true } },
    });
    fs.writeFileSync(path.join(checkout, "skills", "draft"), "work");
    const override = await withEnv({ AKM_BUNDLE_DIR: storage.stashDir }, () =>
      runCliCapture(["bundle", "sync", "--no-push"]),
    );
    expect(JSON.parse(override.stdout).committed).toBe(false);
    const sync = await withEnv({ AKM_BUNDLE_DIR: undefined }, () => runCliCapture(["bundle", "sync", "--no-push"]));
    expect(sync.code, sync.stderr).toBe(0);
    expect(JSON.parse(sync.stdout).committed).toBe(true);
    git(["-C", checkout, "show", "HEAD:skills/draft"]);
  });
});
