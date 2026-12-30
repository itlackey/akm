// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { GetResult, PostResult } from "./client";
import { plural } from "./format.ts";

export type FileListing = GetResult<"/bundles/files">;
export type FileEntry = FileListing["entries"][number];
export type FileActions = FileEntry["actions"];
export type Verdict = FileListing["place"];

export interface FileLocation {
  bundle: string;
  path: string;
  file?: string;
  ref?: string;
  open?: boolean;
}
export interface TreeNode extends Omit<FileEntry, "actions"> {
  /** A bundle's root is no entry of a listing, so akm gives it none. */
  actions?: FileActions;
  bundle: string;
  key: string;
  level: number;
  parentKey: string | null;
  root?: boolean;
  position: number;
  setSize: number;
}
export function directoryKey(bundle: string, path: string): string {
  return JSON.stringify([bundle, path]);
}
export function parentPath(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}
export function ancestorPaths(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  return ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
}
/** The address of a folder or a file. `readingFrom` and `reviewFrom` are the pages it leads back to. */
export function filesHref(location: FileLocation, readingFrom = "", reviewFrom = ""): string {
  const query = new URLSearchParams({ bundle: location.bundle, path: location.path });
  if (location.file) query.set("file", location.file);
  if (location.ref) query.set("ref", location.ref);
  if (location.open || location.ref) query.set("open", "1");
  if (readingFrom) query.set("readingFrom", readingFrom);
  if (reviewFrom) query.set("reviewFrom", reviewFrom);
  return `/library/files?${query}`;
}
/** A file that was made. */
export interface Created {
  bundle: string;
  folder: string;
  file: string;
  ref: string | null;
}
/** A new file opens in the editor, and Back returns to its folder. */
export const createdHref = ({ bundle, folder, file, ref }: Created, readingFrom = "") =>
  `${filesHref({ bundle, path: folder, file, ref: ref ?? "", open: true }, readingFrom)}&view=edit`;
export function parseFilesHref(href: string | null): URLSearchParams | null {
  return href && /^\/library\/files(?:\?|$)/.test(href) ? new URLSearchParams(href.split("?")[1] ?? "") : null;
}
export function treeNodes(
  bundles: string[],
  listings: ReadonlyMap<string, FileListing>,
  expanded: ReadonlySet<string>,
): TreeNode[] {
  const result: TreeNode[] = [];
  function visit(node: TreeNode) {
    result.push(node);
    if (node.kind !== "directory" || !expanded.has(node.key)) return;
    const children = listings.get(node.key)?.entries ?? [];
    children.forEach((entry, i) => {
      visit({
        ...entry,
        bundle: node.bundle,
        key: directoryKey(node.bundle, entry.path),
        level: node.level + 1,
        parentKey: node.key,
        position: i + 1,
        setSize: children.length,
      });
    });
  }
  bundles.forEach((bundle, i) => {
    visit({
      bundle,
      name: bundle,
      path: "",
      assets: [],
      protected: false,
      kind: "directory",
      key: directoryKey(bundle, ""),
      level: 1,
      parentKey: null,
      root: true,
      position: i + 1,
      setSize: bundles.length,
    });
  });
  return result;
}

/** Why a new file or folder cannot have this name, for beside the field; "" when it can. */
export function nameProblem(name: string): string {
  if (!name.trim()) return "Enter a name.";
  const refused = name.match(/[/\\]/)?.[0];
  return refused ? `A name cannot contain “${refused}”.` : "";
}
/** The field of a new name has the focus, with the name before its ending selected. */
export function selectName(input: HTMLInputElement) {
  input.focus();
  input.setSelectionRange(0, input.value.includes(".") ? input.value.lastIndexOf(".") : input.value.length);
}
/** The new name of a file, with the ending it had when none is given: "notes" for "old.md" is "notes.md". */
export function keepEnding(name: string, old: string): string {
  const ending = /(?<=.)\.[a-z][a-z0-9]*$/i;
  return ending.test(name) ? name : name + (old.match(ending)?.[0] ?? "");
}

/** The types "Create asset" offers, in the order of the list: the ones a person writes. akm makes the others itself. */
export const assetTypes: { type: string; label: string }[] = [
  { type: "knowledge", label: "Knowledge" },
  { type: "memory", label: "Memory" },
  { type: "lesson", label: "Lesson" },
  { type: "fact", label: "Fact" },
  { type: "rule", label: "Rule" },
  { type: "instruction", label: "Instruction" },
  { type: "skill", label: "Skill" },
  { type: "command", label: "Command" },
  { type: "agent", label: "Agent" },
  { type: "workflow", label: "Workflow" },
  { type: "task", label: "Task" },
  { type: "script", label: "Script" },
  { type: "env", label: "Environment file" },
  { type: "secret", label: "Secret" },
];

/** What a commit of the bundle would take now, as akm lists it. */
export type Uncommitted = GetResult<"/bundles/status">;

/** The message a commit starts with: "Add knowledge/note.md", "Delete 3 files", "Update 39 files". */
export function commitMessage({
  uncommitted,
  uncommittedFiles,
}: Pick<Uncommitted, "uncommitted" | "uncommittedFiles">) {
  const kinds = new Set(uncommittedFiles.map((file) => file.change));
  const verb = kinds.size > 1 ? "Update" : kinds.has("added") ? "Add" : kinds.has("deleted") ? "Delete" : "Update";
  return uncommitted === 1
    ? `${verb} ${uncommittedFiles[0].path}`
    : `${verb} ${plural(uncommitted ?? uncommittedFiles.length, "file")}`;
}

/** Where a path goes when the folder `from` is renamed or moved to `to`; null when the path is not inside `from`. */
export function followMove(path: string, from: string, to: string): string | null {
  if (path === from) return to;
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : null;
}

export function createSensitiveHref(kind: string, bundle: string, path: string, name = ""): string {
  const query = new URLSearchParams({ kind, bundle, returnTo: filesHref({ bundle, path }) });
  if (name) query.set("name", name);
  return `/library/new-sensitive?${query}`;
}

/** A file operation that asks first: a move or copy to a folder, a drop onto a folder, or a delete. */
export type Placement = PostResult<"/desktop/files/move" | "/desktop/files/copy">;
export type FileActionResult = Placement | PostResult<"/desktop/files/delete">;

export interface FileRequest {
  kind: "move" | "copy" | "drop" | "delete";
  bundle: string;
  path: string;
  name: string;
  /** What akm accepts doing to the entry. */
  actions: FileActions;
  /** Where it is dropped, or the folder the picker starts in. */
  destination: { bundle: string; path: string };
}

/** akm's list of the links that still name the old place of an asset that was moved, per bundle. */
export type MovedLinksReport = GetResult<"/assets/moved-links">;
