// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** What one asset links to and what links to it, as the index holds it. */

import { isValueBearingType } from "../core/asset/asset-placement";
import { heldAssetRef } from "../core/asset/asset-ref";
import { lookupAsset, qualifyRef } from "../core/assets/read";
import { assetNotFound, UsageError } from "../core/errors";
import { readUsableIndex } from "../indexer/index-readiness";
import { findEntryIdByRef, getEntryById } from "../storage/repositories/index-entries-repository";
import { indexedTitle } from "../storage/repositories/index-fts-repository";
import { readEntryLinks } from "../storage/repositories/index-links-repository";

/** Assets listed for one kind of link; `total` still counts them all. */
const PER_KIND = 100;

type Direction = "incoming" | "outgoing" | "unresolved";
type Linked = { ref: string; title?: string; type?: string };

/** Grouped by direction and kind, the kinds in the order they are found. */
export async function links(input: { ref: string }) {
  const ref = (input.ref ?? "").trim();
  if (!ref) throw new UsageError("An asset ref is required.", "MISSING_REQUIRED_ARGUMENT");
  const self = lookupAsset(ref, undefined, { asIndexed: true })?.ref;
  if (self === undefined) throw assetNotFound(qualifyRef(ref));
  const unavailable = { available: false, links: [] };
  return readUsableIndex((db) => {
    const entryOf = (target: string) => {
      const id = findEntryIdByRef(db, target);
      return id === undefined ? undefined : getEntryById(db, id)?.entry;
    };
    const own = entryOf(self);
    if (!own || isValueBearingType(own.type)) return unavailable;
    const groups: Array<{ direction: Direction; kind: string; total: number; assets: Linked[] }> = [];
    const add = (direction: Direction, kind: string, asset: () => Linked) => {
      let group = groups.find((found) => found.direction === direction && found.kind === kind);
      if (!group) {
        group = { direction, kind, total: 0, assets: [] };
        groups.push(group);
      }
      group.total++;
      if (group.assets.length < PER_KIND) group.assets.push(asset());
    };
    const held = readEntryLinks(db, self);
    for (const direction of ["incoming", "outgoing"] as const) {
      for (const { kind, bundleId, conceptId, type, raw } of held[direction]) {
        if (bundleId === undefined || conceptId === undefined) {
          add("unresolved", kind, () => ({ ref: raw ?? "" }));
          continue;
        }
        add(direction, kind, () => {
          const target = heldAssetRef(bundleId, conceptId);
          const entry = entryOf(target);
          const title = entry && indexedTitle(db, target, entry);
          return { ref: target, ...(type ? { type } : {}), ...(title ? { title } : {}) };
        });
      }
    }
    return { available: true, links: groups };
  }, unavailable);
}
