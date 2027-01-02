// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { GetResult } from "./client";
import { fieldText, type SettingsConfig, type SettingsField } from "./settings-presenter.ts";

/** What akm says a setting takes. */
export type Setting = GetResult<"/config/settings">[number];
/** What was typed and not saved, by key; `null`: to be removed. */
export type Drafts = Record<string, string | null>;
/** A setting on the page, with its saved value as its control shows it. */
export interface Row {
  setting: Setting;
  text: string;
  source: string | null;
  /** Why its value is not shown, or cannot be changed here. */
  state: "hidden" | "fixed" | null;
}

/** The keys that hold things with names of their own. Each has many settings, and but for harnesses a page too. */
export const NAMED = ["harnesses", "bundles", "connections", "projects"];

export const settingId = (key: string) => key.replace(/[^a-zA-Z0-9-]/g, "-");

/** The texts of a list as typed: separated by commas, or a JSON list where one of them has a comma itself. */
export function listItems(text: string): string[] {
  try {
    const items: unknown = JSON.parse(text);
    if (Array.isArray(items)) return items;
  } catch {
    // Not JSON: separated by commas.
  }
  return text.split(",").flatMap((item) => item.trim() || []);
}

/** The value as its control shows it, which reads back as the same value. */
function textOf(value: unknown, kind: Setting["kind"]) {
  const json = JSON.stringify(value);
  const list = kind === "list" ? fieldText(value, "list") : "";
  if (list && JSON.stringify(listItems(list)) === json) return list;
  return value !== null && typeof value === "object" && json !== "[]" ? json : kind === "list" ? "" : String(value);
}

/** What the config holds, leaving out akm's defaults and sections with nothing in them. */
export function heldSettings(config: SettingsConfig, known: ReadonlyMap<string, Setting>): Row[] {
  return config.entries.flatMap(({ path, value, source, hidden }): Row | [] => {
    const setting = known.get(path);
    if (source === "default" || path === "configVersion" || (!setting && JSON.stringify(value) === "{}")) return [];
    return {
      setting: setting ?? { key: path, kind: "text" },
      text: hidden ? "" : textOf(value, setting?.kind ?? "text"),
      source,
      state: !setting ? "fixed" : hidden ? "hidden" : null,
    };
  });
}

/** The control for a setting: a list to choose from where there is one, and a place to type in everywhere else. */
export function fieldFor(
  { setting, state }: Row,
  value: string,
  names: Record<NonNullable<Setting["names"]>, string[]>,
): SettingsField {
  const { key, kind } = setting;
  const hint = state === "fixed" ? "Change this one in config.json." : setting.description;
  const field = {
    key,
    label: key,
    ...(hint ? { hint } : {}),
    ...(state === "hidden" ? { placeholder: "Hidden. Type a new value to replace it." } : {}),
  };
  const choices =
    kind === "boolean" ? ["true", "false"] : (setting.choices ?? (setting.names ? names[setting.names] : undefined));
  if (!choices || kind === "list") return { ...field, kind: kind === "boolean" || kind === "choice" ? "text" : kind };
  const gone = value !== "" && !choices.includes(value);
  return {
    ...field,
    kind: "select",
    ...(gone ? { problem: `“${value}” does not exist. Choose another.`, disabledOptions: [value] } : {}),
    options: [
      ...(value === "" ? [["", "Choose…"] as [string, string]] : []),
      ...(gone ? [value] : []).concat(choices).map((choice) => [choice, choice] as [string, string]),
    ],
  };
}

/** What a save sends: each value as `akm config set` takes it. */
export function draftChanges(
  drafts: Drafts,
  known: ReadonlyMap<string, Setting>,
): { set: Record<string, string>; unset: string[] } {
  const set: Record<string, string> = {},
    unset: string[] = [];
  for (const [key, draft] of Object.entries(drafts)) {
    if (draft === null) unset.push(key);
    else set[key] = known.get(key)?.kind === "list" ? JSON.stringify(listItems(draft)) : draft.trim();
  }
  return { set, unset };
}
