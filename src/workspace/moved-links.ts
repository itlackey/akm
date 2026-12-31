// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Links to assets that were renamed or moved on disk: which assets of a bundle still link to the old place, with the
 * new ref, and the rewrite of exactly those links. A ref is `akm lint`'s `missing-ref` pass: the list is its findings
 * that carry a new ref, the rewrite is its `fixMovedRefs` fix, so they never disagree with the CLI. A relative link in
 * the text (`[restore](restore.md)`) names a file and not a ref, which lint does not check, so it is found here.
 */

import path from "node:path";
import { akmLint } from "../commands/lint";
import { heldAssetRef } from "../core/asset/asset-ref";
import { readMarkdown, relativeFileLinks } from "../core/asset/markdown-document";
import { indexFiles, protectedTypeOf } from "../core/assets/files";
import { adapterWrites } from "../core/assets/gate";
import { listAssets } from "../core/assets/read";
import { conceptIdAtFile, fileOfRef, writeAssets } from "../core/assets/write";
import { type AkmConfig, loadConfig } from "../core/config/config";
import { UsageError } from "../core/errors";
import { rewriteOutsideFences } from "../core/lint/moved-refs";
import { resolveBundleWriteTarget } from "../core/mutation-target";
import { inspectWriteTarget } from "../core/write-source";
import { resolveSourceEntries } from "../indexer/search/search-source";
import { readRecordedMoves } from "../storage/events";
import { interactive } from "./lease";

/** The akm bundles the sweep covers: lint reads other adapters' bundles through their own validators. */
function akmBundles(config: AkmConfig, bundle?: string) {
  return resolveSourceEntries(undefined, config).flatMap((source) => {
    const { bundleId: name, path: root, registryId, unresolved, writable } = source;
    if (!registryId || root === undefined || unresolved || (bundle !== undefined && name !== bundle)) return [];
    return adapterWrites(name, "knowledge") ? [{ name, root, writable }] : [];
  });
}

/**
 * The documents of a bundle with relative links that broke when a file moved: each link as written, the asset it meant
 * and the link that reaches it now. A link is read from the folder its document is in, and from the folders the
 * document was in before: moving a document breaks the links it holds the same way.
 */
function movedTextLinks(bundle: string, root: string) {
  const now = new Map<string, string>();
  const before = new Map<string, string[]>();
  for (const { ref, metadata } of readRecordedMoves()) {
    const from = metadata?.from;
    if (typeof from !== "string" || ref === undefined || ref === from) continue;
    now.set(from, ref);
    before.set(ref, [...(before.get(ref) ?? []), from]);
  }
  if (now.size === 0) return [];
  // Never an env or secret file.
  const documents = listAssets({ bundle }).filter(
    ({ entry }) => entry.key.toLowerCase().endsWith(".md") && protectedTypeOf(entry.key) === undefined,
  );
  const fileOf = new Map(documents.map((document) => [document.ref, document.entry.key]));
  const files = new Set(fileOf.values());
  const targetOf = (file: string) => {
    const conceptId = conceptIdAtFile(bundle, path.join(root, file));
    const ref = conceptId === undefined ? undefined : heldAssetRef(bundle, conceptId);
    return ref === undefined || files.has(file) ? ref : now.get(ref);
  };
  return documents.flatMap((document) => {
    const folder = path.posix.dirname(document.entry.key);
    const folders = (before.get(document.ref) ?? []).flatMap((old) => {
      const file = fileOfRef(bundle, old);
      return file === undefined ? [] : [path.posix.dirname(path.relative(root, file).split(path.sep).join("/"))];
    });
    const links = relativeFileLinks(readMarkdown(document.entry.content()).links).flatMap(({ raw, file, fragment }) => {
      if (files.has(path.posix.join(folder, file))) return [];
      for (const place of [folder, ...folders]) {
        const to = targetOf(path.posix.join(place, file));
        const target = to && fileOf.get(to);
        if (to && target)
          return [
            { raw, to, spelled: encodeURI(path.posix.relative(folder, target)) + (fragment ? `#${fragment}` : "") },
          ];
      }
      return [];
    });
    return links.length > 0 ? [{ document, links }] : [];
  });
}

/** Per bundle, the links that name an old ref of an asset that moved: where, what is written, and where it points now. */
export async function movedLinks(input: { bundle?: string } = {}) {
  const config = loadConfig();
  const bundles = [];
  for (const { name, root, writable } of akmBundles(config, input.bundle || undefined)) {
    const found = await akmLint({ dir: root, rule: "missing-ref", config });
    bundles.push({
      bundle: name,
      writable: writable === true,
      writeBlocker: inspectWriteTarget(config, name).blocker,
      links: [
        ...found.flagged.flatMap((issue) =>
          issue.movedFrom !== undefined && issue.movedTo !== undefined
            ? [{ ref: issue.ref ?? issue.file, file: issue.file, from: issue.movedFrom, to: issue.movedTo }]
            : [],
        ),
        ...movedTextLinks(name, root).flatMap(({ document, links }) =>
          links.map(({ raw, to }) => ({ ref: document.conceptId, file: document.entry.key, from: raw, to })),
        ),
      ],
    });
  }
  return { bundles, total: bundles.reduce((sum, bundle) => sum + bundle.links.length, 0) };
}

/** Rewrite the links to moved refs in one bundle, and nothing else. A read-only bundle is refused. */
export async function updateMovedLinks(input: { bundle: string }) {
  const config = loadConfig();
  const name = typeof input.bundle === "string" ? input.bundle.trim() : "";
  const found = akmBundles(config, name || undefined)[0];
  if (!name || !found) throw new UsageError(`"${name}" is not a bundle of akm assets.`, "INVALID_FLAG_VALUE");
  return interactive("ui-moved-links", async () => {
    const result = await akmLint({ dir: found.root, fixMovedRefs: true, config });
    const fixed = result.fixed.filter((issue) => issue.movedTo !== undefined);
    let rewritten = fixed.length;
    const changed = fixed.map((issue) => issue.file);
    // Read after lint's own rewrite, which may have changed the same documents.
    for (const { document, links } of movedTextLinks(name, found.root)) {
      const spelled = new Map(links.map((link) => [link.raw, link.spelled]));
      const content = rewriteOutsideFences(document.entry.content(), (line) =>
        line.replace(/(\]\(\s*)([^()\s]+)(?=[\s)])/g, (whole, open: string, raw: string) => {
          const link = spelled.get(raw);
          if (link === undefined) return whole;
          rewritten++;
          return open + link;
        }),
      );
      if (content === document.entry.content()) continue;
      writeAssets(resolveBundleWriteTarget(config, name), { purpose: "ui-moved-links" }, (writer) =>
        writer.update(document.conceptId, content),
      );
      changed.push(document.entry.key);
    }
    const files = [...new Set(changed)];
    await indexFiles(
      name,
      files.map((file) => path.join(found.root, file)),
    );
    return { bundle: name, rewritten, files };
  });
}
