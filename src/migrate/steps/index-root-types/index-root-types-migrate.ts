// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `indexRootTypes` step: an akm that typed a file at a bundle's root by the name of the bundle's own folder
 * (a bundle checked out at `bundles/agents`) left index rows that the next incremental `akm index` keeps,
 * because the files did not change. This step finds such a root file whose row is not what the adapter gives it
 * now, and rebuilds the index once. FLOOR(0.11.0).
 */

import fs from "node:fs";
import path from "node:path";
import { classifyAkmPath } from "../../../core/adapter/adapters/akm-adapter";
import { detectAdapterId } from "../../../core/adapter/detect-adapter";
import { assetBundleOf } from "../../../core/assets/bundle";
import { recognizeContent } from "../../../core/assets/type";
import { resolveStashDir, safeRealpath } from "../../../core/common";
import { loadConfig } from "../../../core/config/config";
import { buildIndex } from "../../../indexer/index-build";
import { readUsableIndex } from "../../../indexer/index-readiness";
import { getEntriesByDir } from "../../../storage/repositories/index-entries-repository";
import { type BundleRoot, bundleRoots } from "../../bundle-roots";

export interface IndexRootTypesStatus {
  schemaVersion: 1;
  status: "current" | "ready";
  indexRootTypes: { changed: number; bundles: string[]; message: string };
}

/** Whether an akm that typed root files by the folder name typed `name` differently from the adapter now. */
function typedByFolder(folder: string, name: string): boolean {
  return classifyAkmPath(path.posix.join(folder, name))?.match.type !== classifyAkmPath(name)?.match.type;
}

function rootFilesNamedByFolder(root: BundleRoot): string[] {
  const folder = path.basename(root.root);
  return fs
    .readdirSync(root.root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && typedByFolder(folder, entry.name))
    .map((entry) => entry.name);
}

/** Read-only: the root files of akm bundles whose index row is not what the adapter gives them. */
export function inspectIndexRootTypes(): IndexRootTypesStatus {
  const wrong = new Map<string, number>();
  const all = bundleRoots(loadConfig());
  const candidates = all.filter(
    (root) => (root.adapter ?? detectAdapterId(root.root)) === "akm" && rootFilesNamedByFolder(root).length > 0,
  );
  if (candidates.length > 0) {
    const roots = all.map((other) => safeRealpath(other.root));
    readUsableIndex((db) => {
      for (const root of candidates) {
        const folder = path.basename(root.root);
        const mine = safeRealpath(root.root);
        const isRootFile = (key: string) => !key.includes("/") && typedByFolder(folder, key);
        // The files the indexer gives a row: its listing keeps one file per concept.
        const expected = new Map<string, string>();
        const held = assetBundleOf({
          name: root.bundleId,
          path: root.root,
          ...(root.adapter ? { adapterId: root.adapter } : {}),
        });
        for (const { entry } of held.list().assets) {
          if (!isRootFile(entry.key)) continue;
          const recognized = recognizeContent(root.bundleId, entry.key, entry.content());
          if (recognized && !recognized.dropped)
            expected.set(safeRealpath(path.join(root.root, entry.key)), recognized.type);
        }
        const stored = new Map<string, string>();
        for (const row of getEntriesByDir(db, mine)) {
          if (
            row.bundleId === root.bundleId &&
            path.dirname(row.filePath) === mine &&
            isRootFile(path.basename(row.filePath))
          ) {
            stored.set(row.filePath, row.entry.type);
          }
        }
        // Where another bundle's root contains this one, the bundle the indexer reads first indexes the directory, so a
        // file with no row under this bundle may belong to the other.
        const nested = roots.some((other) => {
          const relative = path.relative(other, mine);
          return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
        });
        if (nested) for (const file of expected.keys()) if (!stored.has(file)) expected.delete(file);
        const disagree = [...new Set([...expected.keys(), ...stored.keys()])].filter(
          (file) => expected.get(file) !== stored.get(file),
        );
        if (disagree.length > 0) wrong.set(root.bundleId, disagree.length);
      }
    }, undefined);
  }
  const changed = [...wrong.values()].reduce((sum, n) => sum + n, 0);
  const bundles = [...wrong.keys()];
  return {
    schemaVersion: 1,
    status: changed > 0 ? "ready" : "current",
    indexRootTypes: { changed, bundles, message: `index: ${changed} root file(s) in ${bundles.join(", ")} to re-file` },
  };
}

/** Rebuild the index once when {@link inspectIndexRootTypes} finds a root file filed by an older akm. */
export async function applyIndexRootTypes(): Promise<IndexRootTypesStatus> {
  if (inspectIndexRootTypes().status === "ready") await buildIndex({ stashDir: resolveStashDir(), full: true });
  return inspectIndexRootTypes();
}
