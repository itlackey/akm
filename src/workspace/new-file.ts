// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A new file in a folder of a bundle. akm types the folder (the indexer's own directory rules), starts the file with the
 * text its type starts with (the workflow and task creators' own, the keys the type's validators require), and writes it
 * through the writer every authored file goes through, so the same checks apply to every type. A folder with no type gets
 * an empty file of the name given.
 */

import fs from "node:fs";
import path from "node:path";
import { assertFlatAssetName, normalizeCreateSubPath } from "../core/asset/asset-create";
import { documentStashDirFor, stashDirFor } from "../core/asset/asset-placement";
import { heldAssetRef } from "../core/asset/asset-ref";
import { serializeFrontmatter } from "../core/asset/asset-serialize";
import { conceptIdFromTypeName } from "../core/asset/resolve-ref";
import { frontmatterKeysFor } from "../core/asset/type-keys";
import { indexFiles, placeTypeOf } from "../core/assets/files";
import { embedPendingWrites } from "../core/assets/type";
import { writeAssets } from "../core/assets/write";
import { isWithin } from "../core/common";
import { loadConfig } from "../core/config/config";
import { UsageError } from "../core/errors";
import { resolveBundleWriteTarget } from "../core/mutation-target";
import {
  assertPlainWritable,
  assertWritableSource,
  commitWriteTargetBoundary,
  prepareWriteTargetForMutation,
  requireWriteTargetPath,
  writeSourceFile,
} from "../core/write-source";
import { appendEvent } from "../storage/events";
import { renderTaskYaml } from "../tasks/v5/authoring";
import { buildWorkflowTemplate } from "../workflows/authoring/authoring";
import { type FileVerdict, folderBlocker, plainWriteBlocker, type WriteBlockers } from "./file-actions";
import { interactive } from "./lease";

/** The extensions a new file may take, in the order a folder's type is tried when the name gives none. */
const EXTENSIONS = [".md", ".yml", ".sh"];

/** The ending of a file name: ".md" of "notes.md". What follows the dot in "Node.js setup" or "v2.0" is part of the name. */
const ENDING = /\.[a-z][a-z0-9]*$/i;

/**
 * The file name a new file gets in `folder` and the type its place declares (null: none). `name` absent asks about the
 * folder alone. A skill is a folder with a SKILL.md, so a name given in skills/ names that folder.
 */
export function planNewFile(folder: string, name?: string): { type: string | null; fileName: string | undefined } {
  const candidates =
    name === undefined
      ? EXTENSIONS.map((ext) => `new${ext}`)
      : ENDING.test(name)
        ? [name]
        : EXTENSIONS.map((ext) => `${name}${ext}`);
  for (const fileName of candidates) {
    const type = placeTypeOf(path.posix.join(folder, fileName));
    if (type === undefined) continue;
    if (name === undefined) return { type, fileName: undefined };
    return {
      type,
      fileName: type === "skill" && fileName !== "SKILL.md" ? `${name.replace(/\.md$/i, "")}/SKILL.md` : fileName,
    };
  }
  return { type: null, fileName: name };
}

/** The top-level folder akm's env and secret operations write to, and what a file made there is. */
const PROTECTED_FOLDERS: Record<string, "env" | "secret"> = { env: "env", secrets: "secret" };

/**
 * Whether a new file may be made in `folder` of the bundle, and the type it would have. Listings report it for the folder shown.
 * A file made in the top-level `env/` or `secrets/` is an environment file or a secret, made through the protected editor
 * (`through`), not by `documents.createFile`.
 */
export function newFileVerdict(
  folder: string,
  blockers: WriteBlockers,
): FileVerdict & { type: string | null; through?: "protected-editor" } {
  const protectedType = PROTECTED_FOLDERS[folder];
  if (protectedType !== undefined)
    return blockers.plain === null
      ? { allowed: true, type: protectedType, through: "protected-editor" }
      : { allowed: false, reason: blockers.plain, type: protectedType };
  const { type } = planNewFile(folder);
  // A typed asset goes through akm's writer; a file of no type is a plain file.
  const blocker = folderBlocker(folder) ?? blockers.plain ?? (type === null ? null : blockers.asset);
  if (blocker !== null) return { allowed: false, reason: blocker, type: null };
  return { allowed: true, type };
}

/** The text a new file of `type` starts with, from the owners that already create it. */
function startingText(type: string, stem: string, title: string): string {
  if (type === "workflow") return buildWorkflowTemplate(stem, title);
  if (type === "task") return renderTaskYaml('echo "replace this command"');
  if (type === "script") return "";
  const asked = frontmatterKeysFor(type).filter((known) => known.required && known.stamped !== true);
  // An agent finds a skill by these two, which akm's own checks do not require.
  const keys =
    type === "skill"
      ? { name: stem, description: "" }
      : Object.fromEntries(asked.map((known) => [known.key, known.key === "name" ? stem : ""]));
  const frontmatter = Object.keys(keys).length > 0 ? `---\n${serializeFrontmatter(keys)}\n---\n\n` : "";
  return `${frontmatter}# ${title}\n`;
}

export interface CreateFileInput {
  bundle: string;
  /** The folder inside the bundle; the bundle root when absent (or, with `type`, the folder akm keeps that type in). */
  folder?: string;
  /** Make a file of this type in the folder akm keeps it in (`knowledge` for knowledge). Not with `folder`. */
  type?: string;
  name: string;
  /** The first heading of the type's starting text; the name as it was given when absent. */
  title?: string;
  /** The text to start with; the type's starting text when absent. */
  content?: string;
}

function required(value: unknown, key: string): string {
  if (typeof value !== "string" || !value.trim()) throw new UsageError(`${key} is required.`);
  return value.trim();
}

/** A new file in a folder, for any type. An existing file is refused. */
export async function createFile(input: CreateFileInput) {
  const bundle = required(input.bundle, "bundle");
  const name = required(input.name, "name");
  assertFlatAssetName(name);
  if (name === "." || name === ".." || name.includes("\0")) throw new UsageError(`"${name}" is not a file name.`);
  if (input.type !== undefined && input.folder !== undefined)
    throw new UsageError("Name the folder or the type of the new file, not both.");
  const typeFolder = input.type === undefined ? undefined : documentStashDirFor(input.type);
  if (input.type !== undefined && typeFolder === undefined)
    throw new UsageError(`akm keeps no folder of documents for the type "${input.type}".`);
  const folder = normalizeCreateSubPath(typeFolder ?? input.folder);
  if (typeof input.content !== "string" && input.content !== undefined) throw new UsageError("content must be text.");
  const title = input.title === undefined ? undefined : required(input.title, "title").replace(/\s+/g, " ");
  return interactive("ui-file-create", async () => {
    const config = loadConfig();
    const blocker = folderBlocker(folder) ?? plainWriteBlocker(config, bundle);
    if (blocker !== null) throw new UsageError(blocker);
    const { type, fileName } = planNewFile(folder, name);
    // A file of no type is a plain file; a typed asset is written by the bundle's adapter, which must write that type.
    const resolved = resolveBundleWriteTarget(config, bundle, { requireWritable: true });
    const target = prepareWriteTargetForMutation(resolved, type === null ? { plain: true } : { assetType: type });
    const { source } = target;
    if (type === null) assertPlainWritable(source, target.config);
    else assertWritableSource(source, target.config, type);
    const root = requireWriteTargetPath(source);
    const file = path.join(root, folder, fileName as string);
    if (!isWithin(file, root)) throw new UsageError(`"${name}" resolves outside the bundle.`, "PATH_ESCAPE_VIOLATION");
    const relative = path.posix.join(folder, fileName as string);
    const stem =
      type === "skill"
        ? path.posix.basename(path.posix.dirname(relative))
        : path.posix.basename(fileName as string, path.posix.extname(fileName as string));
    const content = input.content ?? (type === null ? "" : startingText(type, stem, title ?? stem));
    const used = () => new UsageError("That file name is already used in this folder.", "RESOURCE_ALREADY_EXISTS");
    let indexed: boolean;
    let ref: string | null = null;
    if (type === null) {
      // asset-io: files-view a plain file, not an asset
      if (fs.existsSync(file)) throw used();
      writeSourceFile(source, file, content);
      commitWriteTargetBoundary(target, `Create ${relative}`);
      indexed = await indexFiles(bundle, [file]);
    } else {
      // A typed asset is created by the bundle's adapter, which keeps it where it keeps its type: the file is its.
      const typeFolder = stashDirFor(type);
      const inFolder = typeFolder !== undefined && relative.startsWith(`${typeFolder}/`);
      const nameOfAsset = inFolder ? relative.slice((typeFolder as string).length + 1) : relative;
      const bare =
        type === "script"
          ? nameOfAsset
          : type === "skill"
            ? path.posix.dirname(nameOfAsset)
            : nameOfAsset.slice(0, nameOfAsset.length - path.posix.extname(nameOfAsset).length);
      const created = writeAssets(target, { purpose: "ui-file-create", message: `Create ${relative}` }, (w) => {
        const address = w.address(heldAssetRef(bundle, conceptIdFromTypeName(type, bare)));
        if (address.exists) throw used();
        return w.create({ type, name: bare, content, label: relative }, { exclusive: true });
      });
      ref = created.ref;
      await embedPendingWrites();
      indexed = true;
    }
    appendEvent({
      eventType: "import",
      ...(ref ? { ref } : {}),
      metadata: { source: "-", path: file, force: false },
    });
    return { bundle, file: relative, type, ref, path: file, stashDir: root, indexed };
  });
}
