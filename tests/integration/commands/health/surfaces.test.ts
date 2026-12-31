// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * 08 "surfaces" advisory group for `akm health` (binary-config-skew,
 * egress-endpoints). Every collector is silent (`undefined`) when there is
 * nothing to report; only `egress-endpoints` emits a pass-status informational entry whenever any
 * remote endpoint is configured.
 */

import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectConfigSkewAdvisory } from "../../../../src/commands/health/config-skew";
import { collectEgressAdvisory } from "../../../../src/commands/health/egress";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("collectConfigSkewAdvisory (08-F3)", () => {
  test("warns when the on-disk configVersion is newer than this binary's", () => {
    const dir = makeTempDir("akm-surfaces-skew-");
    const configPath = path.join(dir, "config.json");
    fs.writeFileSync(configPath, JSON.stringify({ configVersion: "99.0.0" }));

    const adv = collectConfigSkewAdvisory(configPath);
    expect(adv?.name).toBe("binary-config-skew");
    expect(adv?.status).toBe("warn");
    expect(adv?.message).toContain("99.0.0");
  });

  test("warns for a config.json that carries comments", () => {
    const dir = makeTempDir("akm-surfaces-skew-");
    const configPath = path.join(dir, "config.json");
    fs.writeFileSync(configPath, '{\n  // written by a newer akm\n  "configVersion": "99.0.0"\n}\n');

    const adv = collectConfigSkewAdvisory(configPath);
    expect(adv?.status).toBe("warn");
    expect(adv?.message).toContain("99.0.0");
  });

  test("warns on an unorderable configVersion written by a foreign akm", () => {
    const dir = makeTempDir("akm-surfaces-skew-");
    const configPath = path.join(dir, "config.json");
    fs.writeFileSync(configPath, JSON.stringify({ configVersion: "not-a-version" }));

    const adv = collectConfigSkewAdvisory(configPath);
    expect(adv?.status).toBe("warn");
  });

  test("silent when configVersion matches or predates the binary", () => {
    const dir = makeTempDir("akm-surfaces-skew-");
    const configPath = path.join(dir, "config.json");
    fs.writeFileSync(configPath, JSON.stringify({ configVersion: "0.8.0" }));
    expect(collectConfigSkewAdvisory(configPath)).toBeUndefined();

    fs.writeFileSync(configPath, JSON.stringify({ configVersion: 1 }));
    expect(collectConfigSkewAdvisory(configPath)).toBeUndefined();
  });

  test("silent when the config file is missing or malformed", () => {
    const dir = makeTempDir("akm-surfaces-skew-");
    expect(collectConfigSkewAdvisory(path.join(dir, "missing.json"))).toBeUndefined();
    const bad = path.join(dir, "bad.json");
    fs.writeFileSync(bad, "{nope");
    expect(collectConfigSkewAdvisory(bad)).toBeUndefined();
  });
});

describe("collectEgressAdvisory (08 surfaces 3/9)", () => {
  test("lists enabled registries, remote sources, LLM and embedding endpoints", () => {
    const adv = collectEgressAdvisory({
      registries: [
        { url: "https://example.com/index.json", name: "reg", enabled: true },
        { url: "https://disabled.example.com", name: "off", enabled: false },
      ],
      bundles: {
        team: { git: "https://github.com/x/y.git" },
        local: { path: "/stash" },
      },
      connections: { judge: { endpoint: "http://127.0.0.1:1234/v1/chat/completions" } },
      embedding: { endpoint: "http://127.0.0.1:8080" },
    });
    expect(adv?.name).toBe("egress-endpoints");
    expect(adv?.status).toBe("pass");
    const endpoints = adv?.evidence?.endpoints as string[];
    expect(endpoints).toContain("registry reg: https://example.com/index.json");
    expect(endpoints).toContain("source team (git): https://github.com/x/y.git");
    expect(endpoints).toContain("connection judge: http://127.0.0.1:1234/v1/chat/completions");
    expect(endpoints).toContain("embedding: http://127.0.0.1:8080");
    expect(endpoints.some((e) => e.includes("disabled.example.com"))).toBe(false);
    expect(endpoints.some((e) => e.includes("/stash"))).toBe(false);
  });

  test("silent when no remote endpoints are configured", () => {
    expect(collectEgressAdvisory({ bundles: { local: { path: "/stash" } } })).toBeUndefined();
    expect(collectEgressAdvisory(undefined)).toBeUndefined();
  });

  test("a token written as an address's user name is not listed", () => {
    const adv = collectEgressAdvisory({
      bundles: { a: { git: "https://s3cret@github.com/o/r.git" }, b: { git: "https://s3cret@github.com:badport/o/r" } },
      connections: { c: { endpoint: "https://s3cret@llm.test/v1" } },
      embedding: { endpoint: "https://s3cret@embed.test/v1" },
    });
    expect(adv?.evidence?.endpoints).toHaveLength(4);
    expect(JSON.stringify(adv)).not.toContain("s3cret");
  });

  test("never prints a credential carried in a configured URL", () => {
    const adv = collectEgressAdvisory({
      bundles: { team: { git: "https://bot:hunter2secret@git.example.com/team/stash.git" } },
      connections: { lab: { endpoint: "https://llm.example.com/v1?token=tok-abc123secret&x=1" } },
      embedding: { endpoint: "https://embed.example.com/v1?api_key=key-zz9secret" },
    });
    const text = JSON.stringify(adv);
    for (const secret of ["hunter2secret", "tok-abc123secret", "key-zz9secret"]) expect(text).not.toContain(secret);
    // The destinations themselves stay readable.
    for (const host of ["git.example.com/team/stash.git", "llm.example.com/v1", "embed.example.com/v1"])
      expect(text).toContain(host);
  });
});
