// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { nameTitle, plural, shortDate } from "./format.ts";

/** What Desktop calls the frontmatter keys akm knows. */
const names: Record<string, string> = {
  title: "Title",
  description: "Description",
  tags: "Tags",
  project: "Project",
  updated: "Updated",
  aliases: "Other names",
  searchHints: "Extra search words",
  xrefs: "Related assets",
  supersededBy: "Replaced by",
  contradictedBy: "Contradicted by",
  beliefState: "Status",
  when_to_use: "When to use",
  category: "Category",
  name: "Name",
  type: "Type",
  model: "Model",
  steps: "Steps",
  params: "Parameters",
  source: "Source",
  observed: "Observed",
  expires: "Expires",
  subjective: "Opinion",
  // akm's record of an accepted suggested change: who wrote the text, and who checked it.
  generated: "Written by",
  verified: "Checked by",
  provenance: "Written from",
  derivedFrom: "Made from",
  sources: "Sources",
  sourceUrl: "Source address",
  captureMode: "Saved during",
  quality: "Quality",
  inferenceProcessed: "Facts taken from it",
  salience: "Importance",
  salienceInputs: "Importance is based on",
};

/** The plain name of a property. A key without one is its own words: "deployTarget" is "Deploy target". */
export function propertyName(key: string): string {
  if (Object.hasOwn(names, key)) return names[key];
  const words = key
    .replace(/([a-z\d])([A-Z])/g, (_, end, start) => `${end} ${start.toLowerCase()}`)
    .replace(/[-_]+/g, " ");
  return words[0].toUpperCase() + words.slice(1);
}

/** An asset by the name in its ref: "memories/admin-endpoint.derived" is "Admin endpoint (derived)". */
export const refTitle = (ref: string): string => nameTitle(ref.replace(/\.derived$/, " (derived)"));

/** The keys whose values are refs of other assets. */
export const REF_KEYS = new Set(["xrefs", "refs", "supersededBy", "contradictedBy", "derivedFrom"]);

/** The agent sessions a text was written from: their ids say nothing to a person, so they are counted. */
export const sessions = (value: unknown): number =>
  Array.isArray(value) && value.length && value.every((item) => /^session:/.test(String(item))) ? value.length : 0;

/** A value that no single field can hold, in short: `{by, at}`, as akm records who did something, is "sam, Nov 2". */
export function propertySummary(value: unknown): string {
  const items = Array.isArray(value) ? value : [value];
  if (items.length !== 1) return plural(items.length, "item");
  const [item] = items;
  if (item === null || typeof item !== "object" || typeof item.by !== "string")
    return Array.isArray(value) ? "1 item" : "Set";
  const by = item.by.replace(/^human:/, "");
  return item.at ? `${by}, ${shortDate(String(item.at))}` : by;
}
