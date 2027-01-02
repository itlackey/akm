// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { GetResult } from "./client";
import { fieldText, type SettingsConfig, type SettingsField } from "./settings-presenter.ts";

/** What akm says a setting takes. */
export type Setting = GetResult<"/config/settings">[number];
/** A setting on the page, with its saved value as its control shows it. */
export interface Row {
  setting: Setting;
  text: string;
  source: string | null;
  /** Why its value is not shown, or cannot be changed here. */
  state: "hidden" | "fixed" | null;
}

/** What has a page of its own in Settings, or in Projects. */
const ELSEWHERE = /^(bundles|connections|projects)\./;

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

/** The value as its control shows it; a list reads back as the same list. */
export function textOf(value: unknown, kind: Setting["kind"]) {
  const json = JSON.stringify(value);
  const list = kind === "list" ? fieldText(value, "list") : "";
  if (list && JSON.stringify(listItems(list)) === json) return list;
  return value !== null && typeof value === "object" && json !== "[]" ? json : kind === "list" ? "" : String(value);
}

/** What the config sets: not akm's defaults, what has a page of its own, or a section with nothing in it. */
export function heldSettings(config: SettingsConfig, known: ReadonlyMap<string, Setting>): Row[] {
  const rows = config.entries.flatMap(({ path, value, source, hidden }): Row | [] => {
    const setting = known.get(path);
    if (
      source === "default" ||
      path === "configVersion" ||
      ELSEWHERE.test(path) ||
      (!setting && JSON.stringify(value) === "{}")
    )
      return [];
    return {
      setting: setting ?? { key: path, kind: "text" },
      text: hidden ? "" : textOf(value, setting?.kind ?? "text"),
      source,
      state: !setting ? "fixed" : hidden ? "hidden" : null,
    };
  });
  // By key, with the harnesses last: each of them is several rows.
  const order = ({ setting: { key } }: Row) => `${Number(key.startsWith("harnesses."))}${key.toLowerCase()}`;
  return rows.sort((a, b) => (order(a) < order(b) ? -1 : 1));
}

/** The control for a setting: a list to choose from where there is one, and a place to type in everywhere else. */
export function fieldFor(
  { setting, state, text }: Row,
  value: string,
  names: Record<NonNullable<Setting["names"]>, string[]>,
): SettingsField {
  const { key, kind } = setting;
  const hint = state === "fixed" ? "Change this one in config.json." : setting.description;
  const field = {
    key,
    label: "Value",
    ...(hint ? { hint } : {}),
    ...(state === "hidden" ? { placeholder: "Hidden. Type a new value to replace it." } : {}),
  };
  const choices =
    kind === "boolean" ? ["true", "false"] : (setting.choices ?? (setting.names ? names[setting.names] : undefined));
  if (setting.lines || (kind === "text" && text.includes("\n"))) return { ...field, kind: "lines" };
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

/** What is typed, as `akm config set` takes it. */
export const draftChange = ({ kind }: Setting, text: string): string =>
  kind === "list" ? JSON.stringify(listItems(text)) : kind === "text" ? text : text.trim();
