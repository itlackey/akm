// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * #952 — `renderReflectPromptPreview` (reflect.ts) renders the composed
 * reflect prompt for exactly one asset with no model call. `akm improve
 * <ref> --show-prompt` (improve-cli.ts) is its CLI surface.
 *
 * Under tests/integration (not tests/) because the read-only helpers reused
 * here (readRecentFeedback -> readEvents) open the real state.db.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { improveCommand } from "../../../../src/commands/improve/improve-cli";
import { akmReflect, renderReflectPromptPreview } from "../../../../src/commands/improve/reflect";
import { archiveProposal, createProposal } from "../../../../src/commands/proposal/repository";
import { REFLECT_TRUNCATION_MARKER } from "../../../../src/integrations/agent/prompts";
import { appendEvent } from "../../../../src/storage/events";
import { getStateDbPath, openStateDatabase } from "../../../../src/storage/state-db";
import { writeLesson } from "../../../_helpers/assets";
import { runCliCapture } from "../../../_helpers/cli";
import { makeConfig } from "../../../_helpers/factories";
import { withTestImproveLlm } from "../../../_helpers/improve-config";
import {
  type IsolatedAkmStorage,
  withIsolatedAkmStorage,
  withMockedFetch,
  writeSandboxConfig,
} from "../../../_helpers/sandbox";
import { snapshotTree } from "../../../_helpers/snapshot-tree";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => {
  storage.cleanup();
});

describe("renderReflectPromptPreview (#952)", () => {
  test("doctor prompt preserves legacy selection and output without model calls or writes", async () => {
    writeLesson(storage.stashDir, "test-lesson", "existing description", "existing usage");
    writeSandboxConfig(withTestImproveLlm(makeConfig(storage.stashDir)));
    const before = snapshotTree(storage.root);
    await withMockedFetch(
      async () => {
        const options = [
          "--task",
          "Inspect this guidance",
          "--connection",
          "default",
          "--model",
          "fixture-model",
          "--format",
          "json",
        ];
        const legacy = await runCliCapture(["improve", "lessons/test-lesson", "--show-prompt", ...options]);
        const alias = await runCliCapture(["doctor", "prompt", "lessons/test-lesson", ...options]);
        expect(legacy.code).toBe(0);
        expect(alias.code).toBe(0);
        expect(alias.stdout).toBe(legacy.stdout);
        expect(JSON.parse(alias.stdout).prompt).toContain("Inspect this guidance");
        const text = await runCliCapture(["doctor", "prompt", "lessons/test-lesson", "--format", "text"]);
        expect(text.code).toBe(0);
        expect(text.stdout).toContain("Current asset content");
        const invalid = await runCliCapture(["doctor", "prompt", "report"]);
        expect(invalid.code).not.toBe(0);
        expect(invalid.stdout + invalid.stderr).toContain("fully-qualified asset ref");
      },
      () => {
        throw new Error("prompt preview must not call a model");
      },
    );
    expect(snapshotTree(storage.root)).toEqual(before);
  });
  test("doctor prompt rejects extra positionals and -- tails without execution or writes", async () => {
    writeLesson(storage.stashDir, "test-lesson", "existing description", "existing usage");
    writeSandboxConfig(withTestImproveLlm(makeConfig(storage.stashDir)));
    const before = snapshotTree(storage.root);
    await withMockedFetch(
      async () => {
        for (const tail of [["extra"], ["--", "extra"], ["--"]]) {
          const result = await runCliCapture(["doctor", "prompt", "lessons/test-lesson", ...tail]);
          expect(result.code, result.stderr).toBe(2);
          expect(result.stdout).toBe("");
          expect(result.stderr).toContain("exactly one ref");
        }
      },
      () => {
        throw new Error("invalid prompt invocation must not call a model");
      },
    );
    expect(snapshotTree(storage.root)).toEqual(before);
  });
  test("renders the composed prompt for a fixture asset with the #952 framing and no engine call", async () => {
    const stashDir = storage.stashDir;
    writeLesson(stashDir, "test-lesson", "existing description", "existing usage");
    appendEvent({
      eventType: "feedback",
      ref: "lessons/test-lesson",
      metadata: { signal: "outdated", reason: "the example command no longer works" },
    });

    const config = withTestImproveLlm(makeConfig(stashDir));

    const preview = await withMockedFetch(
      () =>
        renderReflectPromptPreview({
          ref: "lessons/test-lesson",
          improveProfile: {},
          config,
          stashDir,
        }),
      () => {
        throw new Error("renderReflectPromptPreview must never call fetch — it makes no engine call");
      },
    );

    expect(preview.ref).toBe("lessons/test-lesson");
    expect(preview.engine).toBe("default");

    // #952 — feedback is framed as a signal, not a fact, and the actual
    // feedback signal is present so the field can see it echoed in.
    expect(preview.prompt).toContain("It is a signal, not a fact to insert.");
    expect(preview.prompt).toContain("the example command no longer works");

    // This lesson body is short, so the asset content was never truncated: the
    // content section is introduced as verbatim rather than "(first N chars)",
    // and the truncation marker appears nowhere.
    expect(preview.prompt).toContain("Current asset content (verbatim):");
    expect(preview.prompt).not.toContain(REFLECT_TRUNCATION_MARKER);
  });

  test("#952 — the preview's prompt equals the real dispatch path's prompt for the same fixture inputs, avoidPatterns included", async () => {
    const stashDir = storage.stashDir;
    writeLesson(stashDir, "test-lesson", "existing description", "existing usage");
    appendEvent({
      eventType: "feedback",
      ref: "lessons/test-lesson",
      metadata: { signal: "outdated", reason: "the example command no longer works" },
    });

    const config = withTestImproveLlm(makeConfig(stashDir));
    // Same shape a live improve loop passes: gathered source inputs plus
    // avoidPatterns (O-5 / #378) from earlier assets in the same run.
    const improveProfile = {
      processes: {
        reflect: { qualityGate: { enabled: false } },
        distill: { qualityGate: { enabled: false } },
      },
    };
    const avoidPatterns = ["do not invent a changelog entry that was not requested"];

    let dispatchPrompt: string | undefined;
    const dispatched = await akmReflect({
      ref: "lessons/test-lesson",
      improveProfile,
      config,
      stashDir,
      avoidPatterns,
      chat: async (_connection, messages) => {
        dispatchPrompt = messages[0]?.content;
        return JSON.stringify({
          confidence: 0.9,
          frontmatterPatch: {
            description: "An existing lesson, described more clearly",
            when_to_use: null,
            title: null,
          },
        });
      },
    });
    expect(dispatched.ok).toBe(true);
    if (dispatchPrompt === undefined) throw new Error("dispatch chat seam was never invoked");

    const preview = await withMockedFetch(
      () =>
        renderReflectPromptPreview({
          ref: "lessons/test-lesson",
          improveProfile,
          config,
          stashDir,
          avoidPatterns,
        }),
      () => {
        throw new Error("renderReflectPromptPreview must never call fetch — it makes no engine call");
      },
    );

    // Before #952's extraction, the preview silently dropped avoidPatterns —
    // this is the drift the shared gatherReflectPromptSources/
    // buildReflectPromptInput helpers close.
    expect(preview.prompt).toContain("do not invent a changelog entry that was not requested");
    expect(preview.prompt).toBe(dispatchPrompt);
  });

  test("marks feedback given on an earlier version of the text; matching and hash-less lines stay as they are", async () => {
    const stashDir = storage.stashDir;
    writeLesson(stashDir, "test-lesson", "existing description", "existing usage");
    const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
    const give = (reason: string, contentHash?: string) =>
      appendEvent({
        eventType: "feedback",
        ref: "lessons/test-lesson",
        metadata: { signal: "negative", reason, ...(contentHash ? { contentHash } : {}) },
      });
    const config = withTestImproveLlm(makeConfig(stashDir));
    const promptNow = async () =>
      (
        await withMockedFetch(
          () => renderReflectPromptPreview({ ref: "lessons/test-lesson", improveProfile: {}, config, stashDir }),
          () => {
            throw new Error("renderReflectPromptPreview must never call fetch — it makes no engine call");
          },
        )
      ).prompt;

    // The lesson's body is its text after the frontmatter, trimmed.
    give("recorded before hashes existed");
    give("judged this text", sha256("# test-lesson\n\nBody text."));
    const unmarked = await promptNow();
    expect(unmarked).toContain("- [negative] recorded before hashes existed\n\n- [negative] judged this text\n\n");

    // Only the line with a different hash changes; the rest of the prompt is byte for byte as it was.
    give("judged an older text", sha256("# test-lesson\n\nOlder text."));
    expect(await promptNow()).toBe(
      unmarked.replace(
        "- [negative] judged this text\n\n",
        "- [negative] judged this text\n\n- [negative] judged an older text (given on an earlier version of the text)\n\n",
      ),
    );
  });

  test("rejects a missing ref", async () => {
    const config = withTestImproveLlm(makeConfig(storage.stashDir));
    await expect(
      renderReflectPromptPreview({ improveProfile: {}, config, stashDir: storage.stashDir }),
    ).rejects.toThrow(/requires options\.ref/);
  });

  test("`akm improve` registers --show-prompt (#952)", () => {
    const args = improveCommand.args as Record<string, { type?: string; default?: unknown }>;
    expect(args["show-prompt"]).toMatchObject({ type: "boolean", default: false });
  });
});

// (R1) A legacy rejected proposal (metadata_json has no `changes`
// key at all — the pre-#858/#859 archive shape) must not throw before
// reflect dispatch. `readRejectedProposals` used `proposalContent(p)`, which
// throws when `changes[0]?.after` is undefined; `storedToChanges` deliberately
// returns `[]` for these rows, so every legacy rejected proposal made the
// whole prompt-gathering step throw. Reading the preview from
// `p.payload.content` instead (always populated) fixes it.
describe("readRejectedProposals tolerates legacy rows with no persisted changes (R1)", () => {
  test("a rejected proposal with no metadata_json.changes does not throw and its content still reaches the prompt", async () => {
    const stashDir = storage.stashDir;
    writeLesson(stashDir, "test-lesson", "existing description", "existing usage");

    const rejectedContent =
      "---\ndescription: Use ripgrep before grep\nwhen_to_use: Searching large repos for patterns\n---\n\nThe rejected candidate body, verbatim.\n";
    const rejected = createProposal(stashDir, {
      ref: "lessons/test-lesson",
      source: "reflect",
      payload: { content: rejectedContent },
    });
    archiveProposal(stashDir, rejected.id, "rejected", "not a real improvement");

    const db = openStateDatabase(getStateDbPath());
    try {
      const row = db.prepare("SELECT metadata_json FROM proposals WHERE id = ?").get(rejected.id) as {
        metadata_json: string;
      };
      const metadata = JSON.parse(row.metadata_json) as Record<string, unknown>;
      delete metadata.changes;
      db.prepare("UPDATE proposals SET metadata_json = ? WHERE id = ?").run(JSON.stringify(metadata), rejected.id);
    } finally {
      db.close();
    }

    const config = withTestImproveLlm(makeConfig(stashDir));
    const preview = await withMockedFetch(
      () =>
        renderReflectPromptPreview({
          ref: "lessons/test-lesson",
          improveProfile: {},
          config,
          stashDir,
        }),
      () => {
        throw new Error("renderReflectPromptPreview must never call fetch — it makes no engine call");
      },
    );

    expect(preview.prompt).toContain("Previously Rejected Proposals");
    expect(preview.prompt).toContain("The rejected candidate body, verbatim.");
  });
});

// readRejectedProposals (reflect.ts) excludes the drain's stale-target
// auto-rejects from the Reflexion "don't repeat this" context: that rejection
// is a procedural refusal (the target changed after mint), not a judgement on
// the content, and would mislead the LLM into avoiding content it was never
// actually judged on. An ordinary rejection stays in the context.
describe("readRejectedProposals excludes stale-target auto-rejects from the Reflexion context (STALE, R20)", () => {
  test("a stale-target auto-reject's reason and content preview do not reach the prompt; an ordinary rejection's do", async () => {
    const stashDir = storage.stashDir;
    writeLesson(stashDir, "test-lesson", "existing description", "existing usage");

    const staleRejected = createProposal(stashDir, {
      ref: "lessons/test-lesson",
      source: "reflect",
      payload: {
        content:
          "---\ndescription: Use ripgrep before grep\nwhen_to_use: Searching large repos for patterns\n---\n\nSTALE_TARGET_REJECTED_BODY_MARKER.\n",
      },
    });
    archiveProposal(stashDir, staleRejected.id, "rejected", "stale-target: STALE_TARGET_REASON_MARKER", undefined, {
      outcome: "auto-rejected",
      reason: "stale-target",
      gate: "triage:personal-stash",
    });

    const ordinaryRejected = createProposal(stashDir, {
      ref: "lessons/test-lesson",
      source: "reflect",
      payload: {
        content:
          "---\ndescription: Use ripgrep before grep\nwhen_to_use: Searching large repos for patterns\n---\n\nORDINARY_REJECTED_BODY_MARKER.\n",
      },
    });
    archiveProposal(stashDir, ordinaryRejected.id, "rejected", "ORDINARY_REJECTION_REASON_MARKER");

    const config = withTestImproveLlm(makeConfig(stashDir));
    const preview = await withMockedFetch(
      () =>
        renderReflectPromptPreview({
          ref: "lessons/test-lesson",
          improveProfile: {},
          config,
          stashDir,
        }),
      () => {
        throw new Error("renderReflectPromptPreview must never call fetch — it makes no engine call");
      },
    );

    expect(preview.prompt).toContain("ORDINARY_REJECTED_BODY_MARKER");
    expect(preview.prompt).toContain("ORDINARY_REJECTION_REASON_MARKER");
    expect(preview.prompt).not.toContain("STALE_TARGET_REJECTED_BODY_MARKER");
    expect(preview.prompt).not.toContain("STALE_TARGET_REASON_MARKER");
  });
});
