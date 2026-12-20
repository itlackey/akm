// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A proposal an older akm recorded names files: `changes[].path/after`, `proposedTarget.root`,
 * `acceptedTarget.root/path` (§0.2 P5). The proposals repository reads it as the current record (refs, no files), says so
 * once per command, and never rewrites it on open; `akm migrate apply` rewrites it (`proposalRecords`), after which no
 * command warns. Opens the real state.db, so it lives under tests/integration/.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { proposalBodyHash } from "../../../src/commands/improve/content-hash";
import { akmProposalAccept } from "../../../src/commands/proposal/proposal";
import { getProposal, listProposals } from "../../../src/commands/proposal/repository";
import { resetConfigCache } from "../../../src/core/config/config";
import { _resetWarnOnceForTests, _setWarnSinkForTests } from "../../../src/core/warn";
import { runMigration } from "../../../src/migrate/run";
import {
  applyProposalRecordsMigration,
  inspectProposalRecordsMigration,
} from "../../../src/migrate/steps/proposal-records/proposal-records-migrate";
import { LEGACY_PROPOSAL_RECORDS_WARNING } from "../../../src/proposals/legacy-records";
import { getStateDbPath, openStateDatabase } from "../../../src/storage/state-db";
import { get as getWorkspaceProposal } from "../../../src/workspace/proposals";
import { runCliCapture } from "../../_helpers/cli";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../../_helpers/sandbox";
import { withSeam } from "../../_helpers/seams";

let storage: IsolatedAkmStorage;
let stash: string;

const NEW_ID = "00000000-0000-4000-8000-000000000011";
const DONE_ID = "00000000-0000-4000-8000-000000000012";
const DIR_ID = "00000000-0000-4000-8000-000000000013";
const NOTE = "---\ndescription: A new note\n---\n\n# New note\n\nBody.\n";
const HASH = `sha256:${"a".repeat(64)}`;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  stash = path.resolve(storage.stashDir);
  writeSandboxConfig({
    semanticSearchMode: "off",
    bundles: { work: { path: stash, writable: true } },
    defaultBundle: "work",
    defaultWriteTarget: "work",
  });
  resetConfigCache();
  _resetWarnOnceForTests();
  seed();
});

afterEach(() => {
  storage.cleanup();
  resetConfigCache();
  _resetWarnOnceForTests();
});

/** The rows as the release that wrote them left them. `DIR_ID` was made with `--dir`: it names the invented bundle `stash`. */
function seed(): void {
  const db = openStateDatabase(getStateDbPath());
  try {
    const insert = db.prepare(
      `INSERT INTO proposals
         (id, bundle_id, ref, status, source, created_at, updated_at, content, frontmatter_json, metadata_json)
       VALUES (?, ?, ?, ?, 'reflect', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?, NULL, ?)`,
    );
    insert.run(
      NEW_ID,
      "work",
      "work//knowledge/new-note",
      "pending",
      NOTE,
      JSON.stringify({
        changes: [{ path: "knowledge/new-note.md", op: "create" }],
        proposedTarget: { source: "work", root: stash },
      }),
    );
    insert.run(
      DONE_ID,
      "work",
      "work//knowledge/done",
      "accepted",
      NOTE,
      JSON.stringify({
        changes: [{ path: "knowledge/done.md", op: "update" }],
        proposedTarget: { source: "work", root: stash },
        acceptedTarget: {
          source: "work",
          root: stash,
          path: path.join(stash, "knowledge/done.md"),
          contentHash: HASH,
        },
      }),
    );
    insert.run(
      DIR_ID,
      "work",
      "work//knowledge/from-dir",
      "pending",
      NOTE,
      JSON.stringify({
        changes: [{ path: "knowledge/from-dir.md", op: "create" }],
        proposedTarget: { source: "stash", root: stash },
      }),
    );
  } finally {
    db.close();
  }
}

function rawMetadata(id: string): Record<string, unknown> {
  const db = openStateDatabase(getStateDbPath());
  try {
    const row = db.prepare("SELECT metadata_json FROM proposals WHERE id = ?").get(id) as { metadata_json: string };
    return JSON.parse(row.metadata_json) as Record<string, unknown>;
  } finally {
    db.close();
  }
}

async function warnings<T>(run: () => T | Promise<T>): Promise<{ result: T; warned: string[] }> {
  const warned: string[] = [];
  const result = await withSeam(
    _setWarnSinkForTests,
    (level, args) => {
      if (level === "warn") warned.push(args.map(String).join(" "));
    },
    run,
  );
  return { result, warned };
}

describe("a proposal recorded with files is read as the current record", () => {
  test("changes name refs, the target names the bundle, the accepted target names bundle and ref; one warning per command", async () => {
    const { result, warned } = await warnings(() => {
      const first = getProposal(stash, NEW_ID);
      const all = listProposals(stash, { includeArchive: true });
      return { first, all };
    });
    expect(result.first.changes).toEqual([{ ref: "work//knowledge/new-note", op: "create", content: NOTE }]);
    expect(result.first.proposedTarget).toEqual({ source: "work" });
    const done = result.all.find((p) => p.id === DONE_ID);
    expect(done?.changes).toEqual([{ ref: "work//knowledge/done", op: "update", content: NOTE }]);
    expect(done?.acceptedTarget).toEqual({ bundle: "work", ref: "work//knowledge/done", contentHash: HASH });
    expect(warned).toEqual([LEGACY_PROPOSAL_RECORDS_WARNING]);
  });

  test("a target that names the invented bundle `stash` is the bundle whose root it stored", () => {
    expect(getProposal(stash, DIR_ID).proposedTarget).toEqual({ source: "work" });
  });

  test("reading never rewrites the record, and opening state.db does not either", () => {
    const before = rawMetadata(NEW_ID);
    getProposal(stash, NEW_ID);
    listProposals(stash, { includeArchive: true });
    expect(rawMetadata(NEW_ID)).toEqual(before);
    expect(JSON.stringify(before)).toContain('"path":"knowledge/new-note.md"');
  });

  test("accepting it writes the asset and leaves the current record", async () => {
    const accepted = await akmProposalAccept({ stashDir: stash, id: NEW_ID });
    expect(fs.readFileSync(path.join(stash, "knowledge/new-note.md"), "utf8")).toContain("# New note");
    expect(accepted.proposal.acceptedTarget).toMatchObject({ bundle: "work", ref: "work//knowledge/new-note" });
    const stored = rawMetadata(NEW_ID);
    expect(JSON.stringify(stored)).not.toContain('"path"');
    expect(JSON.stringify(stored)).not.toContain('"root"');
    expect(stored.changes).toEqual([{ ref: "work//knowledge/new-note", op: "create" }]);
  });
});

describe("a proposal's findings and display paths name the bundle's file", () => {
  test("a task proposal's invalid source is reported at its bundle-relative file", async () => {
    const { validateProposal } = await import("../../../src/commands/proposal/validators/proposals");
    const proposal = {
      ...getProposal(stash, NEW_ID),
      ref: "work//tasks/newt",
      changes: [{ ref: "work//tasks/newt", op: "create" as const, content: "not: [valid" }],
      payload: { content: "not: [valid" },
    };
    const report = validateProposal(proposal);
    expect(report.findings.map((f) => f.message).join("\n")).toContain("tasks/newt.yml");
  });

  test("a proposal for a type its bundle's adapter does not write keeps its display path", async () => {
    const { diffLoadedProposal } = await import("../../../src/commands/proposal/accept");
    const { loadConfig } = await import("../../../src/core/config/config");
    writeSandboxConfig({
      bundles: {
        work: { path: stash, writable: true },
        dv: { path: path.join(storage.root, "dv"), adapter: "dotenv", writable: true },
      },
    });
    resetConfigCache();
    fs.mkdirSync(path.join(storage.root, "dv"), { recursive: true });
    const proposal = { ...getProposal(stash, NEW_ID), ref: "dv//knowledge/x", proposedTarget: { source: "dv" } };
    const diff = diffLoadedProposal(loadConfig(), proposal);
    const { createProposal } = await import("../../../src/commands/proposal/repository");
    const minted = createProposal(stash, {
      ref: "knowledge/x",
      source: "propose",
      target: { source: "dv", root: path.join(storage.root, "dv") },
      payload: { content: NOTE },
    });
    expect(minted.payload.content).toContain("type: knowledge");
    expect(diff.targetPath).toBe(path.join(storage.root, "dv", "knowledge", "x.md"));
  });
});

describe("akm migrate apply rewrites them (proposalRecords)", () => {
  test("a dry run counts the records and changes nothing", async () => {
    const before = rawMetadata(NEW_ID);
    const plan = await runMigration({ apply: false });
    expect(plan.proposalRecords).toMatchObject({ changed: 3, message: "proposal records: 3 to rewrite" });
    expect(plan.status).toBe("ready");
    expect(inspectProposalRecordsMigration().proposalRecords.changed).toBe(3);
    expect(rawMetadata(NEW_ID)).toEqual(before);
    expect(fs.existsSync(`${getStateDbPath()}.pre-proposal-records.bak`)).toBe(false);
  });

  test("apply rewrites every record in one go, after a copy of state.db; then no command warns", async () => {
    const result = applyProposalRecordsMigration();
    expect(result.status).toBe("current");
    expect(result.proposalRecords).toMatchObject({ changed: 3, applied: 3, message: "proposal records: 3 rewritten" });
    expect(fs.existsSync(`${getStateDbPath()}.pre-proposal-records.bak`)).toBe(true);
    expect(rawMetadata(NEW_ID).changes).toEqual([{ ref: "work//knowledge/new-note", op: "create" }]);
    expect(rawMetadata(NEW_ID).proposedTarget).toEqual({ source: "work" });
    expect(rawMetadata(DIR_ID).proposedTarget).toEqual({ source: "work" });
    expect(rawMetadata(DONE_ID).acceptedTarget).toEqual({
      bundle: "work",
      ref: "work//knowledge/done",
      contentHash: HASH,
    });

    const { warned } = await warnings(() => listProposals(stash, { includeArchive: true }));
    expect(warned).toEqual([]);
    expect(applyProposalRecordsMigration().proposalRecords).toMatchObject({ changed: 0 });
  });

  test("a read before and after the rewrite gives the same proposal", () => {
    const before = listProposals(stash, { includeArchive: true });
    applyProposalRecordsMigration();
    expect(listProposals(stash, { includeArchive: true })).toEqual(before);
  });
});

/**
 * A retire an older akm recorded: the accepted one names the archive directories it moved files into
 * (`retiredArchive.dirs`), the one caught mid-accept names the file it was moving (`retireAcceptIntent.assetPath`)
 * (§0.2 P5, P7). Both are read as the current record (`retiredArchive.retired`, an intent that names no file),
 * revert and accept work on them, and `akm migrate apply` rewrites them with the rest.
 */
describe("a retire recorded with files and directories", () => {
  const RETIRED_ID = "00000000-0000-4000-8000-000000000021";
  const MID_ID = "00000000-0000-4000-8000-000000000022";
  const ARCHIVE = ".akm/memory-cleanup/archive/2026-01-05T00-00-00-000Z-work-memories-old-note";
  const OLD = "---\ndescription: An old note\n---\n\nOld body.\n";

  function seedRetires(): void {
    fs.mkdirSync(path.join(stash, ARCHIVE, "memories"), { recursive: true });
    fs.writeFileSync(path.join(stash, ARCHIVE, "memories/old-note.md"), OLD);
    fs.writeFileSync(
      path.join(stash, ARCHIVE, "cleanup.md"),
      `---\nschemaVersion: 1\nkind: memory-cleanup-archive\nref: work//memories/old-note\nreason: manual\noriginalPath: memories/old-note.md\narchivedPath: ${ARCHIVE}/memories/old-note.md\n---\n\nArchived.\n`,
    );
    fs.mkdirSync(path.join(stash, "memories"), { recursive: true });
    fs.writeFileSync(path.join(stash, "memories/mid.md"), OLD);
    const db = openStateDatabase(getStateDbPath());
    try {
      const insert = db.prepare(
        `INSERT INTO proposals
           (id, bundle_id, ref, status, source, created_at, updated_at, content, frontmatter_json, metadata_json)
         VALUES (?, ?, ?, ?, 'consolidate', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '', NULL, ?)`,
      );
      insert.run(
        RETIRED_ID,
        "work",
        "work//memories/old-note",
        "accepted",
        JSON.stringify({
          changes: [{ path: "memories/old-note.md", op: "delete" }],
          proposedTarget: { source: "work", root: stash },
          backupContent: OLD,
          acceptedTarget: {
            source: "work",
            root: stash,
            path: path.join(stash, "memories/old-note.md"),
            contentHash: HASH,
          },
          retiredArchive: { dirs: [ARCHIVE] },
        }),
      );
      insert.run(
        MID_ID,
        "work",
        "work//memories/mid",
        "pending",
        JSON.stringify({
          changes: [{ path: "memories/mid.md", op: "delete" }],
          proposedTarget: { source: "work", root: stash },
          retireAcceptIntent: { assetPath: path.join(stash, "memories/mid.md"), backupContent: OLD },
        }),
      );
    } finally {
      db.close();
    }
  }

  beforeEach(seedRetires);

  test("the archive is a list of { ref, handle }, the intent names no file, and a command warns once", async () => {
    const { result, warned } = await warnings(() => ({
      done: getProposal(stash, RETIRED_ID),
      mid: getProposal(stash, MID_ID),
    }));
    expect(result.done.retiredArchive).toEqual({ retired: [{ ref: "work//memories/old-note", handle: ARCHIVE }] });
    expect(result.mid.retireAcceptIntent).toEqual({ backupContent: OLD });
    expect(warned).toEqual([LEGACY_PROPOSAL_RECORDS_WARNING]);
  });

  test("reverting the old record puts the file back from the archive it names", async () => {
    const { akmProposalRevert } = await import("../../../src/commands/proposal/proposal");
    await akmProposalRevert({ stashDir: stash, id: RETIRED_ID });
    expect(fs.readFileSync(path.join(stash, "memories/old-note.md"), "utf8")).toBe(OLD);
    expect(fs.existsSync(path.join(stash, ARCHIVE))).toBe(false);
    expect(getProposal(stash, RETIRED_ID).status).toBe("reverted");
  });

  test("an archive directory recorded with `\\` separators (an akm on Windows) is read as the same handle, and reverts", async () => {
    const db = openStateDatabase(getStateDbPath());
    try {
      const row = db.prepare("SELECT metadata_json FROM proposals WHERE id = ?").get(RETIRED_ID) as {
        metadata_json: string;
      };
      const meta = JSON.parse(row.metadata_json) as Record<string, unknown>;
      meta.retiredArchive = { dirs: [ARCHIVE.replaceAll("/", "\\")] };
      db.prepare("UPDATE proposals SET metadata_json = ? WHERE id = ?").run(JSON.stringify(meta), RETIRED_ID);
    } finally {
      db.close();
    }
    expect(getProposal(stash, RETIRED_ID).retiredArchive).toEqual({
      retired: [{ ref: "work//memories/old-note", handle: ARCHIVE }],
    });
    const { akmProposalRevert } = await import("../../../src/commands/proposal/proposal");
    await akmProposalRevert({ stashDir: stash, id: RETIRED_ID });
    expect(fs.readFileSync(path.join(stash, "memories/old-note.md"), "utf8")).toBe(OLD);
    expect(fs.existsSync(path.join(stash, ARCHIVE))).toBe(false);
  });

  test("accepting the one caught mid-accept finishes it and stores the current record", async () => {
    const accepted = await akmProposalAccept({ stashDir: stash, id: MID_ID });
    expect(accepted.proposal.status).toBe("accepted");
    expect(fs.existsSync(path.join(stash, "memories/mid.md"))).toBe(false);
    const stored = rawMetadata(MID_ID);
    expect(JSON.stringify(stored)).not.toContain("assetPath");
    expect(JSON.stringify(stored)).not.toContain('"dirs"');
    const archive = stored.retiredArchive as { retired: Array<{ ref: string; handle: string }> };
    expect(archive.retired).toHaveLength(1);
    expect(archive.retired[0]?.ref).toBe("work//memories/mid");
    expect(archive.retired[0]?.handle).toMatch(/-memories-mid$/); // a concept id, not `work-memories-mid` (N11)
  });

  test("a dry run counts them with the others, and apply rewrites them", () => {
    expect(inspectProposalRecordsMigration().proposalRecords.changed).toBe(5);
    const result = applyProposalRecordsMigration();
    expect(result.proposalRecords).toMatchObject({ changed: 5, applied: 5 });
    expect(rawMetadata(RETIRED_ID).retiredArchive).toEqual({
      retired: [{ ref: "work//memories/old-note", handle: ARCHIVE }],
    });
    expect(rawMetadata(MID_ID).retireAcceptIntent).toEqual({ backupContent: OLD });
    expect(inspectProposalRecordsMigration().proposalRecords.changed).toBe(0);
  });

  test("renaming the bundle renames the ref each retirement holds", async () => {
    const { renameProposalsBundleRef } = await import("../../../src/storage/repositories/proposals-repository");
    applyProposalRecordsMigration();
    const db = openStateDatabase(getStateDbPath());
    try {
      renameProposalsBundleRef(db, "work", "team");
    } finally {
      db.close();
    }
    expect(rawMetadata(RETIRED_ID).retiredArchive).toEqual({
      retired: [{ ref: "team//memories/old-note", handle: ARCHIVE }],
    });
  });
});

describe("archived proposals recorded without a change envelope", () => {
  function setArchived(status: "accepted" | "rejected", ref: string, content: string, metadata = {}): void {
    const db = openStateDatabase(getStateDbPath());
    try {
      db.prepare("UPDATE proposals SET ref = ?, status = ?, content = ?, metadata_json = ? WHERE id = ?").run(
        ref,
        status,
        content,
        JSON.stringify(metadata),
        DONE_ID,
      );
    } finally {
      db.close();
    }
  }

  for (const status of ["accepted", "rejected"] as const) {
    test(`show and diff read the original body of an archived ${status} proposal`, async () => {
      setArchived(status, "work//knowledge/archived", NOTE);
      fs.mkdirSync(path.join(stash, "knowledge"), { recursive: true });
      fs.writeFileSync(path.join(stash, "knowledge/archived.md"), NOTE.replace("Body.", "Current body."));

      const show = await runCliCapture(["proposal", "show", DONE_ID, "--format=json", "--detail=full"]);
      const diff = await runCliCapture(["proposal", "diff", DONE_ID, "--format=json", "--detail=full"]);
      expect(show.code).toBe(0);
      expect(JSON.parse(show.stdout).proposal).toMatchObject({ status, payload: { content: NOTE } });
      expect(diff.code).toBe(0);
      const result = JSON.parse(diff.stdout);
      expect(result).toMatchObject({ id: DONE_ID, isNew: false });
      expect(result.unified).toContain("-Current body.");
      expect(result.unified).toContain("+Body.");
      expect(rawMetadata(DONE_ID)).toEqual({});
      expect(() => proposalBodyHash(getProposal(stash, DONE_ID))).toThrow("Proposal primary change has no content.");
    });
  }

  test("an archived proposal with a backup is new relative to a missing live asset", async () => {
    setArchived("accepted", "work//knowledge/archived", NOTE, { backupContent: "Previous body.\n" });
    const diff = await runCliCapture(["proposal", "diff", DONE_ID, "--format=json", "--detail=full"]);
    expect(diff.code).toBe(0);
    const result = JSON.parse(diff.stdout);
    expect(result).toMatchObject({ id: DONE_ID, isNew: true });
    expect(result.unified).toContain("+Body.");
    expect(result.unified).not.toContain("Previous body.");
  });

  test("workspace detail redacts a sensitive ref without a recorded change", () => {
    const content = "PRIVATE_VALUE=synthetic-private-value\n";
    setArchived("rejected", "work//env/archived", content);
    const detail = getWorkspaceProposal({ id: DONE_ID });
    expect(detail.diffError).toBeNull();
    expect(detail.diff).toMatchObject({ redacted: true, before: null, after: null });
    expect(JSON.stringify(detail)).not.toContain("synthetic-private-value");
  });
  test("workspace detail keeps sensitive colon-ref history readable without exposing its body", () => {
    setArchived("rejected", "work//secret:archived", "synthetic-private-value", {
      proposedTarget: { source: "work" },
    });
    const detail = getWorkspaceProposal({ id: DONE_ID });
    expect(detail.proposal.ref).toBe("work//secret:archived");
    expect(detail.diff).toBeNull();
    expect(detail.diffError).toContain("predates concept IDs");
    expect(JSON.stringify(detail)).not.toContain("synthetic-private-value");
  });

  for (const [ref, liveFile] of [
    ["work//env/archived", "env/archived.env"],
    ["work//secret:archived", "secrets/archived"],
    ["work//projects/openpalm/secrets/deploy-key", "projects/openpalm/secrets/deploy-key"],
    ["work//projects/openpalm/env/prod", "projects/openpalm/env/prod.env"],
    ["work//projects/openpalm/env/prod.env", "projects/openpalm/env/prod.env"],
  ] as const) {
    test(`CLI show and diff refuse to expose sensitive bytes for ${ref}`, async () => {
      setArchived("accepted", ref, "---\nsynthetic-proposed-value: [\n---\n", {
        backupContent: "synthetic-backup-value",
        ...(ref.includes(":") ? { proposedTarget: { source: "work" } } : {}),
      });
      const db = openStateDatabase(getStateDbPath());
      try {
        db.prepare("UPDATE proposals SET frontmatter_json = ? WHERE id = ?").run(
          JSON.stringify({ description: "synthetic-frontmatter-value" }),
          DONE_ID,
        );
      } finally {
        db.close();
      }
      const livePath = path.join(stash, liveFile);
      fs.mkdirSync(path.dirname(livePath), { recursive: true });
      fs.writeFileSync(livePath, "PRIVATE_VALUE=synthetic-live-value\n");

      const detail = getWorkspaceProposal({ id: DONE_ID });
      expect(detail.proposal.payload.frontmatter).toBeNull();
      expect(JSON.stringify(detail)).not.toMatch(/synthetic-(proposed|backup|frontmatter|live)-value/);

      expect(detail.validation).toBeNull();

      const listed = await runCliCapture(["proposal", "list", "--status=accepted", "--detail=full", "--format=json"]);
      expect(listed.code).toBe(0);
      expect(JSON.parse(listed.stdout).proposals).toContainEqual(
        expect.objectContaining({ id: DONE_ID, ref, status: "accepted" }),
      );
      expect(listed.stdout + listed.stderr).not.toMatch(/synthetic-(proposed|backup|frontmatter|live)-value/);

      for (const format of ["json", "text"]) {
        for (const verb of ["show", "diff"]) {
          const { code, stdout, stderr } = await runCliCapture([
            "proposal",
            verb,
            DONE_ID,
            "--detail=full",
            `--format=${format}`,
          ]);
          expect(code).not.toBe(0);
          expect(stdout + stderr).toContain("Env and secret values");
          expect(stdout + stderr).not.toMatch(/synthetic-(proposed|backup|frontmatter|live)-value/);
        }
      }
    });
  }

  test("a colon ref with a proposed target still cannot produce a diff", async () => {
    setArchived("accepted", "work//knowledge:archived", NOTE, { proposedTarget: { source: "work" } });
    const show = await runCliCapture(["proposal", "show", DONE_ID, "--format=json", "--detail=full"]);
    expect(show.code).toBe(0);
    expect(JSON.parse(show.stdout).proposal.payload.content).toBe(NOTE);
    const diff = await runCliCapture(["proposal", "diff", DONE_ID]);
    expect(diff.code).not.toBe(0);
    expect(diff.stdout + diff.stderr).toContain("predates concept IDs");
  });
});
