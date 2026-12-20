// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { GetResult } from "./client";

export type SettingsBundleResponse = GetResult<"/bundles">;
export type SettingsBundle = SettingsBundleResponse["bundles"][number];
export type SettingsIndex = SettingsBundleResponse["index"];
export type SettingsConfig = GetResult<"/config">;
export type FieldKind = "text" | "number" | "url" | "boolean" | "list" | "select";
export interface SettingsField {
  key: string;
  label: string;
  kind?: FieldKind;
  options?: Array<[string, string]>;
  disabledOptions?: string[];
  hint?: string;
  placeholder?: string;
}
export interface SettingsGroup {
  id: string;
  title: string;
  description: string;
  fields: SettingsField[];
}
export function valueAt(config: Record<string, unknown>, key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (value, part) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>)[part]
          : undefined,
      config,
    );
}
export function fieldText(value: unknown, kind: FieldKind = "text"): string {
  return value == null ? "" : kind === "list" ? (Array.isArray(value) ? value.join(", ") : "") : String(value);
}
export function provenance(source: string | null | undefined): string {
  return source === "default"
    ? "Default"
    : source === "file"
      ? "Set in config.json"
      : source?.startsWith("extends:")
        ? `Inherited from ${source.slice(8)}`
        : source === null
          ? "Source not recorded"
          : (source ?? "Not set yet");
}
export function configurationChanges(
  fields: SettingsField[],
  initial: Record<string, string>,
  values: Record<string, string>,
) {
  const set: Record<string, string> = {},
    unset: string[] = [];
  for (const field of fields) {
    const value = (values[field.key] ?? initial[field.key] ?? "").trim();
    if (value === initial[field.key]) continue;
    if (!value && field.kind !== "boolean") unset.push(field.key);
    else
      set[field.key] =
        field.kind === "list"
          ? JSON.stringify(
              value
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean),
            )
          : value;
  }
  return { set, unset };
}
