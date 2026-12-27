// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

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
};

/** The plain name of a property. A key of the person's own is shown as they wrote it. */
export const propertyName = (key: string): string => (Object.hasOwn(names, key) ? names[key] : key);
