// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AkmError, assets, documents, indexFiles, scrubUrlCredentials, UsageError } from "akm-cli/workspace";
import { fields } from "../input.js";
import { type Action, bundleRoot, entryAt, type Verdict } from "./bundle-path.js";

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
type Selector = { ref?: string; bundle?: string; file?: string };

type Shown = Awaited<ReturnType<typeof assets.show>>;

/** The file akm says an asset is in, with akm's verdicts on it. */
function fileOf(shown: Shown, asked: string) {
  if (shown.redacted) throw new UsageError("Environment files and secrets open on their own page.");
  if (!shown.location) throw new UsageError("This asset has no file on this computer.");
  const { bundle, path: file } = shown.location;
  return { bundle, file, ref: shown.durableRef ?? asked, type: shown.asset.type, actions: shown.actions };
}
type Chosen = {
  bundle?: string;
  file?: string;
  ref?: string;
  type?: string;
  /** akm's verdicts on `file`, where the caller has them already. */
  actions?: Record<Action, Verdict> | null;
};

/** `action` is what the route is about to do: akm's verdict for it on the file decides, and gives the reason. */
async function selection(input: Selector, action: "read" | "edit") {
  return select(input.ref ? fileOf(await assets.show({ ref: input.ref }), input.ref) : input, action);
}

function select({ bundle, file, ref, type, actions }: Chosen, action: "read" | "edit") {
  if (!bundle || !file) throw new UsageError("This file is not in a bundle that akm uses.");
  if (path.isAbsolute(file) || file.includes("\0")) throw new UsageError("Give the path from the bundle's own folder.");
  const { root, physicalRoot } = bundleRoot(bundle);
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
  // at any depth gets past it: the verdicts the caller has count only when they are for that same path.
  const listed = inside.split(path.sep).join("/");
  const verdicts = actions && listed === file ? actions : entryAt(bundle, listed).actions;
  const verdict = verdicts[action];
  if (!verdict.allowed) throw new UsageError(verdict.reason);
  return { bundle, file, ref, type, real, indexable: path.join(root, inside), root, actions: verdicts };
}

function text(bytes: Buffer) {
  const content = bytes.toString("utf8");
  if (bytes.length > MAX_BYTES || bytes.includes(0) || !Buffer.from(content).equals(bytes))
    throw new UsageError("Only text files (UTF-8) smaller than 8 MiB open here.");
  return content;
}

export async function readFile(query: Selector) {
  return contentOf(await selection(query, "read"));
}

function contentOf(chosen: ReturnType<typeof select>) {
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

/** `run`, or why akm refused it. Any other failure is thrown. */
function attempt<T>(run: () => T): { value: T } | { value: null; error: { code: string; message: string } } {
  try {
    return { value: run() };
  } catch (error) {
    if (!(error instanceof AkmError)) throw error;
    return { value: null, error: { code: error.code, message: scrubUrlCredentials(error.message) as string } };
  }
}

/**
 * Everything a page needs to open one document, by its ref or its place in a bundle: the asset as `/api/asset` gives it
 * (null: the file is no asset), the file's entry as
 * its folder lists it (null: there is none), the file as `/api/desktop/file` gives it, and its properties as
 * `/api/documents/frontmatter` gives them. A file that is no asset comes with why akm could not read it as one
 * (`unreadable`), when that is so. An env file or a secret is its redacted asset and nothing else. The file's
 * text is what it holds; the rest is scrubbed as every akm answer is.
 */
export async function readDocument(query: Selector) {
  const place =
    query.ref || !query.bundle || !query.file ? null : attempt(() => entryAt(query.bundle!, query.file!)).value;
  const ref = query.ref?.trim() || place?.assets[0]?.ref;
  const shown = ref ? await assets.show({ ref }) : null;
  const asset = scrubUrlCredentials(shown) as typeof shown;
  const entry = scrubUrlCredentials(place) as typeof place;
  if (shown?.redacted) return { asset, entry, file: null, properties: null };
  const file = attempt(() =>
    contentOf(select(shown ? fileOf(shown, ref!) : { ...query, actions: place?.actions }, "read")),
  );
  if (file.value === null) return { asset, entry, file: null, fileError: file.error, properties: null };
  const { bundle, file: at, content } = file.value;
  const properties = attempt(() => documents.frontmatter({ bundle, path: at, content }));
  const checked = shown ? null : await documents.check({ bundle, path: at, content }).catch(() => null);
  return {
    asset,
    entry,
    file: file.value,
    properties: scrubUrlCredentials(properties.value) as typeof properties.value,
    ...(properties.value === null ? { propertiesError: properties.error.message } : {}),
    ...(checked?.unreadable
      ? { unreadable: scrubUrlCredentials(checked.unreadable) as typeof checked.unreadable }
      : {}),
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
  /** What the index now reads from the file: the asset it was, another one, or none. */
  const refs = () => entryAt(chosen.bundle, chosen.file).assets.map(({ ref }) => ref);
  if (live.equals(next)) return { ref: chosen.ref, refs: refs(), unchanged: true, revision: value.revision };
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
    refs: refs(),
    bundle: chosen.bundle,
    file: chosen.file,
    unchanged: false,
    revision: digest(next),
    indexed,
    warnings: indexed ? [] : ["The file was saved, but search does not show the change yet."],
  };
}
