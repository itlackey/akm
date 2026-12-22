// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * 0.9.17-alpha.9 — the consolidate pair pass's `retire` proposal effect
 * (plan §5.4, brief §B), O1 (a promotion retires its source), and the
 * review-round correctness fixes (B2/B3/S4/S5/S6).
 *
 * A `retire` proposal's primary `FileChange` deletes its target instead of
 * writing content: accepting it archives the asset (and its `.derived`
 * twin) through the generalized `archiveCleanupCandidate`, `supersedes`
 * additionally writes a `supersededBy` edge, and triage must never
 * auto-accept one regardless of `applyMode`. These tests drive the real
 * producers end-to-end (mint -> accept -> revert), not hand-built fixtures.
 *
 * `retirement()` computes REAL body hashes from files actually on disk (both
 * the retired side and the successor, which must exist) — B2's accept-time
 * check refuses a proposal whose recorded hashes do not match the current
 * files, so a fixture with a fabricated hash or a missing successor file
 * would only prove the guard works, not the happy path it is meant for.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { contentHash } from "../../../src/commands/improve/content-hash";
import {
  archiveCleanupCandidate,
  purgeGracedArchive,
  RETIRE_GRACE_DAYS,
} from "../../../src/commands/improve/memory/memory-improve";
import { drainProposals } from "../../../src/commands/proposal/drain";
import {
  akmProposalAccept,
  akmProposalDiff,
  akmProposalRevert,
  akmProposalShow,
  bulkAdjudicateProposals,
} from "../../../src/commands/proposal/proposal";
import {
  createProposal,
  createRetireProposal,
  getProposal,
  listProposals,
  proposalContentHash,
  recordGateDecision,
} from "../../../src/commands/proposal/repository";
import { akmCurate } from "../../../src/commands/read/curate";
import { akmSearch } from "../../../src/commands/read/search";
import { parseFrontmatter } from "../../../src/core/asset/frontmatter";
import { embedPendingWrites } from "../../../src/core/assets/type";
import { stateBundleId } from "../../../src/core/bundle-at-dir";
import { saveConfig } from "../../../src/core/config/config";
import { UsageError } from "../../../src/core/errors";
import { _setWarnSinkForTests } from "../../../src/core/warn";
import { akmIndex } from "../../../src/indexer/indexer";
import { PAIR_PASS_GATE, type RetirementMetadata } from "../../../src/proposals/proposal-types";
import { getImproveLedgerRow } from "../../../src/storage/repositories/improve-ledger-repository";
import { upsertProposal } from "../../../src/storage/repositories/proposals-repository";
import { openStateDatabase } from "../../../src/storage/state-db";
import { makeConfig } from "../../_helpers/factories";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage } from "../../_helpers/sandbox";
import { expectSameExceptUpdated } from "../../_helpers/updated-today";

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  for (const dir of ["memories", "knowledge", "lessons"]) {
    fs.mkdirSync(path.join(storage.stashDir, dir), { recursive: true });
  }
});

afterEach(() => {
  storage.cleanup();
});

function writeAsset(relPath: string, frontmatter: string, body = "Body text.\n"): string {
  const filePath = path.join(storage.stashDir, relPath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `---\n${frontmatter}\n---\n${body}`, "utf8");
  return filePath;
}

/** Real body hashes from files actually on disk — see the module doc comment. */
function retirement(
  opts: {
    retiredPath: string;
    retiredRef: string;
    successorPath: string;
    successorRef: string;
  } & Partial<Omit<RetirementMetadata, "retiredContentHash" | "successorContentHash" | "retiredRef" | "successorRef">>,
): RetirementMetadata {
  const { retiredPath, retiredRef, successorPath, successorRef, ...overrides } = opts;
  return {
    retiredRef,
    successorRef,
    cosine: 0.94,
    judgeLabel: "duplicate",
    judgeReason: "Same durable facts, B adds nothing new.",
    judgedScope: {},
    retiredContentHash: contentHash(fs.readFileSync(retiredPath, "utf8"), "body"),
    successorContentHash: contentHash(fs.readFileSync(successorPath, "utf8"), "body"),
    reason: "duplicate",
    ...overrides,
  };
}

function archiveRootOf(): string {
  return path.join(storage.stashDir, ".akm", "memory-cleanup", "archive");
}

/**
 * Reads every archive dir's tombstone (the same `cleanup.md` frontmatter
 * `unretireProposalWithLease` itself reads) to find the one whose recorded
 * `originalPath` is `originalRel` — used to simulate a revert crash by
 * performing exactly the rename the real revert path would perform for one
 * archive dir, without touching the others.
 */
function findArchiveEntry(originalRel: string): { dirAbs: string; originalAbs: string; archivedAbs: string } {
  const root = archiveRootOf();
  for (const name of fs.readdirSync(root)) {
    const dirAbs = path.join(root, name);
    const auditPath = path.join(dirAbs, "cleanup.md");
    if (!fs.existsSync(auditPath)) continue;
    const data = parseFrontmatter(fs.readFileSync(auditPath, "utf8")).data;
    if (data.originalPath === originalRel) {
      return {
        dirAbs,
        originalAbs: path.join(storage.stashDir, String(data.originalPath)),
        archivedAbs: path.join(storage.stashDir, String(data.archivedPath)),
      };
    }
  }
  throw new Error(`no archive entry found for ${originalRel}`);
}

/** Real git plumbing (S5): `purgeGracedArchive` requires the archive to be git-tracked and clean (B1) — `withIsolatedAkmStorage` sets up no `.git` on its own. */
function git(...args: string[]): string {
  const result = spawnSync("git", ["-C", storage.stashDir, ...args], { encoding: "utf8" });
  expect(result.status).toBe(0);
  return result.stdout;
}

function initGitRepo(): void {
  expect(spawnSync("git", ["init", "--initial-branch=main", storage.stashDir], { encoding: "utf8" }).status).toBe(0);
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
}

function commitAll(message: string): void {
  git("add", "-A");
  git("commit", "-m", message);
}

describe("createRetireProposal — mint", () => {
  test("mints a delete-primary proposal for an existing asset", () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    expect(proposal.status).toBe("pending");
    expect(proposal.source).toBe("consolidate-pair");
    expect(proposal.changes).toEqual([{ ref: "stash//memories/old-note", op: "delete" }]);
    expect(proposal.retirement?.judgeLabel).toBe("duplicate");
    expect(proposal.beforeHash).toBeDefined();
  });

  test("refuses to mint for an asset that does not exist", () => {
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    expect(() =>
      createRetireProposal(storage.stashDir, {
        ref: "memories/phantom",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: newPath, // any real file — the mint refusal happens before it is read
          retiredRef: "memories/phantom",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      }),
    ).toThrow(/does not exist/);
  });
});

describe("akm proposal accept on a retire proposal", () => {
  test("duplicate: archives the asset, tombstone carries reason/successorRefs/proposalId/retiredAt", async () => {
    const filePath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: filePath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(result.proposal.status).toBe("accepted");
    expect(fs.existsSync(filePath)).toBe(false);

    const archived = getProposal(storage.stashDir, proposal.id);
    expect(archived.retiredArchive?.retired).toHaveLength(1);
    const archiveDir = path.join(storage.stashDir, archived.retiredArchive!.retired[0]!.handle);
    const tombstone = parseFrontmatter(fs.readFileSync(path.join(archiveDir, "cleanup.md"), "utf8")).data;
    expect(tombstone.reason).toBe("duplicate");
    expect(tombstone.successorRefs).toEqual(["memories/new-note"]);
    expect(tombstone.proposalId).toBe(proposal.id);
    expect(tombstone.retiredAt).toBeDefined();
    expect(tombstone.originalPath).toBe("memories/old-note.md");

    // Ledger: the proposal's own decision is recorded under its own source
    // (S6: consolidate-pair, not the promote pass's consolidate).
    const db = openStateDatabase();
    try {
      const row = getImproveLedgerRow(db, stateBundleId(storage.stashDir), archived.ref, "consolidate-pair");
      expect(row?.outcome).toBe("accepted");
    } finally {
      db.close();
    }
  });

  test("supersedes: writes the supersededBy edge on the older asset before archiving it", async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
        judgeLabel: "supersedes",
        reason: "superseded",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });

    const archived = getProposal(storage.stashDir, proposal.id);
    const archiveDir = path.join(storage.stashDir, archived.retiredArchive!.retired[0]!.handle);
    const archivedBody = fs.readFileSync(path.join(archiveDir, "memories/old-note.md"), "utf8");
    const fm = parseFrontmatter(archivedBody).data;
    expect(fm.beliefState).toBe("superseded");
    expect(fm.supersededBy).toEqual(["memories/new-note"]);
  });

  test("takes the .derived twin along", async () => {
    const parentPath = writeAsset("memories/parent.md", "description: parent");
    const twinPath = writeAsset(
      "memories/parent.derived.md",
      "inferred: true\nsource: memories/parent\ndescription: derived child",
    );
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/parent",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: parentPath,
        retiredRef: "memories/parent",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });

    expect(fs.existsSync(twinPath)).toBe(false);
    const archived = getProposal(storage.stashDir, proposal.id);
    expect(archived.retiredArchive?.retired).toHaveLength(2);
  });

  test("a target that no longer exists fails cleanly (UsageError), not an unhandled throw", async () => {
    const filePath = writeAsset("memories/vanishing.md", "description: about to vanish");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/vanishing",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: filePath,
        retiredRef: "memories/vanishing",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    fs.rmSync(filePath); // simulate a race: something else already removed it, no tombstone under this proposalId exists
    await expect(akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config })).rejects.toBeInstanceOf(
      UsageError,
    );
    // The proposal stays pending — a clean, reviewable failure, not corruption.
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
  });

  test("re-accepting an already-accepted retire proposal is a no-op", async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    const second = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(second.proposal.status).toBe("accepted");
  });

  describe("S5 crash recovery (second review round: intent-based, resume-safe)", () => {
    test("intent recorded but no file moved yet — accept resumes with complete long bodies and finishes", async () => {
      const body = `${"Backup recovery instructions.\n".repeat(600)}Offline recovery needs key K-1195.\n`;
      const oldPath = writeAsset("memories/old-note.md", "description: an old note", body);
      const newPath = writeAsset("memories/new-note.md", "description: a new note", body);
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/old-note",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: oldPath,
          retiredRef: "memories/old-note",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      const backupContent = fs.readFileSync(oldPath, "utf8");
      // Simulate the crash: phase 1 (record intent) finished, phase 2 (move) never started.
      const db = openStateDatabase();
      try {
        upsertProposal(db, { ...proposal, retireAcceptIntent: { backupContent } }, stateBundleId(storage.stashDir));
      } finally {
        db.close();
      }
      expect(fs.existsSync(oldPath)).toBe(true); // nothing moved yet
      expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");

      const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(result.proposal.status).toBe("accepted");
      expect(fs.existsSync(oldPath)).toBe(false);
      expect(result.proposal.retiredArchive?.retired).toHaveLength(1);
      expect(result.proposal.backupContent).toBe(backupContent);
    });

    test("primary already archived under this proposal's own id, twin not yet — accept resumes and finishes both", async () => {
      const oldPath = writeAsset("memories/old-note.md", "description: an old note");
      const twinPath = writeAsset(
        "memories/old-note.derived.md",
        "inferred: true\nsource: memories/old-note\ndescription: derived",
      );
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/old-note",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: oldPath,
          retiredRef: "memories/old-note",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      const backupContent = fs.readFileSync(oldPath, "utf8");
      const db = openStateDatabase();
      try {
        upsertProposal(db, { ...proposal, retireAcceptIntent: { backupContent } }, stateBundleId(storage.stashDir));
      } finally {
        db.close();
      }
      // Simulate phase 2 partially done: primary archived under this
      // proposal's id (exactly what accept's own internals do), twin
      // untouched at its original location.
      archiveCleanupCandidate(
        storage.stashDir,
        {
          ref: "memories/old-note",
          reason: "duplicate",
          proposalId: proposal.id,
          successorRefs: ["memories/new-note"],
        },
        oldPath,
      );
      expect(fs.existsSync(oldPath)).toBe(false);
      expect(fs.existsSync(twinPath)).toBe(true);
      expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");

      const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(result.proposal.status).toBe("accepted");
      expect(fs.existsSync(twinPath)).toBe(false);
      expect(result.proposal.retiredArchive?.retired).toHaveLength(2);
      // Recovered from the recorded intent, never guessed from the archived copy.
      expect(result.proposal.backupContent).toBe(backupContent);
    });

    test("tombstone written but the file never moved — accept retires the asset, and revert puts it back", async () => {
      const oldPath = writeAsset("memories/old-note.md", "description: an old note");
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/old-note",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: oldPath,
          retiredRef: "memories/old-note",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      const backupContent = fs.readFileSync(oldPath, "utf8");
      const db = openStateDatabase();
      try {
        upsertProposal(db, { ...proposal, retireAcceptIntent: { backupContent } }, stateBundleId(storage.stashDir));
      } finally {
        db.close();
      }
      // Simulate a crash between the tombstone write and the move: a tombstone under this proposal's id, the file
      // still at its place.
      archiveCleanupCandidate(
        storage.stashDir,
        {
          ref: "memories/old-note",
          reason: "duplicate",
          proposalId: proposal.id,
          successorRefs: ["memories/new-note"],
        },
        oldPath,
      );
      const stale = findArchiveEntry("memories/old-note.md");
      fs.renameSync(stale.archivedAbs, oldPath);

      const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(result.proposal.status).toBe("accepted");
      expect(fs.existsSync(oldPath)).toBe(false);
      expect(result.proposal.retiredArchive?.retired).toHaveLength(1);
      expect(fs.existsSync(stale.dirAbs)).toBe(false);

      const reverted = await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(reverted.proposal.status).toBe("reverted");
      expect(fs.readFileSync(oldPath, "utf8")).toBe(backupContent);
    });

    test("a target gone with no recorded intent still refuses cleanly (not our own crash)", async () => {
      const oldPath = writeAsset("memories/old-note.md", "description: an old note");
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/old-note",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: oldPath,
          retiredRef: "memories/old-note",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      fs.rmSync(oldPath); // something else removed it — no intent was ever recorded
      await expect(akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config })).rejects.toBeInstanceOf(
        UsageError,
      );
      expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
    });

    test("a supersedes accept resumed from recorded intent restores edge-free content on revert (4a, third review round)", async () => {
      const oldPath = writeAsset("memories/old-note.md", "description: an old note");
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const original = fs.readFileSync(oldPath, "utf8");
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/old-note",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: oldPath,
          retiredRef: "memories/old-note",
          successorPath: newPath,
          successorRef: "memories/new-note",
          judgeLabel: "supersedes",
          reason: "superseded",
        }),
      });
      // Simulates the crash window 4a closes: intent recorded with the
      // pre-edge bytes — exactly what the fixed ordering (record intent,
      // THEN write the edge) always captures — while the file on disk still
      // has no edge yet.
      const db = openStateDatabase();
      try {
        upsertProposal(
          db,
          { ...proposal, retireAcceptIntent: { backupContent: original } },
          stateBundleId(storage.stashDir),
        );
      } finally {
        db.close();
      }

      const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(result.proposal.backupContent).toBe(original); // the recorded intent wins, never a re-read

      await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
      const restored = fs.readFileSync(oldPath, "utf8");
      expect(restored).toBe(original);
      expect(parseFrontmatter(restored).data.supersededBy).toBeUndefined();
    });

    test("resuming A->B after B->C was separately accepted refuses instead of retiring a stale decision (4b, third review round)", async () => {
      const aPath = writeAsset("memories/a.md", "description: a");
      const bPath = writeAsset("memories/b.md", "description: b");
      const cPath = writeAsset("memories/c.md", "description: c");
      const config = makeConfig(storage.stashDir);
      const pAB = createRetireProposal(storage.stashDir, {
        ref: "memories/a",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: aPath,
          retiredRef: "memories/a",
          successorPath: bPath,
          successorRef: "memories/b",
        }),
      });
      // A->B's intent recorded (Phase 1 done), as if the process crashed
      // right there — nothing has moved yet.
      const aBackup = fs.readFileSync(aPath, "utf8");
      const db = openStateDatabase();
      try {
        upsertProposal(db, { ...pAB, retireAcceptIntent: { backupContent: aBackup } }, stateBundleId(storage.stashDir));
      } finally {
        db.close();
      }
      expect(fs.existsSync(aPath)).toBe(true);

      // A separate B->C proposal is accepted in the meantime — b is gone.
      const pBC = createRetireProposal(storage.stashDir, {
        ref: "memories/b",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: bPath,
          retiredRef: "memories/b",
          successorPath: cPath,
          successorRef: "memories/c",
        }),
      });
      await akmProposalAccept({ stashDir: storage.stashDir, id: pBC.id, config });
      expect(fs.existsSync(bPath)).toBe(false);

      // Resuming A->B must refuse — its successor no longer exists.
      await expect(akmProposalAccept({ stashDir: storage.stashDir, id: pAB.id, config })).rejects.toThrow(/stale/);
      expect(getProposal(storage.stashDir, pAB.id).status).toBe("pending");
      expect(fs.existsSync(aPath)).toBe(true); // a survives — never archived
    });
  });

  test("partial archive resume revalidates the live successor scope", async () => {
    const oldPath = writeAsset("memories/old.md", "description: old");
    const newPath = writeAsset("memories/new.md", "description: new");
    const twinPath = writeAsset("memories/old.derived.md", "description: twin");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        successorPath: newPath,
        retiredRef: "memories/old",
        successorRef: "memories/new",
      }),
    });
    const backupContent = fs.readFileSync(oldPath, "utf8");
    const db = openStateDatabase();
    try {
      upsertProposal(db, { ...proposal, retireAcceptIntent: { backupContent } }, stateBundleId(storage.stashDir));
    } finally {
      db.close();
    }
    archiveCleanupCandidate(
      storage.stashDir,
      { ref: "memories/old", reason: "duplicate", proposalId: proposal.id, successorRefs: ["memories/new"] },
      oldPath,
    );
    fs.writeFileSync(
      newPath,
      fs.readFileSync(newPath, "utf8").replace("description: new", "description: new\nscope_channel: changed"),
    );
    await expect(akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config })).rejects.toThrow(/scope/);
    expect(fs.existsSync(twinPath)).toBe(true);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
    // Existing recorded archive and backup remain intact; restoring successor scope allows idempotent completion/revert.
    fs.writeFileSync(newPath, fs.readFileSync(newPath, "utf8").replace("\nscope_channel: changed", ""));
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(fs.readFileSync(oldPath, "utf8")).toBe(backupContent);
    expect(fs.existsSync(twinPath)).toBe(true);
  });

  describe("B2: accept-time freshness — both sides, not just the retired one", () => {
    test("refuses when the successor was edited after judging", async () => {
      const oldPath = writeAsset("memories/old-note.md", "description: an old note");
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/old-note",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: oldPath,
          retiredRef: "memories/old-note",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      fs.writeFileSync(newPath, "---\ndescription: new\n---\nTotally different now.\n", "utf8");
      await expect(akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config })).rejects.toThrow(/stale/);
      expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
      expect(fs.existsSync(oldPath)).toBe(true); // nothing was moved
    });

    test("refuses when the successor was deleted or archived by something else", async () => {
      const oldPath = writeAsset("memories/old-note.md", "description: an old note");
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/old-note",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: oldPath,
          retiredRef: "memories/old-note",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      fs.rmSync(newPath);
      await expect(akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config })).rejects.toThrow(/stale/);
      expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
      expect(fs.existsSync(oldPath)).toBe(true);
    });

    test("a chain (A->B accepted, then B->C) refuses the second accept once its successor is gone", async () => {
      const aPath = writeAsset("memories/a.md", "description: a");
      const bPath = writeAsset("memories/b.md", "description: b");
      const cPath = writeAsset("memories/c.md", "description: c");
      const config = makeConfig(storage.stashDir);
      const pBC = createRetireProposal(storage.stashDir, {
        ref: "memories/b",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: bPath,
          retiredRef: "memories/b",
          successorPath: cPath,
          successorRef: "memories/c",
        }),
      });
      const pAB = createRetireProposal(storage.stashDir, {
        ref: "memories/a",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: aPath,
          retiredRef: "memories/a",
          successorPath: bPath,
          successorRef: "memories/b",
        }),
      });
      const acceptedBC = await akmProposalAccept({ stashDir: storage.stashDir, id: pBC.id, config });
      expect(acceptedBC.proposal.status).toBe("accepted");
      expect(fs.existsSync(bPath)).toBe(false); // b is now gone — a's successor

      await expect(akmProposalAccept({ stashDir: storage.stashDir, id: pAB.id, config })).rejects.toThrow(/stale/);
      expect(getProposal(storage.stashDir, pAB.id).status).toBe("pending");
      expect(fs.existsSync(aPath)).toBe(true); // a survives — its retirement was correctly refused
      expect(fs.existsSync(cPath)).toBe(true);
    });

    test("a cycle (A->B and B->A both minted) accepts the first and refuses the second, not both", async () => {
      const aPath = writeAsset("memories/a.md", "description: a");
      const bPath = writeAsset("memories/b.md", "description: b");
      const config = makeConfig(storage.stashDir);
      const p1 = createRetireProposal(storage.stashDir, {
        ref: "memories/a",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: aPath,
          retiredRef: "memories/a",
          successorPath: bPath,
          successorRef: "memories/b",
        }),
      });
      const p2 = createRetireProposal(storage.stashDir, {
        ref: "memories/b",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: bPath,
          retiredRef: "memories/b",
          successorPath: aPath,
          successorRef: "memories/a",
        }),
      });
      const first = await akmProposalAccept({ stashDir: storage.stashDir, id: p1.id, config });
      expect(first.proposal.status).toBe("accepted");
      await expect(akmProposalAccept({ stashDir: storage.stashDir, id: p2.id, config })).rejects.toThrow(/stale/);
      // Only a is gone — b (never legitimately retired) survives.
      expect(fs.readdirSync(path.join(storage.stashDir, "memories"))).toContain("b.md");
      expect(fs.readdirSync(path.join(storage.stashDir, "memories"))).not.toContain("a.md");
    });
  });
});

describe("akm proposal revert on a retire proposal", () => {
  test("restores the archived asset and removes the archive dir", async () => {
    const filePath = writeAsset("memories/old-note.md", "description: an old note\ntags:\n  - x\n", "Original body.\n");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const originalBytes = fs.readFileSync(filePath, "utf8");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: filePath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(fs.existsSync(filePath)).toBe(false);
    const accepted = getProposal(storage.stashDir, proposal.id);
    expect(accepted.acceptedAt).toBeDefined();
    expect(accepted.acceptedAt).toBe(accepted.review?.decidedAt);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const reverted = await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(reverted.proposal.status).toBe("reverted");
    const afterRevert = getProposal(storage.stashDir, proposal.id);
    expect(afterRevert.acceptedAt).toBe(accepted.acceptedAt);
    expect(afterRevert.review?.decidedAt).not.toBe(accepted.acceptedAt);
    expect(afterRevert.review?.decidedBy).toBe("human");
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath, "utf8")).toBe(originalBytes);

    const archiveRoot = path.join(storage.stashDir, ".akm", "memory-cleanup", "archive");
    expect(fs.existsSync(archiveRoot) ? fs.readdirSync(archiveRoot) : []).toEqual([]);
  });

  test("removes the supersede edge it wrote", async () => {
    const filePath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: filePath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
        judgeLabel: "supersedes",
        reason: "superseded",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });

    const fm = parseFrontmatter(fs.readFileSync(filePath, "utf8")).data;
    expect(fm.supersededBy).toBeUndefined();
    expect(fm.beliefState).not.toBe("superseded");
  });

  test("restores both the primary and its .derived twin", async () => {
    const parentPath = writeAsset("memories/parent.md", "description: parent");
    const twinPath = writeAsset(
      "memories/parent.derived.md",
      "inferred: true\nsource: memories/parent\ndescription: derived child",
    );
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/parent",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: parentPath,
        retiredRef: "memories/parent",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(fs.existsSync(parentPath)).toBe(true);
    expect(fs.existsSync(twinPath)).toBe(true);
  });

  test("S4: byte-exact — YAML comments, key order and a pre-existing human supersededBy edge all survive the round trip", async () => {
    const original =
      "---\n# a comment akm never wrote\ndescription: 'quoted old'\ntags: [x, y]\nsupersededBy:\n  - memories/someone-elses-note\nbeliefState: superseded\nupdated: 2026-06-01\n---\nOld body.\n";
    const filePath = writeAsset("memories/old-note.md", "placeholder"); // overwritten below with the exact bytes
    fs.writeFileSync(filePath, original, "utf8");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: filePath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
        judgeLabel: "supersedes",
        reason: "superseded",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
    const after = fs.readFileSync(filePath, "utf8");
    expectSameExceptUpdated(after, original);
    // The human-written edge to a DIFFERENT note survives untouched.
    const fm = parseFrontmatter(after).data;
    expect(fm.supersededBy).toEqual(["memories/someone-elses-note"]);
  });

  test("S5: validates every archive dir before moving any of them — a twin whose destination is occupied leaves the primary archived too", async () => {
    const parentPath = writeAsset("memories/parent.md", "description: parent");
    const twinPath = writeAsset(
      "memories/parent.derived.md",
      "inferred: true\nsource: memories/parent\ndescription: derived child",
    );
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/parent",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: parentPath,
        retiredRef: "memories/parent",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(fs.existsSync(parentPath)).toBe(false);
    expect(fs.existsSync(twinPath)).toBe(false);
    const archiveRoot = path.join(storage.stashDir, ".akm", "memory-cleanup", "archive");
    expect(fs.readdirSync(archiveRoot)).toHaveLength(2);

    // Something else recreates the TWIN's original path before revert runs.
    fs.writeFileSync(twinPath, "---\ndescription: recreated by someone else\n---\nNot the archived content.\n", "utf8");
    await expect(akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config })).rejects.toThrow(
      /already exists/,
    );
    // All-or-nothing: the PRIMARY was never moved back either, and both archive dirs are untouched.
    expect(fs.existsSync(parentPath)).toBe(false);
    expect(fs.readdirSync(archiveRoot)).toHaveLength(2);
  });

  describe("S5 crash recovery on revert (second review round: resume-safe, P4)", () => {
    test("primary already moved back, twin still archived — revert resumes and finishes both", async () => {
      const parentPath = writeAsset("memories/parent.md", "description: parent");
      const twinPath = writeAsset(
        "memories/parent.derived.md",
        "inferred: true\nsource: memories/parent\ndescription: derived child",
      );
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/parent",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: parentPath,
          retiredRef: "memories/parent",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(fs.existsSync(parentPath)).toBe(false);
      expect(fs.existsSync(twinPath)).toBe(false);

      // Simulate a crash mid-revert: the primary's rename back already
      // succeeded (an earlier, interrupted revert attempt of our own), the
      // twin's archived copy is untouched, and the DB write never happened —
      // status is still "accepted".
      const primaryEntry = findArchiveEntry("memories/parent.md");
      fs.renameSync(primaryEntry.archivedAbs, primaryEntry.originalAbs);
      expect(fs.existsSync(parentPath)).toBe(true);
      expect(fs.existsSync(twinPath)).toBe(false);
      expect(getProposal(storage.stashDir, proposal.id).status).toBe("accepted");

      const result = await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(result.proposal.status).toBe("reverted");
      expect(fs.existsSync(parentPath)).toBe(true); // not re-moved, not an error
      expect(fs.existsSync(twinPath)).toBe(true); // the one still-pending move completes
      expect(fs.existsSync(archiveRootOf()) ? fs.readdirSync(archiveRootOf()) : []).toEqual([]);
    });

    test("archived copy purged, then the path reused by an unrelated file — revert refuses instead of overwriting it (must-fix 2, third review round)", async () => {
      const parentPath = writeAsset("memories/parent.md", "description: parent");
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/parent",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: parentPath,
          retiredRef: "memories/parent",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(fs.existsSync(parentPath)).toBe(false);

      // Simulates the archived bytes having been purged (see the real
      // purgeGracedArchive sweep test below); an unrelated new memory then
      // happens to reuse the exact same original path.
      const primaryEntry = findArchiveEntry("memories/parent.md");
      fs.rmSync(primaryEntry.archivedAbs);
      const reusedContent = "---\ndescription: an unrelated new memory\n---\nCompletely different content.\n";
      fs.mkdirSync(path.dirname(primaryEntry.originalAbs), { recursive: true });
      fs.writeFileSync(primaryEntry.originalAbs, reusedContent, "utf8");

      await expect(akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config })).rejects.toThrow(
        /path may have been reused/,
      );
      // The unrelated new file survives untouched — not overwritten with the old retired bytes.
      expect(fs.readFileSync(parentPath, "utf8")).toBe(reusedContent);
      expect(getProposal(storage.stashDir, proposal.id).status).toBe("accepted");
    });

    test("a REAL purge sweep past grace deletes the archived bytes — revert still restores the primary byte for byte from the proposal's backupContent, and a second sweep is a no-op (S5)", async () => {
      const parentPath = writeAsset("memories/parent.md", "description: parent");
      const original = fs.readFileSync(parentPath, "utf8");
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/parent",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: parentPath,
          retiredRef: "memories/parent",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(fs.existsSync(parentPath)).toBe(false);

      const entry = findArchiveEntry("memories/parent.md");
      const tombstonePath = path.join(entry.dirAbs, "cleanup.md");
      // The REAL retiredAt string the accept path actually wrote (S5: "every
      // retiredAt string form the code actually writes" — there is exactly
      // one, `new Date().toISOString()`, read back here rather than
      // hand-typed, so this test fails if that round-trip ever changes).
      const retiredAt = parseFrontmatter(fs.readFileSync(tombstonePath, "utf8")).data.retiredAt;
      expect(typeof retiredAt).toBe("string");

      // B1: purgeGracedArchive only purges a git-tracked, clean archive —
      // `withIsolatedAkmStorage` has no `.git` of its own, so this test
      // makes one and commits the archive exactly as a real accept + sync
      // (or an owner's own commit) would.
      initGitRepo();
      commitAll("commit the archived retirement");

      const pastGrace = new Date(Date.parse(retiredAt as string) + (RETIRE_GRACE_DAYS + 1) * 86_400_000);
      const sweep1 = purgeGracedArchive(storage.stashDir, pastGrace);
      expect(sweep1).toEqual({ purgedDirs: 1, purgedFiles: 1 });
      expect(fs.existsSync(entry.archivedAbs)).toBe(false);
      expect(fs.existsSync(tombstonePath)).toBe(true); // the tombstone is never purged

      // A second sweep finds nothing left under this retirement to purge.
      const sweep2 = purgeGracedArchive(storage.stashDir, pastGrace);
      expect(sweep2).toEqual({ purgedDirs: 0, purgedFiles: 0 });

      const result = await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
      expect(result.proposal.status).toBe("reverted");
      expect(fs.readFileSync(parentPath, "utf8")).toBe(original);
      expect(fs.existsSync(tombstonePath)).toBe(false); // removed once the revert is recorded
    });

    test("a REAL purge of a primary and its derived twin still reverts the primary and reports the twin as gone", async () => {
      const parentPath = writeAsset("memories/parent.md", "description: parent");
      const original = fs.readFileSync(parentPath, "utf8");
      const twinPath = writeAsset(
        "memories/parent.derived.md",
        "inferred: true\nsource: memories/parent\ndescription: derived child",
      );
      const newPath = writeAsset("memories/new-note.md", "description: a new note");
      const config = makeConfig(storage.stashDir);
      const proposal = createRetireProposal(storage.stashDir, {
        ref: "memories/parent",
        source: "consolidate-pair",
        retirement: retirement({
          retiredPath: parentPath,
          retiredRef: "memories/parent",
          successorPath: newPath,
          successorRef: "memories/new-note",
        }),
      });
      await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
      const twinEntry = findArchiveEntry("memories/parent.derived.md");
      const retiredAt = parseFrontmatter(fs.readFileSync(path.join(twinEntry.dirAbs, "cleanup.md"), "utf8")).data
        .retiredAt;
      expect(typeof retiredAt).toBe("string");
      initGitRepo();
      commitAll("commit both archived retirements");

      const pastGrace = new Date(Date.parse(retiredAt as string) + (RETIRE_GRACE_DAYS + 1) * 86_400_000);
      expect(purgeGracedArchive(storage.stashDir, pastGrace)).toEqual({ purgedDirs: 2, purgedFiles: 2 });
      expect(fs.existsSync(twinEntry.archivedAbs)).toBe(false);

      const warnings: string[] = [];
      _setWarnSinkForTests((_level, args) => warnings.push(args.join(" ")));
      let result: Awaited<ReturnType<typeof akmProposalRevert>>;
      try {
        result = await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
      } finally {
        _setWarnSinkForTests(undefined);
      }

      expect(result.proposal.status).toBe("reverted");
      expect(fs.readFileSync(parentPath, "utf8")).toBe(original);
      expect(fs.existsSync(twinPath)).toBe(false);
      expect(fs.existsSync(archiveRootOf()) ? fs.readdirSync(archiveRootOf()) : []).toEqual([]);
      const warningText = warnings.join("\n");
      expect(warningText).toContain("memories/parent.derived");
      expect(warningText).toContain("gone");
    });
  });
});

describe("triage auto-accepts only a retire proposal the pair pass staged", () => {
  test("drainProposals with applyMode: promote leaves an unstaged retire proposal pending", async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    const result = await drainProposals({
      stashDir: storage.stashDir,
      config,
      applyMode: "promote",
      maxAccepts: 25,
      dryRun: false,
    });
    expect(result.promoted).not.toContain(proposal.id);
    expect(result.rejected).not.toContain(proposal.id);
    expect(result.deferred.map((d) => d.id)).not.toContain(proposal.id);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
  });

  function stagedDuplicate(continuityRisk?: RetirementMetadata["continuityRisk"], reason = "duplicate") {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
        ...(continuityRisk ? { continuityRisk } : {}),
      }),
    });
    recordGateDecision(storage.stashDir, proposal.id, {
      outcome: "staged",
      reason,
      gate: PAIR_PASS_GATE,
      contentHash: proposalContentHash(proposal),
    });
    return { proposal, oldPath };
  }

  test("a staged subsumed retirement is accepted and archived under applyMode: promote", async () => {
    const { proposal, oldPath } = stagedDuplicate(undefined, "subsumed");
    const result = await drainProposals({
      stashDir: storage.stashDir,
      config: makeConfig(storage.stashDir),
      applyMode: "promote",
      maxAccepts: 25,
      dryRun: false,
    });
    expect(result.promoted).toContain(proposal.id);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("accepted");
    expect(fs.existsSync(oldPath)).toBe(false);
  });

  test("a staged duplicate is accepted and archived under applyMode: promote", async () => {
    const { proposal, oldPath } = stagedDuplicate();
    const config = makeConfig(storage.stashDir);
    const result = await drainProposals({
      stashDir: storage.stashDir,
      config,
      applyMode: "promote",
      maxAccepts: 25,
      dryRun: false,
    });
    expect(result.promoted).toContain(proposal.id);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("accepted");
    expect(fs.existsSync(oldPath)).toBe(false);
  });

  test("a dry run counts a staged duplicate as promoted without archiving it", async () => {
    const { proposal, oldPath } = stagedDuplicate();
    const config = makeConfig(storage.stashDir);
    const result = await drainProposals({
      stashDir: storage.stashDir,
      config,
      applyMode: "promote",
      maxAccepts: 25,
      dryRun: true,
    });
    expect(result.promoted).toContain(proposal.id);
    expect(result.failed).toEqual([]);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
    expect(fs.existsSync(oldPath)).toBe(true);
  });

  test("a staged duplicate stays pending under applyMode: queue", async () => {
    const { proposal, oldPath } = stagedDuplicate();
    const config = makeConfig(storage.stashDir);
    await drainProposals({ stashDir: storage.stashDir, config, applyMode: "queue", maxAccepts: 25, dryRun: false });
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
    expect(fs.existsSync(oldPath)).toBe(true);
  });

  test("a staged retire proposal whose file is gone is auto-rejected once as stale-target, not failed every run", async () => {
    const { proposal, oldPath } = stagedDuplicate();
    fs.rmSync(oldPath);
    const run = () =>
      drainProposals({
        stashDir: storage.stashDir,
        config: makeConfig(storage.stashDir),
        applyMode: "promote",
        maxAccepts: 25,
        dryRun: false,
      });
    const first = await run();
    expect(first.failed).toEqual([]);
    expect(first.rejected).toContain(proposal.id);
    const archived = getProposal(storage.stashDir, proposal.id);
    expect(archived.status).toBe("rejected");
    expect(archived.gateDecision?.reason).toBe("stale-target");
    expect((await run()).failed).toEqual([]);
  });

  test("a staged retire proposal whose successor is gone is auto-rejected as stale-target", async () => {
    const { proposal } = stagedDuplicate();
    fs.rmSync(path.join(storage.stashDir, "memories", "new-note.md"));
    const result = await drainProposals({
      stashDir: storage.stashDir,
      config: makeConfig(storage.stashDir),
      applyMode: "promote",
      maxAccepts: 25,
      dryRun: false,
    });
    expect(result.failed).toEqual([]);
    expect(result.rejected).toContain(proposal.id);
    expect(getProposal(storage.stashDir, proposal.id).gateDecision?.reason).toBe("stale-target");
  });

  test("a staged duplicate with a continuity risk waits for a person", async () => {
    const { proposal, oldPath } = stagedDuplicate({
      failingQueries: 1,
      ranks: [{ query: "how do I configure X", retiredRank: 1, successorRank: null }],
    });
    const config = makeConfig(storage.stashDir);
    const result = await drainProposals({
      stashDir: storage.stashDir,
      config,
      applyMode: "promote",
      maxAccepts: 25,
      dryRun: false,
    });
    expect(result.promoted).not.toContain(proposal.id);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
    expect(fs.existsSync(oldPath)).toBe(true);
  });

  async function drainPromote() {
    return drainProposals({
      stashDir: storage.stashDir,
      config: makeConfig(storage.stashDir),
      applyMode: "promote",
      maxAccepts: 25,
      dryRun: false,
    });
  }

  function expectLeftPending(result: Awaited<ReturnType<typeof drainPromote>>, id: string, oldPath: string) {
    expect(result.promoted).not.toContain(id);
    expect(result.rejected).not.toContain(id);
    expect(result.deferred.map((d) => d.id)).not.toContain(id);
    expect(getProposal(storage.stashDir, id).status).toBe("pending");
    expect(fs.existsSync(oldPath)).toBe(true);
  }

  test("a retire proposal whose content changed after the pair pass staged it is left for a person", async () => {
    const { proposal, oldPath } = stagedDuplicate();
    recordGateDecision(storage.stashDir, proposal.id, {
      outcome: "staged",
      reason: "duplicate",
      gate: PAIR_PASS_GATE,
      contentHash: "not-the-current-hash",
    });
    expectLeftPending(await drainPromote(), proposal.id, oldPath);
  });

  test("a retire proposal staged by any gate but the pair pass is left for a person", async () => {
    const { proposal, oldPath } = stagedDuplicate();
    recordGateDecision(storage.stashDir, proposal.id, {
      outcome: "staged",
      reason: "judgment-accept",
      gate: "triage",
      contentHash: proposalContentHash(proposal),
    });
    expectLeftPending(await drainPromote(), proposal.id, oldPath);
  });

  test("a retire proposal another gate rejected is left as it is", async () => {
    const { proposal, oldPath } = stagedDuplicate();
    recordGateDecision(storage.stashDir, proposal.id, { outcome: "auto-rejected", reason: "other", gate: "elsewhere" });
    expectLeftPending(await drainPromote(), proposal.id, oldPath);
  });
});

describe("review surface (show / diff / bulk accept) works for retire proposals", () => {
  test("show does not throw and reports the proposal valid", () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    const shown = akmProposalShow({ stashDir: storage.stashDir, id: proposal.id });
    expect(shown.validation.ok).toBe(true);
  });

  test("diff shows the whole body being removed", () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note", "The durable fact.\n");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    const diff = akmProposalDiff({ stashDir: storage.stashDir, id: proposal.id });
    expect(diff.isNew).toBe(false);
    expect(diff.unified).toContain("-The durable fact.");
  });

  test("#997: diff renders a retirement as a retirement, not as the file replaced by one blank line", () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note", "The durable fact.\n");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
        judgeLabel: "subsumed",
        judgeReason: "B says everything A says, and more.",
        reason: "subsumed",
        cosine: 0.987,
      }),
    });
    const diff = akmProposalDiff({ stashDir: storage.stashDir, id: proposal.id });

    // Only removals: the file leaves, nothing takes its place.
    expect(diff.unified).toBe(
      [
        `--- ${proposal.ref} (existing)`,
        "+++ /dev/null (retired: archived; successor memories/new-note)",
        "@@ 1,4 0,0 @@",
        "----",
        "-description: an old note",
        "----",
        "-The durable fact.",
      ].join("\n"),
    );
    expect(diff.unified.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"))).toEqual([]);
    expect(diff.isNew).toBe(false);
    expect(diff.targetPath).toBe(oldPath);

    // The retirement travels with the diff, so a reviewer need not run `show` too — under the very
    // keys `show` uses (`reason` there is the tombstone vocabulary, so the judge's text is `judgeReason`).
    expect(diff.op).toBe("delete");
    expect(diff.retirement).toEqual({
      retiredRef: "memories/old-note",
      successorRef: "memories/new-note",
      judgeLabel: "subsumed",
      judgeReason: "B says everything A says, and more.",
      cosine: 0.987,
    });
    const shown = akmProposalShow({ stashDir: storage.stashDir, id: proposal.id }).proposal.retirement;
    expect(diff.retirement).toMatchObject({
      retiredRef: shown?.retiredRef,
      successorRef: shown?.successorRef,
      judgeLabel: shown?.judgeLabel,
      judgeReason: shown?.judgeReason,
      cosine: shown?.cosine,
    });
    expect(diff.retirement).not.toHaveProperty("reason");
    expect(diff.retirement).not.toHaveProperty("continuityRisk"); // not flagged, so not present
    expect(diff.note).toContain(".akm/memory-cleanup/archive/");
    expect(diff.note).toContain("akm proposal revert");
    expect(diff.note).toContain("byte-exactly");
  });

  test("#997: a continuityRisk flag rides along with the diff — a reviewer reading only the diff must not miss it", () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const continuityRisk = {
      failingQueries: 1,
      unverifiedQueries: 2,
      ranks: [{ query: "how do I do X", retiredRank: 1, successorRank: null }],
    };
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
        continuityRisk,
      }),
    });
    const diff = akmProposalDiff({ stashDir: storage.stashDir, id: proposal.id });
    expect(diff.retirement?.continuityRisk).toEqual(continuityRisk);
  });

  test("#997: an ordinary proposal's diff result gains none of the retirement fields", () => {
    const proposal = createProposal(storage.stashDir, {
      ref: "knowledge/fresh-doc",
      source: "reflect",
      target: { source: "stash", root: storage.stashDir },
      payload: { content: "---\ndescription: fresh\n---\n\nBody.\n", frontmatter: { description: "fresh" } },
    });
    const diff = akmProposalDiff({ stashDir: storage.stashDir, id: proposal.id });
    expect(diff.isNew).toBe(true);
    expect(diff).not.toHaveProperty("op");
    expect(diff).not.toHaveProperty("retirement");
    expect(diff).not.toHaveProperty("note");
  });

  test('#997: a retire proposal whose target is already gone is not a "new asset"', async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config }); // archives the file

    const diff = akmProposalDiff({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(diff.isNew).toBe(false);
    expect(diff.op).toBe("delete");
    expect(diff.unified).toBe(
      [`--- ${proposal.ref} (missing)`, "+++ /dev/null (retired: archived; successor memories/new-note)"].join("\n"),
    );
  });

  test("S6: bulk accept --generator consolidate-pair sweeps only retire proposals; --generator consolidate sweeps only promotions", async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const retireProposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    const promoteProposal = createProposal(storage.stashDir, {
      ref: "knowledge/promoted",
      source: "consolidate",
      target: { source: "stash", root: storage.stashDir },
      payload: {
        content: "---\ndescription: promoted knowledge\n---\n\nBody.\n",
        frontmatter: { description: "promoted knowledge" },
      },
    });

    const consolidateSweep = await bulkAdjudicateProposals({
      stashDir: storage.stashDir,
      config,
      action: "accept",
      generator: "consolidate",
    });
    expect(consolidateSweep.count).toBe(1);
    expect(getProposal(storage.stashDir, promoteProposal.id).status).toBe("accepted");
    expect(getProposal(storage.stashDir, retireProposal.id).status).toBe("pending"); // untouched by the consolidate sweep

    const pairSweep = await bulkAdjudicateProposals({
      stashDir: storage.stashDir,
      config,
      action: "accept",
      generator: "consolidate-pair",
    });
    expect(pairSweep.count).toBe(1);
    expect(getProposal(storage.stashDir, retireProposal.id).status).toBe("accepted");
  });

  test("bulk accept has no staging or proactive rule: a proactive proposal is accepted by its generator", async () => {
    const config = makeConfig(storage.stashDir);
    const proposal = createProposal(storage.stashDir, {
      ref: "knowledge/lane-note",
      source: "reflect",
      sourceRun: "run-x",
      eligibilitySource: "proactive",
      target: { source: "stash", root: storage.stashDir },
      payload: {
        content: "---\ndescription: lane note\n---\n\nBody.\n",
        frontmatter: { description: "lane note" },
      },
    });
    const sweep = await bulkAdjudicateProposals({
      stashDir: storage.stashDir,
      config,
      action: "accept",
      generator: "reflect",
    });
    expect(sweep.count).toBe(1);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("accepted");
  });

  test("item 1: a continuityRisk proposal is skipped by bulk accept, but a person can still accept it by id", async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const riskyProposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
        continuityRisk: { failingQueries: 1, ranks: [{ query: "how do I do X", retiredRank: 1, successorRank: null }] },
      }),
    });

    const sweep = await bulkAdjudicateProposals({
      stashDir: storage.stashDir,
      config,
      action: "accept",
      generator: "consolidate-pair",
    });
    expect(sweep.count).toBe(0); // flagged: never swept, whatever the generator
    expect(sweep.skippedForContinuityRisk).toBe(1); // S4: reported apart from an ordinary filter miss
    expect(getProposal(storage.stashDir, riskyProposal.id).status).toBe("pending");

    // A person can still accept it directly, by id.
    const accepted = await akmProposalAccept({ stashDir: storage.stashDir, id: riskyProposal.id, config });
    expect(accepted.proposal.status).toBe("accepted");
  });

  test("item 1: bulk REJECT is unaffected by continuityRisk — declining a flagged proposal is always safe", async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const riskyProposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
        continuityRisk: { failingQueries: 1, ranks: [{ query: "q", retiredRank: 1, successorRank: null }] },
      }),
    });

    const rejectSweep = await bulkAdjudicateProposals({
      stashDir: storage.stashDir,
      config,
      action: "reject",
      generator: "consolidate-pair",
      reason: "bulk reject sweep",
    });
    expect(rejectSweep.count).toBe(1);
    expect(rejectSweep.skippedForContinuityRisk).toBe(0); // S4: only accept excludes for continuityRisk
    expect(getProposal(storage.stashDir, riskyProposal.id).status).toBe("rejected");
  });

  test("S6: --max-diff-lines counts a retire proposal by its target's own current line count, not its empty payload", async () => {
    const bigPath = writeAsset(
      "memories/big-note.md",
      "description: a big note",
      "Line one.\nLine two.\nLine three.\n",
    );
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/big-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: bigPath,
        retiredRef: "memories/big-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    const tooSmall = await bulkAdjudicateProposals({
      stashDir: storage.stashDir,
      config,
      action: "accept",
      generator: "consolidate-pair",
      maxDiffLines: 1,
    });
    expect(tooSmall.count).toBe(0);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");

    const bigEnough = await bulkAdjudicateProposals({
      stashDir: storage.stashDir,
      config,
      action: "accept",
      generator: "consolidate-pair",
      maxDiffLines: 100,
    });
    expect(bigEnough.count).toBe(1);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("accepted");
  });
});

describe("O1: an accepted promotion retires its source memory", () => {
  test("archives promotionSource (and its .derived twin) when the promotion is accepted and its body is unchanged (B3)", async () => {
    const sourceContent = "---\ndescription: source memory\n---\n\nSource body.\n";
    const sourcePath = writeAsset("memories/source-note.md", "placeholder");
    fs.writeFileSync(sourcePath, sourceContent, "utf8");
    const twinPath = writeAsset(
      "memories/source-note.derived.md",
      "inferred: true\nsource: memories/source-note\ndescription: derived child",
    );
    const config = makeConfig(storage.stashDir);
    const proposal = createProposal(storage.stashDir, {
      ref: "knowledge/promoted-note",
      source: "consolidate",
      target: { source: "stash", root: storage.stashDir },
      payload: {
        content: "---\ndescription: promoted knowledge\nxrefs:\n  - memories/source-note\n---\n\nPromoted body.\n",
        frontmatter: { description: "promoted knowledge" },
      },
      promotionSource: "memories/source-note",
      promotionSourceHash: contentHash(sourceContent, "body"),
    });
    const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(result.proposal.status).toBe("accepted");
    expect(fs.existsSync(result.assetPath)).toBe(true);

    // The source memory (and its twin) were retired, not left as a duplicate.
    expect(fs.existsSync(sourcePath)).toBe(false);
    expect(fs.existsSync(twinPath)).toBe(false);
    const archiveRoot = path.join(storage.stashDir, ".akm", "memory-cleanup", "archive");
    const dirs = fs.readdirSync(archiveRoot);
    expect(dirs).toHaveLength(2); // source + twin
    const tombstone = parseFrontmatter(fs.readFileSync(path.join(archiveRoot, dirs[0]!, "cleanup.md"), "utf8")).data;
    expect(tombstone.reason).toBe("promoted");
    expect(tombstone.successorRefs).toEqual(["knowledge/promoted-note"]);
  });

  test("B3: a source edited after the promotion was minted is left alone — not archived", async () => {
    const originalContent = "---\ndescription: source memory\n---\n\nOriginal fact.\n";
    const sourcePath = writeAsset("memories/source-note.md", "placeholder");
    fs.writeFileSync(sourcePath, originalContent, "utf8");
    const config = makeConfig(storage.stashDir);
    const proposal = createProposal(storage.stashDir, {
      ref: "knowledge/promoted-note",
      source: "consolidate",
      target: { source: "stash", root: storage.stashDir },
      payload: {
        content: "---\ndescription: promoted knowledge\n---\n\nPromoted body.\n",
        frontmatter: { description: "promoted knowledge" },
      },
      promotionSource: "memories/source-note",
      promotionSourceHash: contentHash(originalContent, "body"),
    });
    fs.writeFileSync(
      sourcePath,
      "---\ndescription: source memory\n---\n\nOriginal fact.\nNEW FACT ADDED LATER.\n",
      "utf8",
    );
    const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(result.proposal.status).toBe("accepted"); // the promotion itself still applies
    expect(fs.existsSync(sourcePath)).toBe(true); // but the edited source is not archived
    const content = fs.readFileSync(sourcePath, "utf8");
    expect(content).toContain("NEW FACT ADDED LATER");
  });

  test("B3: a promotion minted before promotionSourceHash existed never archives its source", async () => {
    const sourcePath = writeAsset("memories/source-note.md", "description: source memory");
    const config = makeConfig(storage.stashDir);
    const proposal = createProposal(storage.stashDir, {
      ref: "knowledge/promoted-note",
      source: "consolidate",
      target: { source: "stash", root: storage.stashDir },
      payload: {
        content: "---\ndescription: promoted knowledge\n---\n\nPromoted body.\n",
        frontmatter: { description: "promoted knowledge" },
      },
      promotionSource: "memories/source-note",
      // no promotionSourceHash — simulates a proposal minted by an older release
    });
    const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(result.proposal.status).toBe("accepted");
    expect(fs.existsSync(sourcePath)).toBe(true);
  });

  test("a source already gone (raced) does not fail the promotion accept", async () => {
    const config = makeConfig(storage.stashDir);
    const proposal = createProposal(storage.stashDir, {
      ref: "knowledge/promoted-note-2",
      source: "consolidate",
      target: { source: "stash", root: storage.stashDir },
      payload: {
        content: "---\ndescription: promoted knowledge\n---\n\nPromoted body.\n",
        frontmatter: { description: "promoted knowledge" },
      },
      promotionSource: "memories/never-existed",
      promotionSourceHash: "irrelevant-since-the-file-never-existed",
    });
    const result = await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(result.proposal.status).toBe("accepted");
  });

  test("a non-consolidate proposal's promotionSource-shaped ref is never retired (promotionSource is only meaningful for consolidate)", async () => {
    const sourcePath = writeAsset("memories/untouched.md", "description: untouched");
    const sourceContent = fs.readFileSync(sourcePath, "utf8");
    const config = makeConfig(storage.stashDir);
    // reflect/distill never set promotionSource in practice; this proves the
    // accept path gates on `source === "consolidate"`, not merely on the
    // field's presence, should some other producer ever set it by mistake.
    const proposal = createProposal(storage.stashDir, {
      ref: "lessons/from-reflect",
      source: "reflect",
      target: { source: "stash", root: storage.stashDir },
      payload: { content: "---\ndescription: a lesson\nwhen_to_use: when testing\n---\n\nBody.\n" },
      promotionSource: "memories/untouched",
      promotionSourceHash: contentHash(sourceContent, "body"),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
    expect(fs.existsSync(sourcePath)).toBe(true);
  });
});

describe("retire and promote proposals mint under separate sources (S6)", () => {
  test("listProposals(status: pending) shows both, filterable by their own distinct source", () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    createProposal(storage.stashDir, {
      ref: "knowledge/promoted",
      source: "consolidate",
      target: { source: "stash", root: storage.stashDir },
      payload: {
        content: "---\ndescription: promoted knowledge\n---\n\nBody.\n",
        frontmatter: { description: "promoted knowledge" },
      },
    });
    const pending = listProposals(storage.stashDir, { status: "pending" });
    expect(pending).toHaveLength(2);
    expect(pending.filter((p) => p.source === "consolidate-pair")).toHaveLength(1);
    expect(pending.filter((p) => p.source === "consolidate")).toHaveLength(1);
  });
});

describe("drain hard-skip is unconditional on the retire shape (S6: not on the source string)", () => {
  test("drainProposals with applyMode: promote and reject leaves a retire proposal pending, whatever its source value", async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    const config = makeConfig(storage.stashDir);
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });
    const result = await drainProposals({
      stashDir: storage.stashDir,
      config,
      applyMode: "queue",
      maxAccepts: 25,
      dryRun: false,
    });
    expect(result.promoted).not.toContain(proposal.id);
    expect(result.rejected).not.toContain(proposal.id);
    expect(getProposal(storage.stashDir, proposal.id).status).toBe("pending");
  });
});

describe("revert by ref names a sibling retire proposal when refusing (nit, third review round)", () => {
  test("reverting an older reflect proposal by ref, when a retire proposal for the same ref exists, names the retire proposal's id", async () => {
    const targetPath = writeAsset("lessons/dup-target.md", "description: original\nwhen_to_use: originally");
    const config = makeConfig(storage.stashDir);
    const reflect = createProposal(storage.stashDir, {
      ref: "lessons/dup-target",
      source: "reflect",
      payload: { content: "---\ndescription: edited\nwhen_to_use: now\n---\n\nEdited body.\n" },
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: reflect.id, config });

    // A retire proposal for the SAME ref is minted and accepted afterwards —
    // by-ref resolution skips it (should-fix 7), so a bare `revert
    // lessons/dup-target` lands on the reflect proposal instead, whose
    // target is now gone (archived by the retire).
    const newPath = writeAsset("lessons/dup-elsewhere.md", "description: elsewhere");
    const retireProposal = createRetireProposal(storage.stashDir, {
      ref: "lessons/dup-target",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: targetPath,
        retiredRef: "lessons/dup-target",
        successorPath: newPath,
        successorRef: "lessons/dup-elsewhere",
      }),
    });
    await akmProposalAccept({ stashDir: storage.stashDir, id: retireProposal.id, config });
    expect(fs.existsSync(targetPath)).toBe(false);

    await expect(akmProposalRevert({ stashDir: storage.stashDir, id: "lessons/dup-target", config })).rejects.toThrow(
      new RegExp(retireProposal.id),
    );
  });
});

// A stash that is a git repository (`.git` on disk, whatever its source kind) gets
// one commit per accept: exactly the paths the accept wrote or removed, the
// archived copies and tombstones of a retirement included.
describe("an accept into a git repository commits what it removed and archived", () => {
  const status = () => git("status", "--porcelain").trim();
  const commitCount = () => Number(git("rev-list", "--count", "HEAD").trim());
  const committedFiles = () =>
    git("show", "--name-only", "--no-renames", "--format=", "HEAD").split("\n").filter(Boolean).sort();

  test("a retire accept commits the removal, the archived copy and the tombstone as one commit", async () => {
    const oldPath = writeAsset("memories/old-note.md", "description: an old note");
    const newPath = writeAsset("memories/new-note.md", "description: a new note");
    initGitRepo();
    commitAll("seed");
    const before = commitCount();
    const proposal = createRetireProposal(storage.stashDir, {
      ref: "memories/old-note",
      source: "consolidate-pair",
      retirement: retirement({
        retiredPath: oldPath,
        retiredRef: "memories/old-note",
        successorPath: newPath,
        successorRef: "memories/new-note",
      }),
    });

    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config: makeConfig(storage.stashDir) });

    const entry = findArchiveEntry("memories/old-note.md");
    const relative = (absolute: string) => path.relative(storage.stashDir, absolute).replaceAll(path.sep, "/");
    expect(commitCount()).toBe(before + 1);
    expect(git("log", "-1", "--format=%s").trim()).toBe(
      `akm accept: consolidate-pair ${proposal.id.slice(0, 8)} ${proposal.ref}`,
    );
    expect(committedFiles()).toEqual(
      ["memories/old-note.md", relative(entry.archivedAbs), relative(path.join(entry.dirAbs, "cleanup.md"))].sort(),
    );
    expect(status()).toBe("");
  });

  test("a promotion that retires its source memory commits the knowledge, the removal and the archive once", async () => {
    const sourceContent = "---\ndescription: source memory\n---\n\nSource body.\n";
    writeAsset("memories/source-note.md", "placeholder");
    fs.writeFileSync(path.join(storage.stashDir, "memories", "source-note.md"), sourceContent, "utf8");
    writeAsset("memories/source-note.derived.md", "inferred: true\nsource: memories/source-note\ndescription: child");
    initGitRepo();
    commitAll("seed");
    const before = commitCount();
    const proposal = createProposal(storage.stashDir, {
      ref: "knowledge/promoted-note",
      source: "consolidate",
      target: { source: "stash", root: storage.stashDir },
      payload: {
        content: "---\ndescription: promoted knowledge\nxrefs:\n  - memories/source-note\n---\n\nPromoted body.\n",
        frontmatter: { description: "promoted knowledge" },
      },
      promotionSource: "memories/source-note",
      promotionSourceHash: contentHash(sourceContent, "body"),
    });

    await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config: makeConfig(storage.stashDir) });

    expect(commitCount()).toBe(before + 1);
    expect(git("log", "-1", "--format=%s").trim()).toMatch(/^akm accept: consolidate [0-9a-f]{8} /);
    const files = committedFiles();
    expect(files).toContain("knowledge/promoted-note.md");
    expect(files).toContain("memories/source-note.md");
    expect(files).toContain("memories/source-note.derived.md");
    expect(files.filter((file) => file.startsWith(".akm/memory-cleanup/archive/"))).toHaveLength(4);
    expect(status()).toBe("");
  });
});

describe("an accepted retirement leaves the search index at once (#1307)", () => {
  // Keyword: the query's tokens are in both notes. Semantic: the query matches no
  // indexed token, so only the vector channel can return a note, and a stale
  // embedding shows up as a hit the keyword rows cannot explain.
  const modes = [
    { name: "keyword", semanticSearchMode: "off", query: "quartz" },
    { name: "semantic", semanticSearchMode: "auto", query: "qfillerazq qfillerbzq" },
  ] as const;

  for (const { name, semanticSearchMode, query } of modes) {
    test(`${name}: search and curate drop the retired ref after accept, and return it after revert`, async () => {
      await withEnv({ AKM_EMBED_DETERMINISTIC: "1" }, async () => {
        const oldPath = writeAsset("memories/old-note.md", "description: quartz old note", "quartz old\n");
        const newPath = writeAsset("memories/new-note.md", "description: quartz new note", "quartz new\n");
        // The `.derived` twin moves with the retired note, and comes back with it.
        writeAsset("memories/old-note.derived.md", "description: quartz old derived note", "quartz old derived\n");
        saveConfig({
          semanticSearchMode,
          bundles: { stash: { path: storage.stashDir, writable: true } },
          defaultBundle: "stash",
          defaultWriteTarget: "stash",
          registries: [],
        });
        await akmIndex({ stashDir: storage.stashDir, full: true });

        const refs = async (): Promise<string[]> => {
          // The CLI makes the vectors of a command's writes when the command ends; a direct call does it here.
          await embedPendingWrites();
          const searched = (await akmSearch({ query, skipLogging: true, limit: 20 })).hits.map((hit) =>
            "ref" in hit ? String(hit.ref) : "",
          );
          const curated = (await akmCurate({ query, limit: 20 })).items.map((item) =>
            "ref" in item ? String(item.ref) : "",
          );
          return [...new Set([...searched, ...curated])];
        };
        const has = (all: string[], name: string) => all.some((ref) => ref.endsWith(`memories/${name}`));

        const before = await refs();
        expect(has(before, "old-note")).toBe(true);
        expect(has(before, "old-note.derived")).toBe(true);
        expect(has(before, "new-note")).toBe(true);

        const config = makeConfig(storage.stashDir);
        const proposal = createRetireProposal(storage.stashDir, {
          ref: "memories/old-note",
          source: "consolidate-pair",
          retirement: retirement({
            retiredPath: oldPath,
            retiredRef: "memories/old-note",
            successorPath: newPath,
            successorRef: "memories/new-note",
            judgeLabel: "supersedes",
          }),
        });
        await akmProposalAccept({ stashDir: storage.stashDir, id: proposal.id, config });
        const accepted = await refs();
        expect(has(accepted, "old-note")).toBe(false);
        expect(has(accepted, "old-note.derived")).toBe(false);
        expect(has(accepted, "new-note")).toBe(true);

        await akmProposalRevert({ stashDir: storage.stashDir, id: proposal.id, config });
        const reverted = await refs();
        expect(has(reverted, "old-note")).toBe(true);
        expect(has(reverted, "old-note.derived")).toBe(true);
        expect(has(reverted, "new-note")).toBe(true);
      });
    });
  }
});
