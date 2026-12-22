// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// INTEGRATION TEST — a `#<ref>` on a full github.com address names the branch the bundle follows, from the first add
// and for a config that already holds such an address. A process-scoped Git insteadOf rule maps https://github.com/t/
// to a local folder, so no network is used.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, saveConfig } from "../../../src/core/config/config";
import { getDataDir } from "../../../src/core/paths";
import {
  applyBundleCheckoutsMigration,
  inspectBundleCheckoutsMigration,
} from "../../../src/migrate/steps/bundle-checkouts/bundle-checkouts-migrate";
import { getCachePaths } from "../../../src/sources/git-url";
import { cloneMissingBundles } from "../../../src/sources/providers/git-checkout";
import { runCliCapture } from "../../_helpers/cli";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let remote: string;

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

/** A repository whose `main` and `dev` branches each hold a skill of their own. */
function createRemote(): string {
  const repo = path.join(storage.root, "mapped", "repo");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "--initial-branch=main");
  git(repo, "config", "user.name", "AKM Test");
  git(repo, "config", "user.email", "akm@example.test");
  git(repo, "config", "commit.gpgsign", "false");
  for (const branch of ["main", "dev"]) {
    if (branch === "dev") git(repo, "checkout", "-b", "dev");
    fs.mkdirSync(path.join(repo, "skills", `on-${branch}`), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "skills", `on-${branch}`, "SKILL.md"),
      `---\ndescription: ${branch}\n---\n\n# ${branch}\n`,
    );
    git(repo, "add", ".");
    git(repo, "commit", "-m", branch);
  }
  git(repo, "checkout", "main");
  return repo;
}

function mapped<T>(fn: () => Promise<T>): Promise<T> {
  return withEnv(
    {
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${pathToFileURL(path.join(storage.root, "mapped")).href}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/t/",
    },
    fn,
  );
}

const checkoutOf = (name: string) => path.join(getDataDir(), "bundles", name);

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  saveConfig({ semanticSearchMode: "off" });
  remote = createRemote();
});

afterEach(() => {
  storage.cleanup();
});

describe("a #<ref> on a github.com address", () => {
  for (const address of ["https://github.com/t/repo.git#dev", "https://github.com/t/repo#dev"]) {
    test(`${address} adds the bundle on that branch`, async () => {
      await mapped(async () => {
        const added = await runCliCapture(["bundle", "add", address, "--name", "x"]);
        expect(added.code, added.stderr).toBe(0);
        expect(git(checkoutOf("x"), "symbolic-ref", "--short", "HEAD")).toBe("dev");
        expect(fs.existsSync(path.join(checkoutOf("x"), "skills", "on-dev"))).toBe(true);
        const update = await runCliCapture(["bundle", "update", "x"]);
        expect(update.code, update.stderr).toBe(0);
      });
    }, 60_000);
  }

  test("an unusable ref is refused, naming the address", async () => {
    await mapped(async () => {
      const added = await runCliCapture(["bundle", "add", "https://github.com/t/repo.git#a..b", "--name", "x"]);
      expect(added.code).not.toBe(0);
      expect(added.stderr).toContain("a..b");
      expect(fs.existsSync(checkoutOf("x"))).toBe(false);
    });
  }, 60_000);

  describe("a config that already holds the address, with a checkout on the default branch", () => {
    const address = "https://github.com/t/repo.git#dev";
    beforeEach(() => {
      git(storage.root, "clone", remote, checkoutOf("x"));
      saveConfig({ semanticSearchMode: "off", bundles: { x: { git: address } } });
    });

    test("an update refuses and keeps local commits and edits, which the person then moves", async () => {
      const checkout = checkoutOf("x");
      git(checkout, "config", "user.name", "AKM Test");
      git(checkout, "config", "user.email", "akm@example.test");
      fs.writeFileSync(path.join(checkout, "committed"), "mine");
      git(checkout, "add", "committed");
      git(checkout, "commit", "-m", "mine");
      fs.writeFileSync(path.join(checkout, "uncommitted"), "mine too");

      await mapped(async () => {
        const refused = await runCliCapture(["bundle", "update", "x"]);
        expect(refused.code).not.toBe(0);
        expect(refused.stderr).toContain("on branch main; the bundle follows dev");
        expect(git(checkout, "symbolic-ref", "--short", "HEAD")).toBe("main");
        expect(fs.readFileSync(path.join(checkout, "uncommitted"), "utf8")).toBe("mine too");
        expect(git(checkout, "log", "-1", "--format=%s")).toBe("mine");

        git(checkout, "checkout", "dev");
        const update = await runCliCapture(["bundle", "update", "x"]);
        expect(update.code, update.stderr).toBe(0);
      });
    }, 60_000);

    test("a legacy mirror of the default branch is not taken for the bundle, and the update clones it afresh", async () => {
      fs.rmSync(checkoutOf("x"), { recursive: true, force: true });
      const mirror = getCachePaths("https://github.com/t/repo").repoDir;
      git(storage.root, "clone", remote, mirror);

      await mapped(async () => {
        const update = await runCliCapture(["bundle", "update", "x"]);
        expect(update.code, update.stderr).toBe(0);
        expect(git(checkoutOf("x"), "symbolic-ref", "--short", "HEAD")).toBe("dev");
        expect(loadConfig().bundles?.x?.git).toBe(address);
      });
      expect(fs.existsSync(path.join(mirror, "skills", "on-main"))).toBe(true);
    }, 60_000);
  });

  describe("a bundle whose address akm cannot read", () => {
    const unreadable = "https://github.com/t/repo#a..b";
    beforeEach(() => {
      saveConfig({
        semanticSearchMode: "off",
        bundles: { bad: { git: unreadable }, good: { git: "https://github.com/t/repo.git#dev" } },
      });
    });

    test("does not stop another bundle's migration", async () => {
      git(
        storage.root,
        "clone",
        "--branch",
        "dev",
        remote,
        getCachePaths("https://github.com/t/repo/tree/dev").repoDir,
      );
      expect(inspectBundleCheckoutsMigration().bundleCheckouts.bundles.map((b) => b.bundleId)).toEqual(["good"]);
      const applied = await applyBundleCheckoutsMigration();
      expect(applied.status).toBe("current");
      expect(git(checkoutOf("good"), "symbolic-ref", "--short", "HEAD")).toBe("dev");
    }, 60_000);

    test("does not stop another bundle's clone", async () => {
      await mapped(async () => {
        cloneMissingBundles(loadConfig());
      });
      expect(git(checkoutOf("good"), "symbolic-ref", "--short", "HEAD")).toBe("dev");
      expect(fs.existsSync(checkoutOf("bad"))).toBe(false);
    }, 60_000);
  });
});
