// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Pure helpers behind the workspace operations: config redaction and the git reads. */

import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactUrlCredentials, redactUrlsInText } from "../../src/core/redaction";
import { readBundleGitStatus, readFileRevision, readRecentCommits } from "../../src/sources/providers/git-read";
import { isSecretEnvName, redactForUi, scrubUrlCredentials } from "../../src/workspace/redact";
import { git, makeGitRepo } from "../_helpers/git";
import { withEnv } from "../_helpers/sandbox";

// biome-ignore lint/suspicious/noExplicitAny: redacted trees are asserted field by field below
type Json = Record<string, any>;

describe("redactForUi", () => {
  test("masks secret-like string values by key, keeps symbolic references and numbers", () => {
    const redacted = redactForUi({
      connections: {
        a: { apiKey: "sk-live-1", apiKeyFile: "/run/key", maxTokens: 4096, model: "m" },
        b: { apiKey: "$B_KEY", credential: "${secrets/deploy}" },
      },
      webhookToken: "tok",
      password: "pw",
      authorization: "Bearer x",
    }) as Json;
    expect(redacted.connections.a.apiKey).toBe("[redacted]");
    expect(redacted.connections.a.maxTokens).toBe(4096);
    expect(redacted.connections.a.model).toBe("m");
    expect(redacted.connections.b).toEqual({ apiKey: "$B_KEY", credential: "${secrets/deploy}" });
    expect(redacted.webhookToken).toBe("[redacted]");
    expect(redacted.password).toBe("[redacted]");
    expect(redacted.authorization).toBe("[redacted]");
  });

  test("masks every value under an env or secrets key", () => {
    const redacted = redactForUi({ run: { env: { FOO: "bar", N: 3, ok: true } }, secrets: ["a", "b"] }) as Json;
    expect(redacted.run.env).toEqual({ FOO: "[redacted]", N: "[redacted]", ok: "[redacted]" });
    expect(redacted.secrets).toEqual(["[redacted]", "[redacted]"]);
  });
});

describe("URL credentials", () => {
  test("userinfo and credential query parameters are masked; other URLs are untouched", () => {
    expect(redactUrlCredentials("https://user:pw@example.com/path")).toBe("https://example.com/path");
    expect(redactUrlCredentials("https://example.com/v1?token=abc&q=1")).toBe(
      "https://example.com/v1?token=%5Bredacted%5D&q=1",
    );
    expect(redactUrlCredentials("https://example.com/v1?q=1")).toBe("https://example.com/v1?q=1");
    expect(redactUrlCredentials("not a url")).toBe("not a url");
  });

  test("an address no URL parser accepts is masked too", () => {
    expect(redactUrlCredentials("https://user:pw@example.com:badport/x.git")).toBe(
      "https://[redacted]@example.com:badport/x.git",
    );
    expect(redactUrlCredentials("https://user:p/w@x@example.com/x.git")).toBe("https://[redacted]@example.com/x.git");
    expect(redactUrlCredentials("https://example.com:badport/x?token=abc&q=1")).toBe(
      "https://example.com:badport/x?token=[redacted]&q=1",
    );
    for (const address of ["u:s3cret@h.test/o/r", "s3cret@h.test/o/r", "s3cret:x-oauth-basic@h.test"]) {
      expect(redactUrlCredentials(address)).toStartWith("[redacted]@h.test");
    }
    for (const address of [
      "https:/u:s3cret@h.test:bad/x",
      "https//u:s3cret@h.test/x",
      " https://s3cret@h.test:bad/x",
    ]) {
      expect(redactUrlCredentials(address)).not.toContain("s3cret");
    }
  });

  test("an address without a credential is returned as it was", () => {
    for (const address of [
      "https://example.com:badport/x.git",
      "git@github.com:o/r.git",
      "github:o/r#main",
      "file:///srv/a@b/c",
    ]) {
      expect(redactUrlCredentials(address)).toBe(address);
    }
    expect(redactUrlCredentials("ssh://git:s3cret@example.com/o/r")).toBe("ssh://example.com/o/r");
  });

  test("text keeps a word that only looks like an address", () => {
    const text = "npm i https://registry.test:bad/@scope/pkg, then open https://u:s3cret@h.test/x";
    expect(redactUrlsInText(text)).toBe("npm i https://registry.test:bad/@scope/pkg, then open https://h.test/x");
  });

  test("scrubUrlCredentials finds URLs inside longer strings, at any depth", () => {
    const scrubbed = scrubUrlCredentials({
      a: [{ b: "llm default: https://h.test/x?api_key=SECRET (see docs)" }],
      n: 1,
    });
    expect(JSON.stringify(scrubbed)).not.toContain("SECRET");
    expect(JSON.stringify(scrubbed)).toContain("llm default: https://h.test/x?api_key=");
  });

  test("environment variable names that hold credentials are recognised", () => {
    expect(isSecretEnvName("AKM_LLM_API_KEY")).toBe(true);
    expect(isSecretEnvName("AKM_BUNDLE_DIR")).toBe(false);
  });
});

describe("a git read that fails is reported, not read as a pristine repository", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const repo = () => makeGitRepo({ register: (dir) => made.push(dir) });

  test("a .git that git cannot open carries git's own message, in status and in history", async () => {
    const dir = repo();
    fs.rmSync(`${dir}/.git`, { recursive: true });
    fs.mkdirSync(`${dir}/.git`);
    const status = await readBundleGitStatus(dir);
    expect(status?.error).toContain("not a git repository");
    expect((await readRecentCommits(dir, 5))?.error).toContain("not a git repository");
    expect((await readRecentCommits(dir, 5))?.commits).toEqual([]);
  });

  test("history lists each commit's own sha, author, date and subject, and judges no origin from the subject", async () => {
    const dir = repo();
    fs.writeFileSync(`${dir}/note.md`, "x\n");
    git(dir, ["add", "note.md"]);
    git(dir, ["commit", "-q", "-m", "Remember to rotate the key"]);
    const read = await readRecentCommits(dir, 1);
    const commit = read?.commits[0];
    expect(commit).toMatchObject({ subject: "Remember to rotate the key", paths: ["note.md"], pathCount: 1 });
    expect(commit?.author).toBeTruthy();
    expect(Date.parse(commit?.time ?? "")).not.toBeNaN();
    expect(commit).not.toHaveProperty("origin");
  });

  test("git output of more than 16 MB is read whole, not reported as a failure", async () => {
    const dir = repo();
    const big = "x".repeat(17 * 1024 * 1024);
    fs.writeFileSync(`${dir}/big.md`, big);
    git(dir, ["add", "big.md"]);
    git(dir, ["commit", "-q", "-m", "big"]);
    const sha = (await readRecentCommits(dir, 1))?.commits[0]?.sha ?? "";
    expect((await readFileRevision(dir, "big.md", sha))?.after).toBe(big);
  });

  test("one status names the branch beside its upstream, and counts what a sync commits: no nested repository, no ignored file", async () => {
    const dir = repo();
    fs.writeFileSync(`${dir}/tracked.log`, "x\n");
    fs.writeFileSync(`${dir}/.gitignore`, "*.log\n");
    git(dir, ["add", "-f", "tracked.log", ".gitignore"]);
    git(dir, ["commit", "-q", "-m", "a tracked file the rules ignore"]);
    git(dir, ["checkout", "-q", "-b", "work"]);
    git(dir, ["update-ref", "refs/remotes/origin/work", "HEAD~1"]);
    git(dir, ["config", "remote.origin.url", dir]);
    git(dir, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
    git(dir, ["branch", "-q", "--set-upstream-to=origin/work"]);
    fs.writeFileSync(`${dir}/tracked.log`, "changed\n");
    fs.writeFileSync(`${dir}/ignored.log`, "x\n");
    fs.writeFileSync(`${dir}/new.md`, "x\n");
    git(dir, ["init", "-q", "nested"]);
    fs.writeFileSync(`${dir}/nested/inside.md`, "x\n");
    expect(await readBundleGitStatus(dir)).toMatchObject({
      error: null,
      branch: "work",
      upstream: "origin/work",
      ahead: 1,
      behind: 0,
      uncommitted: 1,
    });
  });

  test("a detached HEAD and a repository with no commits are answers, not failures", async () => {
    const dir = repo();
    git(dir, ["checkout", "-q", "--detach"]);
    expect(await readBundleGitStatus(dir)).toMatchObject({ error: null, branch: null, uncommitted: 0 });
    const empty = makeGitRepo({ register: (d) => made.push(d) });
    git(empty, ["update-ref", "-d", "HEAD"]);
    fs.rmSync(`${empty}/.git/refs/heads`, { recursive: true, force: true });
    fs.mkdirSync(`${empty}/.git/refs/heads`);
    expect(await readBundleGitStatus(empty)).toMatchObject({ error: null, lastCommit: null });
    expect(await readRecentCommits(empty, 5)).toEqual({ commits: [], error: null });
  });
});

describe("the workspace's git reads", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test("a GIT_DIR exported by a hook does not redirect status or history", async () => {
    const dir = makeGitRepo({ register: (d) => made.push(d) });
    git(dir, ["checkout", "-q", "-b", "fixture-branch"]);
    const throwaway = fs.mkdtempSync(path.join(os.tmpdir(), "akm-git-read-hook-"));
    made.push(throwaway);
    git(throwaway, ["init", "--bare", "-q"]);

    const [status, recent] = await withEnv(
      { GIT_DIR: throwaway },
      async () => [await readBundleGitStatus(dir), await readRecentCommits(dir, 1)] as const,
    );

    expect(status).toMatchObject({ error: null, branch: "fixture-branch", uncommitted: 0 });
    expect(status?.lastCommit?.subject).toBe("fixture");
    expect(recent?.commits[0]?.subject).toBe("fixture");
  });
});
