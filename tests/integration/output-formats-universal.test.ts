// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * D7 — every `--format` value works on every non-exempt command.
 *
 * Before D7 there were three inconsistent failure modes on a contract
 * `STABILITY.md` calls Stable: `md` silently emitted the JSON envelope
 * everywhere except `akm health`, and `akm health` did not reach `output()`
 * because it intercepted the format itself.
 *
 * This suite is deliberately table-driven over real commands rather than over
 * hand-picked payloads: a new command inherits the coverage, and the failure it
 * catches is the one that actually shipped — a format that "works" by handing
 * back a different format's bytes.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { runCliCapture } from "../_helpers/cli";
import {
  type Cleanup,
  sandboxStashDir,
  sandboxXdgCacheHome,
  sandboxXdgConfigHome,
  sandboxXdgDataHome,
  writeSandboxConfig,
} from "../_helpers/sandbox";

const FORMATS = ["json", "jsonl", "yaml", "text", "md"] as const;

/** Values planted in an env file (assignment and comment) and a secret: no output may carry them. */
const LEAK_SENTINELS = ["env-value-sentinel-7f3a", "env-comment-sentinel-7f3a", "secret-value-sentinel-7f3a"];

function expectNoLeak(result: { stdout: string; stderr: string }): void {
  for (const sentinel of LEAK_SENTINELS) expect(`${result.stdout}${result.stderr}`).not.toContain(sentinel);
}

/**
 * Read-only commands exercised in every format. Each must be safe to run
 * against an empty-ish stash and must reach `output()` — that is the contract
 * under test.
 */
const READ_COMMANDS: readonly (readonly string[])[] = [
  ["search", "alias"],
  ["bundle", "list"],
  ["info"],
  ["config", "list"],
  ["env", "list"],
  ["secret", "list"],
  ["proposal", "list"],
  ["health"],
];

let stashDir = "";
let cleanup: Cleanup = () => {};

beforeEach(async () => {
  const dataResult = sandboxXdgDataHome();
  const cacheResult = sandboxXdgCacheHome(dataResult.cleanup);
  const cfgResult = sandboxXdgConfigHome(cacheResult.cleanup);
  const stashResult = sandboxStashDir(cfgResult.cleanup);
  stashDir = stashResult.dir;
  cleanup = stashResult.cleanup;

  const notePath = path.join(stashDir, "memories", "alias-note.md");
  fs.mkdirSync(path.dirname(notePath), { recursive: true });
  fs.writeFileSync(notePath, ["---", "description: Shell alias tip", "---", "", "Use aliases.", ""].join("\n"), "utf8");
  fs.mkdirSync(path.join(stashDir, "env"), { recursive: true });
  fs.writeFileSync(
    path.join(stashDir, "env", "leak.env"),
    `LEAK_KEY=${LEAK_SENTINELS[0]}\n# OLD_KEY=${LEAK_SENTINELS[1]}\n`,
    "utf8",
  );
  fs.mkdirSync(path.join(stashDir, "secrets"), { recursive: true });
  fs.writeFileSync(path.join(stashDir, "secrets", "leak.key"), `${LEAK_SENTINELS[2]}\n`, "utf8");
  // Reads never build the index: search and curate need one to return the note.
  await runCliCapture(["index"]);
});

afterEach(() => {
  cleanup();
  cleanup = () => {};
  stashDir = "";
});

describe("every --format value produces real output on every read command", () => {
  for (const command of READ_COMMANDS) {
    for (const format of FORMATS) {
      test(`akm ${command.join(" ")} --format ${format}`, async () => {
        const result = await runCliCapture([...command, `--format=${format}`]);

        // `akm health` exits 4 on a health warning, which is success-shaped.
        expect([0, 4]).toContain(result.code);
        expect(result.stdout.trim().length).toBeGreaterThan(0);
        expectNoLeak(result);

        if (format === "md") {
          // Must not be the JSON envelope wearing a markdown flag — that silent
          // wrong-format output is exactly what D7 removed.
          expect(result.stdout.trimStart().startsWith("{")).toBe(false);
        }
        if (format === "text") {
          // Same guard as `md`, symmetric: a command with no registered text
          // formatter must fall through to the generic text renderer, not to
          // the JSON envelope wearing a text flag (that silent wrong-format
          // output shipped undetected because this suite only checked
          // non-empty output for `text` — see `renderGenericText` in
          // `output()`'s `text` case, src/cli/shared.ts).
          expect(result.stdout.trimStart().startsWith("{")).toBe(false);
          // Stronger than the `md` guard above on purpose: an earlier cut of
          // this fallback reused `renderGenericMarkdown` for `text`, which
          // passed the JSON-envelope check above while still emitting `#`
          // heading markers, `_..._` emphasis, and `| ... |` table syntax —
          // markdown wearing a text flag instead of JSON wearing one. Assert
          // no markdown heading-marker line at all, which is exactly what
          // that reuse would have produced for every top-level and nested
          // key (`renderGenericMarkdown` headers each key it recurses into).
          expect(result.stdout).not.toMatch(/^#{1,6}\s/m);
        }
        if (format === "json") {
          expect(() => JSON.parse(result.stdout)).not.toThrow();
        }
      });
    }
  }
});

// `show` prints a `# type: name` header in text, which the table's heading check refuses, so it is checked here.
describe("show of a protected asset prints no planted value in any format", () => {
  test("the planted assets are listed by name", async () => {
    expect((await runCliCapture(["env", "list", "--format=json"])).stdout).toContain("leak");
    expect((await runCliCapture(["secret", "list", "--format=json"])).stdout).toContain("leak.key");
  });

  for (const ref of ["env/leak", "secrets/leak.key"]) {
    for (const format of FORMATS) {
      test(`akm show ${ref} --format ${format}`, async () => {
        const result = await runCliCapture(["show", ref, `--format=${format}`]);
        expect(result.code, result.stderr).toBe(0);
        expectNoLeak(result);
      });
    }
  }
});

describe("--format html is refused", () => {
  test("a read command exits 2 and names AKM Desktop and --format md", async () => {
    const result = await runCliCapture(["bundle", "list", "--format=html"]);

    expect(result.code).toBe(2);
    expect(`${result.stdout}${result.stderr}`).toMatch(/AKM Desktop/);
    expect(`${result.stdout}${result.stderr}`).toMatch(/--format md/);
  });

  test("a mutating command is refused before it writes", async () => {
    const result = await runCliCapture(["remember", "html format probe", "--format=html"]);

    expect(result.code).toBe(2);
    expect(fs.readdirSync(path.join(stashDir, "memories"))).toEqual(["alias-note.md"]);
  });
});

describe("akm health keeps its bespoke report through the registry", () => {
  test("--format md renders the per-run table for a run-grouped read", async () => {
    const result = await runCliCapture(["health", "--group-by=run", "--format=md"]);

    expect([0, 4]).toContain(result.code);
    expect(result.stdout.trim().length).toBeGreaterThan(0);
    expect(result.stdout.trimStart().startsWith("{")).toBe(false);
  });
});

describe("curate --pack honours --format", () => {
  const pack = async (format: (typeof FORMATS)[number]) => {
    const result = await runCliCapture(["curate", "alias", "--pack", "2000", `--format=${format}`]);
    expect(result.code).toBe(0);
    return result.stdout;
  };

  test("json is the items array", async () => {
    const items = JSON.parse(await pack("json"));
    expect(items.map((item: { ref: string }) => item.ref)).toEqual([expect.stringContaining("alias-note")]);
  });

  test("jsonl is one record per line", async () => {
    const lines = (await pack("jsonl")).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string).ref).toContain("alias-note");
  });

  test("yaml parses to the items array", async () => {
    const items = Bun.YAML.parse(await pack("yaml")) as { ref: string }[];
    expect(items[0]?.ref).toContain("alias-note");
  });

  test("md and text are not JSON; md is the markdown packed text, not a table", async () => {
    for (const format of ["md", "text"] as const) {
      const out = await pack(format);
      expect(out).toContain("alias-note");
      expect(out.trimStart().startsWith("[")).toBe(false);
    }
    const md = await pack("md");
    expect(md).toMatch(/^## .*alias-note/m);
    expect(md).not.toContain("| ref |");
  });
});

describe("jsonl per-line records are limited to the pack", () => {
  test("config get of an array value stays one line", async () => {
    const result = await runCliCapture(["config", "get", "registries", "--format=jsonl"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
    expect(Array.isArray(JSON.parse(result.stdout))).toBe(true);
  });
});

describe("config get --format text prints the value itself", () => {
  // A scalar used to be walked as an object: a string printed one `index=char`
  // line per character, a boolean or number printed "(empty config)", and an
  // unset key failed with exit 70.
  test.each([
    ["a string", "semanticSearchMode", "off\n"],
    ["a boolean", "usage.capture", "false\n"],
    ["a number", "archiveRetentionDays", "30\n"],
    ["an unset key", "defaultWriteTarget", "\n"],
  ])("%s", async (_label, key, expected) => {
    writeSandboxConfig({ semanticSearchMode: "off", usage: { capture: false }, archiveRetentionDays: 30 });
    const result = await runCliCapture(["config", "get", key, "--format=text"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toBe(expected);
  });

  test("an object value keeps its key=value lines", async () => {
    writeSandboxConfig({ usage: { capture: false } });
    const result = await runCliCapture(["config", "get", "usage", "--format=text"]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("capture=false\n");
  });
});
