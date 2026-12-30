// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** What one asset links to and what links to it: the links akm keeps in the index, and the ones written in the text. */

import path from "node:path";
import { akmShowUnified } from "../commands/read/show";
import { isValueBearingType } from "../core/asset/asset-placement";
import { heldAssetRef } from "../core/asset/asset-ref";
import { markdownLinkTargets, wikiLinkTargets } from "../core/asset/markdown-link-targets";
import { protectedTypeOf } from "../core/assets/files";
import { type Asset, listAssets, listIndexedMarkdown } from "../core/assets/read";
import { UsageError } from "../core/errors";
import { readUsableIndex } from "../indexer/index-readiness";
import { findEntryIdByRef, getEntryById } from "../storage/repositories/index-entries-repository";
import { indexedTitle } from "../storage/repositories/index-fts-repository";
import { readEntryLinks } from "../storage/repositories/index-links-repository";
import { durableRefForPath } from "./readers";

/** Assets listed for one kind of link; `total` still counts them all. */
const PER_KIND = 100;

/** A document's relative inline links to other Markdown files, in the order written: the link as it stands, and its parts. */
export function relativeLinks(content: string): Array<{ raw: string; file: string; fragment?: string }> {
  return markdownLinkTargets(content, false).flatMap((raw) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) return [];
    const [file, fragment] = raw.split("#", 2);
    if (!file?.toLowerCase().endsWith(".md") || file.startsWith("/")) return [];
    try {
      return [{ raw, file: decodeURIComponent(file), ...(fragment ? { fragment } : {}) }];
    } catch {
      return [];
    }
  });
}

/** A Markdown asset, and not an env or secret file. */
const isDocument = ({ entry }: Asset) =>
  entry.key.toLowerCase().endsWith(".md") && protectedTypeOf(entry.key) === undefined;

/** The Markdown assets of a bundle; never an env or secret file. */
export const markdownDocuments = (bundle: string) => listAssets({ bundle }).filter(isDocument);

/**
 * The refs the text of `ref` links to and the refs whose text links to it, as a reader can follow them: a relative link
 * within the bundle, or a `[[ref]]`. The index keeps no link destinations of a plain Markdown bundle, so this reads the
 * indexed documents of every enabled bundle.
 */
function textLinks(ref: string): { outgoing: string[]; incoming: string[] } {
  const documents = listIndexedMarkdown().filter(isDocument);
  const textOf = ({ entry }: Asset) => {
    try {
      return entry.content();
    } catch {
      return ""; // Deleted since it was indexed.
    }
  };
  const self = documents.find((document) => document.ref === ref);
  if (!self) return { outgoing: [], incoming: [] };
  const place = (bundle: string, key: string) => `${bundle} ${key}`;
  const refAt = new Map(documents.map((document) => [place(document.bundle, document.entry.key), document.ref]));
  const targets = (document: Asset) => {
    const { bundle, entry } = document;
    const text = textOf(document);
    return [
      ...relativeLinks(text).flatMap(
        ({ file }) => refAt.get(place(bundle, path.posix.join(path.posix.dirname(entry.key), file))) ?? [],
      ),
      ...wikiLinkTargets(text).map((raw) => {
        const target = raw.split("#", 1)[0]!;
        return target.includes("//") ? target : heldAssetRef(bundle, target);
      }),
    ];
  };
  // Parsing is what costs. A text that links here has this asset's name in it, unless it is percent-encoded.
  const names = [path.posix.basename(self.entry.key), self.conceptId];
  const mayLink = (text: string) => names.some((name) => text.includes(name)) || /%[0-9a-f]{2}[^\s)]*\.md/i.test(text);
  return {
    outgoing: targets(self),
    incoming: documents.flatMap((document) =>
      mayLink(textOf(document)) && targets(document).includes(ref) ? [document.ref] : [],
    ),
  };
}

type Direction = "incoming" | "outgoing" | "unresolved";

/** Grouped by direction and kind, the kinds in the order they are found. */
export async function links(input: { ref: string }) {
  const ref = (input.ref ?? "").trim();
  if (!ref) throw new UsageError("An asset ref is required.", "MISSING_REQUIRED_ARGUMENT");
  const shown = await akmShowUnified({ ref, readOnly: true });
  const self = shown.path ? durableRefForPath(shown.path) : null;
  const unavailable = { available: false, links: [] };
  // An env or secret file is never read for links.
  if (!self || isValueBearingType(shown.type)) return unavailable;
  const written = textLinks(self);
  return readUsableIndex((db) => {
    const groups: Array<{
      direction: Direction;
      kind: string;
      total: number;
      assets: Array<{ ref: string; title?: string; type?: string }>;
    }> = [];
    const add = (direction: Direction, kind: string, asset: { ref: string; title?: string; type?: string }) => {
      let group = groups.find((found) => found.direction === direction && found.kind === kind);
      if (!group) {
        group = { direction, kind, total: 0, assets: [] };
        groups.push(group);
      }
      group.total++;
      if (group.assets.length < PER_KIND) group.assets.push(asset);
    };
    const indexed = (target: string) => {
      const id = findEntryIdByRef(db, target);
      const entry = id === undefined ? undefined : getEntryById(db, id)?.entry;
      const title = entry && indexedTitle(db, target, entry);
      return entry && { ref: target, type: entry.type, ...(title ? { title } : {}) };
    };
    const declared = readEntryLinks(db, self);
    for (const direction of ["incoming", "outgoing"] as const) {
      const known = new Set([self]);
      for (const { kind, bundleId, conceptId, raw } of declared[direction]) {
        const target = bundleId && conceptId ? heldAssetRef(bundleId, conceptId) : undefined;
        if (target) known.add(target);
        const asset = target && indexed(target);
        if (asset) add(direction, kind, asset);
        else add("unresolved", kind, { ref: raw ?? "" });
      }
      // A link in the text that the index also holds is one link.
      for (const target of new Set(written[direction])) {
        const asset = known.has(target) ? undefined : indexed(target);
        if (asset) add(direction, "links_to", asset);
      }
    }
    return { available: true, links: groups };
  }, unavailable);
}
