// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** How counts, sizes, times and names are written, the same on every page. A missing number is "No data", never zero. */

const known = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

/** "1 file", "2 files", "1,204 files". */
export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;
export const number = (value: number | null | undefined) => (value == null ? "No data" : value.toLocaleString());
/** A share between 0 and 1: `0.125` is "12.5%". */
export const percent = (value: number | null | undefined) =>
  value == null ? "No data" : `${Math.round(value * 1000) / 10}%`;
/** Milliseconds: "850 ms", "4.2 s", "3 min 20 s", "2 h 5 min". */
export function duration(value: number | null | undefined): string {
  if (value == null) return "No data";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`;
  const total = Math.round(value / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}
/** `1610612736` is "1.5 GB". */
export function bytes(value: number | null | undefined): string {
  if (value == null) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let rest = value;
  let unit = 0;
  while (rest >= 1024 && unit < units.length - 1) {
    rest /= 1024;
    unit++;
  }
  return `${unit === 0 || rest >= 10 ? Math.round(rest) : rest.toFixed(1)} ${units[unit]}`;
}

/** How long since, in the largest whole unit: "3 days", "5 hours", "just now". */
export function age(value: unknown, now = Date.now()): string {
  if (!known(value)) return "Not recorded";
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return plural(minutes, "minute");
  if (minutes < 1440) return plural(Math.floor(minutes / 60), "hour");
  if (minutes < 43_200) return plural(Math.floor(minutes / 1440), "day");
  return plural(Math.floor(minutes / 43_200), "month");
}
/** A time as a page shows it: "5 minutes ago" in the last week, else "Mar 5", with the year when it is another one. */
export function shortDate(value: unknown, now = Date.now()): string {
  if (!known(value)) return "Not recorded";
  // A date without a time is that day where the reader is: "yesterday", never "5 hours ago".
  const day = /^\d{4}-\d\d-\d\d$/.test(value);
  const at = Date.parse(day ? `${value}T00:00:00` : value);
  const days = Math.floor((now - at) / 86_400_000);
  if (day && days >= 0 && days < 7) return ["today", "yesterday"][days] ?? `${days} days ago`;
  if (at <= now && days < 7) return now - at < 60_000 ? "just now" : `${age(value, now)} ago`;
  const when = new Date(at);
  return when.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
}
/** The whole time, for a tooltip or where the hour matters: "Mar 5, 2026, 2:30 PM"; "" without a usable one. */
export const exactDate = (value: unknown) =>
  known(value) ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";

const agents: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
/** An agent's own name for akm's id of it; an id Desktop does not know stays as it is. */
export const agentLabel = (id: string) => agents[id] ?? id;

/** The name of an asset type: "Knowledge". */
export const typeTitle = (type: string) => (type === "env" ? "Environment file" : nameTitle(type));

/** Where an asset is, for the line under its title: "Knowledge in personal". Its bundle is the start of its full ref. */
export function kindIn(type: string | null | undefined, ref: string): string {
  const bundle = ref.includes("//") ? ref.split("//")[0] : "this library";
  return `${typeTitle(type ?? "") || "Asset"} in ${bundle}`;
}
/** A name on disk as a title: "postgres/restore-laptop" is "Restore laptop". A file name keeps its spelling: "hello.sh". */
export function nameTitle(name: string): string {
  const last = name.split("/").filter(Boolean).at(-1) ?? "";
  if (/\.\w+$/.test(last)) return last;
  const words = last.replace(/[-_]+/g, " ").trim();
  return words && words[0].toUpperCase() + words.slice(1);
}
