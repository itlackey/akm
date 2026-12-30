// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { GetResult } from "./client";
import { usedFor } from "./connections-model.ts";
import { agentLabel } from "./format.ts";

export type SettingsBundleResponse = GetResult<"/bundles">;
export type SettingsBundle = SettingsBundleResponse["bundles"][number];
export type SettingsConfig = GetResult<"/config">;
export type FieldKind = "text" | "number" | "url" | "boolean" | "list" | "select";
export interface SettingsField {
  key: string;
  label: string;
  kind?: FieldKind;
  options?: Array<[string, string]>;
  disabledOptions?: string[];
  hint?: string;
  /** What is wrong with the saved value, said until another is chosen. */
  problem?: string;
  placeholder?: string;
  /** What akm does while the key is not set, where that is not "off": the box is drawn as akm behaves. */
  unset?: string;
}
export interface SettingsGroup {
  id: string;
  title: string;
  /** Only where a setting needs it. */
  description?: string;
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
/** A setting's value as its control shows it. */
export const fieldValue = (config: SettingsConfig, field: SettingsField): string =>
  fieldText(valueAt(config.config, field.key), field.kind) || (field.unset ?? "");
/** Where a value in use comes from, for the table of all settings. */
export function provenance(source: string | null | undefined): string {
  return source?.startsWith("extends:")
    ? `Inherited from ${source.slice(8)}`
    : source === "default"
      ? "akm's default"
      : source === "file"
        ? "config.json"
        : (source ?? "Not recorded");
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

/** The section of Configuration that Bundles, Health, the Map, Replay and an asset link to. */
export const SEMANTIC_SEARCH = "search-settings";
/** The section where the connection of improve runs is chosen, and its address. */
const LEARNING = "learning-settings";
export const learningSettings = `/settings/config?section=${LEARNING}`;

/** Whether search by meaning works: `waiting` until the index holds every asset, `broken` where akm could not add them. */
export function semanticState(index: SettingsBundleResponse["index"]): "off" | "waiting" | "broken" | "ready" {
  // The status is what the last refresh of the index found: turned on since, it still says "disabled".
  const { mode, status } = index.semanticSearch ?? {};
  if (mode === "off") return "off";
  if (status === "blocked" || status === "unavailable" || status === "unknown") return "broken";
  return status === "ready-js" && (index.embeddingCoverage ?? 1) >= 1 ? "ready" : "waiting";
}

/** What keeps `what` from working without semantic search, and where that is changed; null state: not read yet. */
export function semanticGap(
  what: string,
  state: ReturnType<typeof semanticState> | null,
): { text: string; href?: string; action?: string } {
  const settings = `/settings/config?section=${SEMANTIC_SEARCH}`;
  if (state === "off")
    return { text: `${what} needs semantic search.`, href: settings, action: "Set up semantic search" };
  if (state === "broken")
    return { text: `${what} needs semantic search, which is not working.`, href: settings, action: "See why" };
  if (state === "waiting")
    return {
      text: `${what} waits for a refresh of the index.`,
      href: "/settings/bundles",
      action: "Refresh the index",
    };
  // akm groups and compares from eight assets on.
  return { text: state ? `${what} needs at least eight assets.` : `${what} needs semantic search.` };
}

/** The connection of improve runs, then of each part of them that has a setting of its own. */
function connectionFields({ config, connections, defaultConnection, entries }: SettingsConfig) {
  const names = connections.map((connection) => connection.name);
  const agent = valueAt(config, "improve.harness");
  const automatic = agent
    ? agentLabel(String(valueAt(config, `harnesses.${agent}.platform`) ?? agent))
    : defaultConnection;
  const own = entries.map((entry) => entry.path).filter((key) => usedFor(key) && key !== "improve.connection");
  return ["improve.connection", ...own].map((key): SettingsField => {
    const name = fieldText(valueAt(config, key));
    const gone = name !== "" && !names.includes(name);
    const use = usedFor(key);
    const everything = key === "improve.connection";
    return {
      key,
      label: `Connection for ${use.charAt(0).toLowerCase()}${use.slice(1)}`,
      kind: "select",
      hint: everything ? "akm calls it to improve assets, check suggested changes and learn from sessions." : undefined,
      problem: gone
        ? `The connection “${name}” does not exist. ${names.length ? "Choose another." : "Add a connection first."}`
        : undefined,
      disabledOptions: gone ? [name] : [],
      options: [
        ["", everything ? `Automatic${automatic ? ` (${automatic})` : ""}` : "The same as improve runs"],
        ...(gone ? [[name, `${name} (does not exist)`] as [string, string]] : []),
        ...names.map((option) => [option, option] as [string, string]),
      ],
    };
  });
}

/** The settings a person can change without knowing their keys, in the order of the list beside them. */
export function configurationGroups(config: SettingsConfig, listing: SettingsBundleResponse): SettingsGroup[] {
  const names = listing.bundles.map((bundle) => bundle.name);
  const blockers = new Map(listing.bundles.map((bundle) => [bundle.name, bundle.writeBlocker]));
  const closed = names.filter((name) => blockers.get(name) !== null);
  const blocker = blockers.get(String(config.config.defaultWriteTarget ?? ""));
  const target = config.automaticWriteTarget;
  const automatic = !target
    ? "None (create a library first)"
    : target.workingStash
      ? "Automatic (the folder outside your bundles)"
      : `Automatic (${target.name})`;
  const choices = (values: string[]): Array<[string, string]> => [
    ["", "Automatic"],
    ...values.map((value) => [value, value] as [string, string]),
  ];
  return [
    {
      id: "library-settings",
      title: "Library defaults",
      fields: [
        {
          key: "defaultBundle",
          label: "Default bundle",
          kind: "select",
          hint: "akm looks here first when an asset is named without its bundle.",
          options: choices(names),
        },
        {
          key: "defaultWriteTarget",
          label: "Save new content in",
          kind: "select",
          disabledOptions: closed,
          hint: blocker
            ? `akm cannot save in this bundle. ${blocker}`
            : "New assets go here when a command or a project names no bundle.",
          options: [
            ["", automatic],
            ...names.map((name) => [name, closed.includes(name) ? `${name} (read only)` : name] as [string, string]),
          ],
        },
        {
          key: "archiveRetentionDays",
          label: "Archive undecided changes after (days)",
          kind: "number",
          placeholder: "90",
          hint: "0 keeps them until you decide.",
        },
        {
          key: "feedback.requireReason",
          label: "Require a reason for “Not right”",
          kind: "boolean",
          unset: "true",
        },
        {
          key: "search.defaultExcludeTypes",
          label: "Hide these types in search",
          kind: "list",
          placeholder: "memory, script",
          hint: "Separate types with commas. A search for one of these types still finds it.",
        },
      ],
    },
    // Drawn by EmbeddingSettings: the switch and its model are saved together, as akm's setup saves them.
    { id: SEMANTIC_SEARCH, title: "Semantic search", fields: [] },
    { id: LEARNING, title: "Background learning", fields: connectionFields(config) },
    {
      id: "output-settings",
      title: "Command output",
      description: "Used when a command does not name a format.",
      fields: [
        {
          key: "output.format",
          label: "Format",
          kind: "select",
          options: choices(["json", "yaml", "text", "jsonl", "md"]),
        },
        { key: "output.detail", label: "Detail", kind: "select", options: choices(["brief", "normal", "full"]) },
      ],
    },
    {
      id: "usage-report-settings",
      title: "Usage reports",
      description:
        "A count of what is used and set up, sent with a random install id. It never holds content or names.",
      fields: [{ key: "usage.report", label: "Send a daily usage report from akm and AKM Desktop", kind: "boolean" }],
    },
  ];
}
