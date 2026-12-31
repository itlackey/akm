// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The values each closed route parameter takes (`src/params.ts` matches routes by them). */
export const PARAM_VALUES = {
  // These have a folder each in src/routes/library; the names are what the usage counts hold.
  libraryView: ["search", "asset", "files", "new-sensitive", "compare", "map"],
  // Where Activity's views were before the five tabs; `+page.ts` sends them on.
  activityMoved: ["overview", "improve"],
  projectSub: ["edit", "assets", "asset"],
  settingsSection: ["bundles", "connections", "config", "software"],
} as const;

/**
 * A page's name in the usage counts: its route with each closed parameter replaced by its value
 * (`/settings/[section=settingsSection]` → `settings/bundles`) and every free one (a proposal id, a project name) left out, so a
 * name never holds anything a person chose. The root page is `home`.
 */
export function usagePage(routeId: string | null, params: Record<string, string | undefined>): string {
  const segments = (routeId ?? "").split("/").flatMap((segment) => {
    // A group of routes, `(tabs)`, is not in the address.
    if (/^\(.+\)$/.test(segment)) return [];
    const parameter = /^\[\[?(\w+)(=\w+)?\]\]?$/.exec(segment);
    if (!parameter) return segment ? [segment] : [];
    const value = parameter[2] ? params[parameter[1] as string] : undefined;
    return value ? [value] : [];
  });
  return segments.join("/") || "home";
}

/** Every page name `usagePage` can give: the counts take no other. */
export const USAGE_PAGES: ReadonlySet<string> = new Set([
  "home",
  "setup",
  "review",
  "projects",
  ...PARAM_VALUES.projectSub.map((sub) => `projects/${sub}`),
  "library",
  ...PARAM_VALUES.libraryView.map((view) => `library/${view}`),
  "activity",
  ...["health", "runs", "run", "insights", "replay", "history", ...PARAM_VALUES.activityMoved].map(
    (view) => `activity/${view}`,
  ),
  "settings",
  ...PARAM_VALUES.settingsSection.map((section) => `settings/${section}`),
]);
