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
import { walkStashFlat } from "../../../core/adapter/directory/walker";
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
  const candidates = bundleRoots(loadConfig()).filter(
    (root) => (root.adapter ?? detectAdapterId(root.root)) === "akm" && rootFilesNamedByFolder(root).length > 0,
  );
  if (candidates.length > 0) {
    readUsableIndex((db) => {
      for (const root of candidates) {
        const folder = path.basename(root.root);
        const rows = new Map(getEntriesByDir(db, safeRealpath(root.root)).map((row) => [row.filePath, row.entry.type]));
        for (const ctx of walkStashFlat(root.root)) {
          if (ctx.ancestorDirs.length !== 0 || !typedByFolder(folder, ctx.fileName)) continue;
          const expected = recognizeContent(root.bundleId, ctx.relPath, ctx.content());
          const wanted = expected && !expected.dropped ? expected.type : undefined;
          if (rows.get(safeRealpath(ctx.absPath)) !== wanted)
            wrong.set(root.bundleId, (wrong.get(root.bundleId) ?? 0) + 1);
        }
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
