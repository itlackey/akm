// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The proposal decisions of `src/workspace/proposals.ts` against a real sandbox stash (integration: state.db, index.db
 * and git). Ported from the retired `akm ui` server tests with the HTTP layer removed: each decision is called
 * directly, and a refusal is the `AkmError` the transport used to map to a status (usage 400, not-found 404, conflict
 * code 409).
 */

import { describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { contentHash } from "../../../src/commands/improve/content-hash";
import { akmProposalAccept } from "../../../src/commands/proposal/proposal";
import { createProposal, createRetireProposal } from "../../../src/commands/proposal/repository";
import * as gitRun from "../../../src/core/git-run";
import { acquireAssetMutationLease } from "../../../src/core/index-writer-lock";
import { getDbPath } from "../../../src/core/paths";
import { openStateDatabase } from "../../../src/storage/state-db";
import { assets, documents, proposals } from "../../../src/workspace";
import { git } from "../../_helpers/git";
import { prerequisiteGap } from "../../_helpers/prerequisites";
import { expectSameExceptUpdated } from "../../_helpers/updated-today";
import {
  commitCount,
  ctx,
  expectAkmError,
  expectConflict,
  expectUsage,
  GUIDE,
  type Json,
  LESSON,
  lastSubject,
  lessonFile,
  NOTES,
  NOTES_REWRITE,
  out,
  propose,
  seed,
  sha1,
  sha256,
  useSandbox,
} from "./workspace-behaviour-helpers";

useSandbox();

const rootGap = prerequisiteGap("non-root");

describe("proposal writes", () => {
  test("accept writes the asset and makes exactly one commit", async () => {
    await seed();
    const id = propose("lessons/rg");
    const before = commitCount();

    const result = await out(proposals.accept({ id }));
    expect(result).toMatchObject({ ok: true, id, ref: "stash//lessons/rg" });
    expect(result.proposal).toMatchObject({ id, status: "accepted" });
    expect(result.proposal.backupContent).toBeUndefined();
    expect(fs.readFileSync(lessonFile("rg"), "utf8")).toContain("Prefer rg over grep.");

    expect(commitCount()).toBe(before + 1);
    expect(lastSubject()).toBe(`akm accept: reflect ${id.slice(0, 8)} stash//lessons/rg`);
    expect(result.commit).toEqual({ committed: true, sha: git(ctx.storage.stashDir, ["rev-parse", "HEAD"]).trim() });

    expect((await out(proposals.get({ id }))).proposal.status).toBe("accepted");
    expect((await out(proposals.list({ status: "pending" }))).totalCount).toBe(0);
  });

  test("a decision through the workspace is recorded exactly like the CLI's", async () => {
    await seed();
    const viaCli = propose("lessons/cli");
    const viaWorkspace = propose("lessons/ui");
    await akmProposalAccept({ id: viaCli });
    await proposals.accept({ id: viaWorkspace });

    const recorded = async (name: string, id: string) => {
      const db = openStateDatabase();
      try {
        const events = db
          .prepare("SELECT event_type, metadata_json FROM events WHERE ref = ? ORDER BY id")
          .all(`stash//lessons/${name}`) as Array<{ event_type: string; metadata_json: string }>;
        return {
          events: events.map((e) => [e.event_type, Object.keys(JSON.parse(e.metadata_json)).sort()]),
          review: (await out(proposals.get({ id }))).proposal.review.outcome,
        };
      } finally {
        db.close();
      }
    };
    const cli = await recorded("cli", viaCli);
    expect(cli.events.length).toBeGreaterThan(0);
    expect(await recorded("ui", viaWorkspace)).toEqual(cli);
  });

  test("batch accept of three makes one commit and reports each id, including one that fails", async () => {
    await seed();
    const ids = [propose("lessons/a"), propose("lessons/b"), propose("lessons/c")];
    const missing = "00000000-0000-4000-8000-000000000000";
    const before = commitCount();

    const result = await out(proposals.acceptMany({ ids: [ids[0]!, missing, ids[1]!, ids[2]!, ids[0]!] }));
    expect(result).toMatchObject({ accepted: 3, failed: 1 });
    expect(result.results.map((r: Json) => [r.id, r.ok])).toEqual([
      [ids[0], true],
      [missing, false],
      [ids[1], true],
      [ids[2], true],
    ]);
    expect(result.results[1]).toMatchObject({ ok: false, code: "PROPOSAL_NOT_FOUND" });
    expect(result.results[1].error).toContain("not found");
    for (const name of ["a", "b", "c"]) expect(fs.existsSync(lessonFile(name))).toBe(true);

    expect(commitCount()).toBe(before + 1);
    expect(lastSubject()).toBe("akm proposal accept: 3 accepted (reflect 3)");
    const head = git(ctx.storage.stashDir, ["rev-parse", "HEAD"]).trim();
    expect(result.results.filter((r: Json) => r.ok).map((r: Json) => r.commit)).toEqual(
      Array(3).fill({ committed: true, sha: head }),
    );
    expect(result.results[1].commit).toBeUndefined();
    expect((await out(proposals.list({ status: "pending" }))).totalCount).toBe(0);
  });

  describe("an accept reports what its commit came to, as the accept made it", () => {
    test("a bundle that is not a Git repository", async () => {
      await seed();
      const id = propose("lessons/rg");
      fs.rmSync(path.join(ctx.storage.stashDir, ".git"), { recursive: true, force: true });
      expect((await out(proposals.accept({ id }))).commit).toEqual({ committed: false, reason: "not-git" });
    });

    test("every written path ignored by .gitignore", async () => {
      await seed();
      const id = propose("lessons/rg");
      fs.writeFileSync(path.join(ctx.storage.stashDir, ".gitignore"), "lessons/\n");
      expect((await out(proposals.accept({ id }))).commit).toEqual({ committed: false, reason: "ignored" });
    });

    test.skipIf(rootGap !== undefined)(
      "a commit that git refuses is failed, with the error, and the accept stands",
      async () => {
        await seed();
        const id = propose("lessons/rg");
        const objects = path.join(ctx.storage.stashDir, ".git", "objects");
        const before = commitCount();
        git(ctx.storage.stashDir, ["config", "core.hooksPath", "/nonexistent"]);
        fs.chmodSync(objects, 0o555);
        try {
          const result = await out(proposals.accept({ id }));
          expect(result.commit).toMatchObject({ committed: false, reason: "failed" });
          expect(result.commit.error).toEqual(expect.any(String));
          expect(result.proposal.status).toBe("accepted");
          expect(commitCount()).toBe(before);
        } finally {
          fs.chmodSync(objects, 0o755);
        }
      },
    );
  });

  test("batch input is bounded: 1 to 200 ids, strings only", async () => {
    await seed();
    const accept = (ids: unknown) => proposals.acceptMany({ ids } as never);
    for (const ids of [undefined, [], "x", [1], [""], ["x".repeat(201)]]) {
      await expectUsage(() => accept(ids));
    }
    await expectUsage(() => accept(Array.from({ length: 201 }, (_, i) => `id-${i}`)));
    const full = await out(accept(Array.from({ length: 200 }, (_, i) => `id-${i}`)));
    expect(full).toMatchObject({ accepted: 0, failed: 200 });
  });

  test("reject records the reason and leaves the asset and the repository alone", async () => {
    await seed();
    const notes = path.join(ctx.storage.stashDir, "knowledge", "notes.md");
    const id = propose("knowledge/notes", NOTES_REWRITE);
    const hash = sha1(notes);
    const before = commitCount();

    const result = await out(proposals.reject({ id, reason: "  Not what the page needs.  " }));
    expect(result).toMatchObject({ ok: true, id, reason: "Not what the page needs." });
    expect(result.proposal.status).toBe("rejected");

    expect(sha1(notes)).toBe(hash);
    expect(commitCount()).toBe(before);
    const detail = await out(proposals.get({ id }));
    expect(detail.proposal.status).toBe("rejected");
    expect(detail.proposal.review).toMatchObject({ outcome: "rejected", reason: "Not what the page needs." });
    expect((await out(proposals.list({ status: "recent" }))).proposals[0]).toMatchObject({ id, status: "rejected" });
  });

  test("revert restores the asset from the accept backup, and reopen returns a rejection to the queue", async () => {
    await seed();
    const notes = path.join(ctx.storage.stashDir, "knowledge", "notes.md");
    const original = fs.readFileSync(notes, "utf8");
    const edit = propose("knowledge/notes", NOTES_REWRITE);

    await proposals.accept({ id: edit });
    expect(fs.readFileSync(notes, "utf8")).not.toBe(original);
    // An accepted edit says it can be undone, and who decided is carried on the summary.
    const recent = (await out(proposals.list({ status: "recent" }))).proposals.find((p: Json) => p.id === edit);
    expect(recent).toMatchObject({ status: "accepted", revertable: true });
    const reverted = await out(proposals.revert({ id: edit }));
    expect(reverted.proposal.status).toBe("reverted");
    expectSameExceptUpdated(fs.readFileSync(notes, "utf8"), original);

    const other = propose("lessons/rg");
    await proposals.reject({ id: other, reason: "later" });
    const reopened = await out(proposals.reopen({ id: other }));
    expect(reopened.proposal.status).toBe("pending");
    // Reopening a proposal that is still pending is refused, not applied twice.
    await expectUsage(() => proposals.reopen({ id: other }));
  });

  test("an accepted change still shows what it changed, from the texts recorded at its accept", async () => {
    await seed();
    const notes = path.join(ctx.storage.stashDir, "knowledge", "notes.md");
    const original = fs.readFileSync(notes, "utf8");
    const edit = propose("knowledge/notes", NOTES_REWRITE);
    const added = propose("lessons/rg");
    await proposals.accept({ id: edit });
    await proposals.accept({ id: added });

    const written = fs.readFileSync(notes, "utf8");
    expect(written).not.toBe(original);
    const accepted = await out(proposals.get({ id: edit }));
    expect(accepted.diff).toMatchObject({ isNew: false, before: original, after: written, redacted: false });
    expect(accepted.diff.unified).toContain("-# Notes");
    expect(accepted.diff.unified).toContain("+Rewritten by a proposal.");
    expect(accepted.proposal.backupContent).toBeUndefined();
    const created = (await out(proposals.get({ id: added }))).diff;
    expect(created).toMatchObject({ isNew: true, before: null });
    expect(created.after).toContain("Prefer rg over grep.");

    // A later edit or the revert changes the file, never what the accept is shown to have done.
    await proposals.revert({ id: edit });
    expect((await out(proposals.get({ id: edit }))).diff).toMatchObject({ before: original, after: written });
  });

  test("a proposal carries its asset's own title and type: the indexed one, else the one in its text", async () => {
    await seed();
    const named = async (status: string, id: string) => {
      const { title, type } = (await out(proposals.list({ status }))).proposals.find((p: Json) => p.id === id);
      const { proposal } = await out(proposals.get({ id }));
      expect({ title: proposal.title, type: proposal.type }).toEqual({ title, type });
      return [title, type];
    };
    // The queue names an asset as Search does until the change is accepted.
    const edit = propose("knowledge/guide", "---\ntitle: How to deploy\n---\n# Deploy guide\n");
    expect(await named("pending", edit)).toEqual(["Deploy guide", "knowledge"]);
    expect((await out(proposals.accept({ id: edit }))).proposal.title).toBe("How to deploy");
    expect(await named("recent", edit)).toEqual(["How to deploy", "knowledge"]);

    const added = propose("lessons/rg", LESSON.replace("Prefer", "# Search with ripgrep\n\nPrefer"));
    expect(await named("pending", added)).toEqual(["Search with ripgrep", "lesson"]);
    const unnamed = propose("lessons/other");
    expect(await named("pending", unnamed)).toEqual([null, "lesson"]);
    // A comment in an env file is not a title: nothing of the file is shown.
    const env = propose("env/staging", "# old key: planted-comment-0008\nTOKEN=x\n");
    expect(await named("pending", env)).toEqual([null, "env"]);

    // Without an index, the proposal's own text still gives a title.
    fs.rmSync(getDbPath(), { force: true });
    expect(await named("pending", added)).toEqual(["Search with ripgrep", "lesson"]);
  });

  test("batch reject records one reason for each proposal and reports each outcome", async () => {
    await seed();
    const first = propose("lessons/one");
    const second = propose("lessons/two");
    const result = await out(proposals.rejectMany({ ids: [first, second, "missing-id"], reason: "Out of date." }));
    expect(result).toMatchObject({ rejected: 2, failed: 1 });
    expect(result.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true, false]);
    expect((await out(proposals.get({ id: first }))).proposal.review).toMatchObject({
      outcome: "rejected",
      reason: "Out of date.",
    });
    await expectUsage(() => proposals.rejectMany({ ids: [first] } as never));
    await expectUsage(() => proposals.rejectMany({ reason: "x" } as never));
  });

  test("a rejection needs a reason of 1 to 2000 characters", async () => {
    await seed();
    const id = propose("lessons/rg");
    for (const reason of [undefined, "", "   \n ", 5, "x".repeat(2001)]) {
      await expectUsage(() => proposals.reject({ id, reason } as never));
    }
    expect((await out(proposals.get({ id }))).proposal.status).toBe("pending");
    await proposals.reject({ id, reason: "x".repeat(2000) });
  });

  test("a stale target is a PROPOSAL_STALE conflict and nothing is written", async () => {
    await seed();
    const notes = path.join(ctx.storage.stashDir, "knowledge", "notes.md");
    const id = propose("knowledge/notes", NOTES_REWRITE);
    fs.writeFileSync(notes, "---\ndescription: Edited since\n---\n# Notes\nEdited by hand.\n");
    const edited = sha1(notes);
    const before = commitCount();

    const error = await expectConflict(proposals.accept({ id }), "PROPOSAL_STALE");
    expect(error.message).toContain("target changed after proposal");
    expect(sha1(notes)).toBe(edited);
    expect(commitCount()).toBe(before);
    expect((await out(proposals.get({ id }))).proposal.status).toBe("pending");

    // Inside a batch the same failure is reported per id.
    const batch = await out(proposals.acceptMany({ ids: [id] }));
    expect(batch.results[0]).toMatchObject({ ok: false, code: "PROPOSAL_STALE" });
  });

  test("a person's own archive is told from a suggestion with the same source", async () => {
    await seed();
    const ref = "stash//knowledge/guide";
    const suggested = createProposal(ctx.storage.stashDir, { ref, source: "propose", payload: { content: GUIDE } }).id;
    const revision = sha256(fs.readFileSync(path.join(ctx.storage.stashDir, "knowledge", "guide.md"), "utf8"));
    const { proposalId } = await documents.retire({ ref, revision });
    const own = async (id: string) => {
      const inImprovement = (await out(assets.improvement({ ref }))).proposals.find((p: Json) => p.id === id);
      expect((await out(proposals.get({ id }))).proposal.ownChange).toBe(inImprovement.ownChange);
      return inImprovement.ownChange;
    };
    expect(await own(suggested)).toBe(false);
    expect(await own(proposalId)).toBe(true);
  });

  test("a pending change is shown without a git process, and its accept still asks git about the file", async () => {
    await seed();
    const edit = propose("knowledge/notes", NOTES_REWRITE);
    const added = propose("lessons/rg");
    const runGit = spyOn(gitRun, "runGit");
    try {
      const detail = await out(proposals.get({ id: edit }));
      expect(detail.diff.before).toBe(NOTES);
      expect(detail.proposal.stale).toBe(false);
      expect((await out(proposals.get({ id: added }))).diff.isNew).toBe(true);
      expect((await out(proposals.list({ status: "pending" }))).totalCount).toBe(2);
      expect(runGit.mock.calls.map(([args]) => args)).toEqual([]);
      await proposals.accept({ id: edit });
      expect(runGit.mock.calls.some(([args]) => args.includes("check-ignore"))).toBe(true);
    } finally {
      runGit.mockRestore();
    }
  });

  test("the frontmatter of an asset a change adds or archives comes with it; a change of one has two texts and none", async () => {
    await seed();
    const { diff } = await out(proposals.get({ id: propose("lessons/rg") }));
    expect(diff.document.entries.map((entry: Json) => entry.key)).toEqual(
      expect.arrayContaining(["description", "when_to_use"]),
    );
    expect(diff.after.slice(diff.document.bodyStart).trim()).toBe("Prefer rg over grep.");
    expect((await out(proposals.get({ id: propose("knowledge/notes", NOTES_REWRITE) }))).diff.document).toBeNull();
  });

  test("a pending proposal says that it is stale exactly when its accept would refuse it", async () => {
    await seed();
    const stash = ctx.storage.stashDir;
    const stale = async (id: string) => (await out(proposals.get({ id }))).proposal.stale;
    const target = { source: "stash", root: stash };
    const [first, second] = [propose("knowledge/notes", NOTES_REWRITE), propose("knowledge/notes", `${NOTES}More.\n`)];
    const added = propose("lessons/rg");
    const removal = createRetireProposal(stash, { ref: "knowledge/more", source: "propose", target }).id;
    const body = (name: string) => contentHash(fs.readFileSync(path.join(stash, "knowledge", `${name}.md`)), "body");
    const pair = createRetireProposal(stash, {
      ref: "knowledge/guide",
      source: "consolidate-pair",
      sourceRun: "run-1",
      target,
      retirement: {
        retiredRef: "stash//knowledge/guide",
        successorRef: "stash//knowledge/later",
        reason: "duplicate",
        judgeLabel: "duplicate",
        judgeReason: "Same text.",
        cosine: 0.9,
        retiredContentHash: body("guide"),
        successorContentHash: body("later"),
        judgedScope: {},
      },
    }).id;
    for (const id of [first, second, added, removal, pair]) expect(await stale(id)).toBe(false);
    expect((await out(proposals.get({ id: pair }))).proposal.retirement.successorTitle).toBe("later");

    // Accepting one of two changes to an asset leaves the other out of date; an edit by hand, or a new file, does too.
    await proposals.accept({ id: first });
    expect(await stale(second)).toBe(true);
    fs.mkdirSync(path.dirname(lessonFile("rg")), { recursive: true });
    fs.writeFileSync(lessonFile("rg"), LESSON.replace("grep.", "grep, always."));
    fs.appendFileSync(path.join(stash, "knowledge", "more.md"), "More.\n");
    // A retirement also depends on the asset that stays.
    fs.appendFileSync(path.join(stash, "knowledge", "later.md"), "Later.\n");
    for (const id of [added, removal, pair]) expect(await stale(id)).toBe(true);
    for (const id of [second, added, removal, pair])
      expect((await out(proposals.acceptMany({ ids: [id] }))).results[0].ok).toBe(false);

    // A target that already holds the proposed text is not out of date: its accept only records it.
    const held = propose("knowledge/guide", `${GUIDE}Once.\n`);
    fs.writeFileSync(path.join(stash, "knowledge", "guide.md"), (await out(proposals.get({ id: held }))).diff.after);
    expect(await stale(held)).toBe(false);
  });

  test("unknown ids are not found, decided proposals are conflicts, a held lease is a conflict", async () => {
    await seed();
    const id = propose("lessons/rg");
    const other = propose("lessons/other");
    const missing = "00000000-0000-4000-8000-000000000000";

    await expectAkmError(proposals.accept({ id: missing }), { kind: "not-found", code: "PROPOSAL_NOT_FOUND" });
    await expectAkmError(proposals.reject({ id: missing, reason: "gone" }), {
      kind: "not-found",
      code: "PROPOSAL_NOT_FOUND",
    });

    await proposals.reject({ id, reason: "no" });
    await expectConflict(proposals.accept({ id }), "PROPOSAL_NOT_PENDING");
    await proposals.accept({ id: other });
    await expectConflict(proposals.reject({ id: other, reason: "late" }), "PROPOSAL_NOT_PENDING");

    const third = propose("lessons/third");
    const lease = await acquireAssetMutationLease({ purpose: "test-holder", mode: "try" });
    expect(lease).toBeDefined();
    try {
      await expectConflict(proposals.accept({ id: third }), "ASSET_MUTATION_LEASE_HELD");
    } finally {
      lease?.release();
    }
    await proposals.accept({ id: third });
  });
});
