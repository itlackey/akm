// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assets, bundles, indexFiles, UsageError } from "akm-cli/workspace";
import { fields } from "../input.js";
import { entryAt } from "./bundle-path.js";

/**
 * Plain file editing for the human owner: any text file inside a configured bundle (an asset, a skill's support
 * file, a file that is no asset). Desktop reads and writes the file itself and asks akm to refresh the index for it.
 * The only restrictions are real safety: stay inside the bundle root (realpath, so no link can leave it), write only
 * to a bundle akm may write to (an installed bundle's update would replace the edit), refuse a save over bytes that
 * changed since they were read, and write atomically. Asset-level operations (retire, copy, proposals, env/secret)
 * stay akm's. The save leaves Git alone, as any editor would.
 */

const MAX_BYTES = 8 * 1_048_576;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
type Bundle = {
  name: string;
  enabled: boolean;
  writable: boolean;
  path: string | null;
};
type Selector = { ref?: string; bundle?: string; file?: string };

/** `action` is what the route is about to do: akm's verdict for it on the file decides, and gives the reason. */
async function selection(input: Selector, action: "read" | "edit") {
  const listing = (await bundles.list()) as { bundles: Bundle[] };
  let bundle = input.bundle,
    file = input.file,
    ref: string | undefined,
    type: string | undefined;
  if (input.ref) {
    const shown = (await assets.show({ ref: input.ref })) as {
      redacted?: boolean;
      durableRef?: string;
      asset?: { type?: string };
      location?: { bundle: string; path: string } | null;
    };
    if (shown.redacted) throw new UsageError("Environment files and secrets open on their own page.");
    if (!shown.location) throw new UsageError("This asset has no file on this computer.");
    bundle = shown.location.bundle;
    file = shown.location.path;
    ref = shown.durableRef ?? input.ref;
    type = shown.asset?.type;
  }
  const found = listing.bundles.find((entry) => entry.name === bundle && entry.enabled && entry.path);
  if (!bundle || !file || !found) throw new UsageError("This file is not in a bundle that akm uses.");
  if (path.isAbsolute(file) || file.includes("\0")) throw new UsageError("Give the path from the bundle's own folder.");
  const root = found.path!;
  const physicalRoot = fs.realpathSync(root);
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(physicalRoot, file));
  } catch {
    throw new UsageError(
      "The file could not be opened. It may have been moved, or you may not have permission to read it.",
    );
  }
  const inside = path.relative(physicalRoot, real);
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside))
    throw new UsageError("This file is outside its bundle.");
  if (!fs.statSync(real).isFile()) throw new UsageError("This is a folder. Choose a file.");
  // akm's own answer for the real path, so neither `knowledge/../env/x.env` nor a link into an env/ or secrets/ folder
  // at any depth gets past it.
  const listed = await entryAt(bundle, inside.split(path.sep).join("/"));
  const verdict = listed.actions[action];
  if (!verdict.allowed) throw new UsageError(verdict.reason);
  return {
    bundle,
    file,
    ref,
    type,
    real,
    indexable: path.join(root, inside),
    root,
    actions: listed.actions,
  };
}

function text(bytes: Buffer) {
  const content = bytes.toString("utf8");
  if (bytes.length > MAX_BYTES || bytes.includes(0) || !Buffer.from(content).equals(bytes))
    throw new UsageError("Only text files (UTF-8) smaller than 8 MiB open here.");
  return content;
}

export async function readFile(query: Selector) {
  const chosen = await selection(query, "read");
  const bytes = fs.readFileSync(chosen.real);
  return {
    ref: chosen.ref,
    type: chosen.type,
    bundle: chosen.bundle,
    file: chosen.file,
    content: text(bytes),
    revision: digest(bytes),
    actions: chosen.actions,
  };
}

export async function saveFile(body: unknown) {
  const value = fields(body, ["ref", "bundle", "file", "revision", "content"], "file save");
  if (
    typeof value.content !== "string" ||
    typeof value.revision !== "string" ||
    value.content.includes("\0") ||
    !(typeof value.ref === "string" || (typeof value.bundle === "string" && typeof value.file === "string"))
  )
    throw new UsageError("The request needs the file, its revision and the text.");
  const chosen = await selection(value as Selector, "edit");
  // From this read to the rename everything is synchronous, so no other Desktop request can interleave. Another
  // process could still write in that instant; akm's lease is not taken here, as an external editor would not take it.
  const live = fs.readFileSync(chosen.real);
  if (digest(live) !== value.revision)
    throw new UsageError(
      "The file was changed somewhere else after you opened it. Compare the two before you save.",
      "ASSET_CONTENT_CHANGED",
    );
  const next = Buffer.from(value.content);
  if (live.equals(next)) return { ref: chosen.ref, unchanged: true, revision: value.revision };
  const temporary = path.join(path.dirname(chosen.real), `.${path.basename(chosen.real)}.${randomUUID()}.tmp`);
  const mode = fs.statSync(chosen.real).mode & 0o777;
  try {
    fs.writeFileSync(temporary, next, { flag: "wx", mode: 0o600 });
    // Restore the original permissions after writing, since creation applies the process umask.
    fs.chmodSync(temporary, mode);
    fs.renameSync(temporary, chosen.real);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  // The bundle's own adapter recognizes the file; `indexed` is what akm reports, for any adapter.
  const indexed = await indexFiles(chosen.bundle, [chosen.indexable]);
  return {
    ref: chosen.ref,
    bundle: chosen.bundle,
    file: chosen.file,
    unchanged: false,
    revision: digest(next),
    indexed,
    warnings: indexed ? [] : ["The file was saved, but search does not show the change yet."],
  };
}
