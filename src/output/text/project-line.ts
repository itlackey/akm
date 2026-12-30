// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ScopeFilters } from "../../core/asset/index-document";
import type { ProjectView } from "../../core/projects";

/** `text` opened by the project line when a project applied: `Project akm (~/code/akm): prefer project=akm`. */
export function withProjectLine(text: string, view: ProjectView | undefined): string {
  return view ? `${formatProjectLine(view)}\n${text}` : text;
}

function formatProjectLine(view: ProjectView): string {
  const parts = [
    view.from !== undefined ? `from ${[view.from].flat().join(",") || "no enabled bundles"}` : "",
    view.include ? `include ${scopeText(view.include)}` : "",
    view.filters ? `filter ${scopeText(view.filters)}` : "",
    view.prefer ? `prefer ${scopeText(view.prefer)}` : "",
  ].filter(Boolean);
  return `Project ${view.name}${view.path ? ` (${view.path})` : ""}${parts.length > 0 ? `: ${parts.join("; ")}` : ""}`;
}

function scopeText(scope: ScopeFilters): string {
  return Object.entries(scope)
    .map(
      ([key, value]) =>
        `${key}=${[value ?? []]
          .flat()
          .map((v) => v || '""')
          .join(",")}`,
    )
    .join(" ");
}
