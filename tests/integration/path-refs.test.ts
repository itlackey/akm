import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmAdapter } from "../../src/core/adapter/adapters/akm-adapter";
import { buildFileContext } from "../../src/core/adapter/directory/file-context";
import {
  assetPathCandidatesForName,
  filesForRef,
  placementTypes,
  refForFile,
} from "../../src/core/asset/asset-placement";
import type { Asset } from "../../src/core/assets/asset";
import { findAsset, qualifyRef } from "../../src/core/assets/read";
import { assetType } from "../../src/core/assets/type";
import { listBundleAssets } from "../../src/core/assets/validate";
import { resetConfigCache } from "../../src/core/config/config";
import { isInstalledBundle, resolveEnvPath, resolveRefOwner } from "../../src/core/env-secret-ref";
import { substituteRefTokens } from "../../src/core/ref-token";
import { _resetWarnOnceForTests, _setWarnSinkForTests } from "../../src/core/warn";
import { resolveRefToken } from "../../src/execution/env/env-binding";
import { configureBundles } from "../_helpers/bundle-config";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../_helpers/sandbox";
import { withSeam } from "../_helpers/seams";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  _resetWarnOnceForTests();
});

afterEach(() => storage.cleanup());

function write(rel: string, content = "x\n"): string {
  const file = path.join(storage.stashDir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

const bundle = () => ({ id: "akm", adapter: "akm", root: storage.stashDir, writable: false });

describe("the placement pair: a file's ref and the files a ref can name", () => {
  // One sample file per placement type, in its type folder and out of it.
  const samples: Array<[type: string, rel: string, ref: string]> = [
    ["knowledge", "knowledge/auth.md", "knowledge/auth"],
    ["knowledge", "projects/openpalm/knowledge/auth.md", "projects/openpalm/knowledge/auth"],
    ["agent", "tools/agents/foo.md", "tools/agents/foo"],
    ["skill", "skills/review/SKILL.md", "skills/review"],
    ["skill", "tools/skills/review/SKILL.md", "tools/skills/review"],
    ["script", "scripts/run.sh", "scripts/run.sh"],
    ["script", "reports/data.js", "reports/data.js"],
    ["workflow", "workflows/release.md", "workflows/release"],
    ["env", "env/prod.env", "env/prod"],
    ["env", "env/.env", "env/default"],
    ["env", "team/env/.env", "team/env/default"],
    ["secret", "secrets/key.pem", "secrets/key.pem"],
    ["secret", "projects/x/secrets/token", "projects/x/secrets/token"],
    ["task", "tasks/nightly.yml", "tasks/nightly"],
    ["memory", "memories/vpn.md", "memories/vpn"],
    ["lesson", "WORK/lessons/x.md", "WORK/lessons/x"],
  ];

  test.each(samples)("%s %s has the ref %s, and inverting the ref yields the file", (type, rel, ref) => {
    const root = path.join(path.sep, "bundle");
    const file = path.join(root, rel);
    expect(refForFile(type, root, file)).toBe(ref);
    expect(assetPathCandidatesForName(type, root, ref)).toContain(file);
    expect(filesForRef(root, ref)).toContain(file);
  });

  test("every placement type is covered by a sample", () => {
    expect(new Set(samples.map(([type]) => type))).toEqual(
      new Set(
        placementTypes().filter(
          (t) => t !== "session" && t !== "fact" && t !== "command" && t !== "instruction" && t !== "rule",
        ),
      ),
    );
  });

  test("skills/SKILL.md and skills/x.md sit in the type folder and name no skill", () => {
    const root = path.join(path.sep, "bundle");
    expect(refForFile("skill", root, path.join(root, "skills", "SKILL.md"))).toBeUndefined();
    expect(refForFile("skill", root, path.join(root, "skills", "x.md"))).toBeUndefined();
    expect(refForFile("skill", root, path.join(root, "SKILL.md"))).toBeUndefined();
  });
});

describe("recognition gives a file its path as its ref", () => {
  test("a file under its type folder keeps its ref", () => {
    const file = write("knowledge/auth.md", "# Auth\n");
    expect(akmAdapter.recognize(bundle(), buildFileContext(storage.stashDir, file))?.conceptId).toBe("knowledge/auth");
  });

  test.each([
    ["tools/agents/foo.md", "tools/agents/foo"],
    ["projects/openpalm/knowledge/auth.md", "projects/openpalm/knowledge/auth"],
    ["reports/data.js", "reports/data.js"],
  ])("%s is %s", (rel, ref) => {
    const file = write(rel, "# Doc\n");
    const document = akmAdapter.recognize(bundle(), buildFileContext(storage.stashDir, file));
    expect(document?.conceptId).toBe(ref);
    expect(document?.ref).toBe(`akm//${ref}`);
    // The ref inverts to the file.
    expect(
      findAsset(
        qualifyRef(ref, { bundle: configureBundles([{ path: storage.stashDir, adapterId: "akm" }])[0] as string }),
      )?.entry.file,
    ).toBe(file);
  });
});

/** The type and id of every listed file, each id checked to lead back to its file. */
function recognized(): Record<string, string> {
  const assets = listBundleAssets({ name: "akm", path: storage.stashDir, adapterId: "akm" });
  return Object.fromEntries(
    assets.map(({ conceptId, entry }) => {
      expect(akmAdapter.read(bundle(), conceptId)?.entry.key).toBe(entry.key);
      const type = akmAdapter.recognize(bundle(), buildFileContext(storage.stashDir, entry.file as string))?.type;
      return [entry.key, `${type} ${conceptId}`];
    }),
  );
}

describe("a `skills` folder below another folder", () => {
  test("its Markdown files are what the folders above it say, each under its own id", () => {
    for (const rel of [
      "knowledge/skills/note.md",
      "knowledge/skills/other.md",
      "knowledge/skills/README.md",
      "memories/skills/m.md",
      "scripts/skills/note.md",
      "secrets/skills/token.md",
      "team/a/skills/note.md",
      "tools/skills/review/skills/note.md",
    ])
      write(rel);
    write("knowledge/skills/flow.md", "---\ntype: workflow\n---\n# Flow\n");

    expect(recognized()).toEqual({
      "knowledge/skills/README.md": "knowledge knowledge/skills/README",
      "knowledge/skills/flow.md": "workflow knowledge/skills/flow",
      "knowledge/skills/note.md": "knowledge knowledge/skills/note",
      "knowledge/skills/other.md": "knowledge knowledge/skills/other",
      "memories/skills/m.md": "memory memories/skills/m",
      "scripts/skills/note.md": "knowledge scripts/skills/note",
      "secrets/skills/token.md": "secret secrets/skills/token.md",
      "team/a/skills/note.md": "knowledge team/a/skills/note",
      "tools/skills/review/skills/note.md": "knowledge tools/skills/review/skills/note",
    });
  });

  test("a SKILL.md is a skill wherever it is, and the files beside it are its resources", () => {
    for (const rel of [
      "knowledge/skills/SKILL.md",
      "knowledge/skills/pdf/README.md",
      "knowledge/skills/pdf/SKILL.md",
      "notes/skills/x/SKILL.md",
      "skills/deploy/SKILL.md",
      "skills/deploy/references/workflows/api.md",
      "skills/grp/a/SKILL.md",
      "skills/grp/a/skills/ref.md",
      "skills/knowledge/SKILL.md",
      "skills/loose.md",
    ])
      write(rel);

    expect(recognized()).toEqual({
      "knowledge/skills/SKILL.md": "skill knowledge/skills",
      "knowledge/skills/pdf/README.md": "knowledge knowledge/skills/pdf/README",
      "knowledge/skills/pdf/SKILL.md": "skill knowledge/skills/pdf",
      "notes/skills/x/SKILL.md": "skill notes/skills/x",
      "skills/deploy/SKILL.md": "skill skills/deploy",
      "skills/deploy/references/workflows/api.md": "knowledge skills/deploy/references/workflows/api",
      "skills/grp/a/SKILL.md": "skill skills/grp/a",
      "skills/grp/a/skills/ref.md": "knowledge skills/grp/a/skills/ref",
      "skills/knowledge/SKILL.md": "skill skills/knowledge",
    });
  });
});

describe("a folder in `secrets/`", () => {
  test("holds secrets, whatever the folder and the file are called", () => {
    const secrets = [
      "secrets/agents/x.md",
      "secrets/commands/x.md",
      "secrets/env/x.env",
      "secrets/knowledge/a/x.md",
      "secrets/scripts/x.sh",
      "secrets/vendor/SKILL.md",
      "secrets/workflows/x.yml",
      "team/rules/secrets/commands/x.md",
      "team/tasks/secrets/commands/x.md",
      "team/secrets/commands/x.md",
    ];
    for (const rel of secrets) write(rel, "value\n");

    expect(recognized()).toEqual(Object.fromEntries(secrets.map((rel) => [rel, `secret ${rel}`])));
  });

  test("is a skill's or a note's folder where another type folder holds it", () => {
    write("skills/secrets/SKILL.md");
    write("knowledge/secrets/a/rotation.md");
    write("tools/skills/secrets/SKILL.md");

    expect(recognized()).toEqual({
      "knowledge/secrets/a/rotation.md": "knowledge knowledge/secrets/a/rotation",
      "skills/secrets/SKILL.md": "skill skills/secrets",
      "tools/skills/secrets/SKILL.md": "skill tools/skills/secrets",
    });
  });
});

describe("the old, type-folder-prefixed spelling of a loose file's ref", () => {
  test("still resolves once the ref itself misses, and warns once that it is outdated", async () => {
    const file = write("reports/x.md", "# Report\n");
    writeSandboxConfig({ semanticSearchMode: "off" });
    resetConfigCache();
    const warnings: string[] = [];
    await withSeam(
      _setWarnSinkForTests,
      (level, args) => {
        if (level === "warn") warnings.push(args.map(String).join(" "));
      },
      async () => {
        const current = findAsset(qualifyRef("reports/x"));
        expect(current?.entry.file).toBe(file);
        expect(warnings).toEqual([]);
        const old = findAsset(qualifyRef("knowledge/reports/x"));
        expect(old?.entry.file).toBe(file);
        expect(old?.conceptId).toBe("reports/x");
        findAsset(qualifyRef("knowledge/reports/x"));
      },
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/"knowledge\/reports\/x" is outdated.*"reports\/x"/);
  });

  test("a ref that names nothing under either spelling is still not found", () => {
    write("reports/x.md", "# Report\n");
    writeSandboxConfig({ semanticSearchMode: "off" });
    resetConfigCache();
    expect(findAsset(qualifyRef("knowledge/reports/missing"))).toBeUndefined();
  });
});

describe("env and secrets outside their folder", () => {
  function configure(): void {
    writeSandboxConfig({
      semanticSearchMode: "off",
      defaultBundle: "team",
      bundles: { team: { path: storage.stashDir } },
    });
    resetConfigCache();
  }

  test("a secret outside secrets/ is a secret: its token injects the value, qualified or not", () => {
    write("projects/x/secrets/key.pem", "s3cr3t-value\n");
    configure();
    expect(isInstalledBundle("team")).toBe(true);

    const owner = resolveRefOwner("team//projects/x/secrets/key.pem");
    expect(assetType(owner as Asset)).toBe("secret");
    expect(resolveRefToken("team//projects/x/secrets/key.pem")).toEqual({ kind: "secret", value: "s3cr3t-value" });

    const { values, missing, secretValues } = substituteRefTokens(
      { API_KEY: "${team//projects/x/secrets/key.pem}" },
      resolveRefToken,
      isInstalledBundle,
    );
    expect(values.API_KEY).toBe("s3cr3t-value");
    expect(missing).toEqual([]);
    expect(secretValues).toEqual(["s3cr3t-value"]);
  });

  test("a secret under secrets/ still injects its value, and a non-secret ref still yields a path", () => {
    write("secrets/token", "tok\n");
    const script = write("scripts/run.sh", "echo\n");
    configure();
    expect(resolveRefToken("secrets/token")).toEqual({ kind: "secret", value: "tok" });
    expect(resolveRefToken("scripts/run.sh")).toEqual({ kind: "path", path: script });
  });

  test("a file in a folder named for neither is not a secret", () => {
    const file = write("notes/token.md", "# not a secret\n");
    configure();
    expect(resolveRefToken("team//notes/token")).toEqual({ kind: "path", path: file });
    expect(assetType(resolveRefOwner("team//notes/token") as Asset)).not.toBe("secret");
  });

  test("an env outside env/ resolves by its owning file; a secret ref is refused as an env", () => {
    const loose = write("team/env/staging.env", "A=1\n");
    write("secrets/token", "tok\n");
    configure();
    const found = resolveEnvPath("team//team/env/staging");
    expect(found.asset.entry.file).toBe(loose);
    expect(found.written).toBe("team/env/staging");
    expect(() => resolveEnvPath("secrets/token")).toThrow(/Expected an env ref/);
  });
});
