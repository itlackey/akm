// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What the Library's pages ask akm for, from their addresses. A page's `load` names what it cannot open without.

import { redirect } from "@sveltejs/kit";
import { invalidate } from "$app/navigation";
import { type Answer, ask, shown } from "./answers.svelte";
import { api, appHref, type StateResult } from "./client";
import { filesHref } from "./library-files-model";
import { ownPage } from "./page-title";
import { editorCode, fileTree, gitOf } from "./state/library.svelte";
import { bundlesRead, workspace } from "./state/workspace.svelte";

type Query = Pick<URLSearchParams, "get">;
/** A file with its asset, and akm's reading of its properties. A protected file has no text in it. */
export type DocumentAnswer = Answer<StateResult<"/desktop/document">>;
/** What the open view of an asset shows beside the document itself. */
export interface AssetViewAnswers {
  links?: Answer<StateResult<"/asset/links">>;
  related?: Answer<StateResult<"/asset/related">>;
  history?: Answer<StateResult<"/asset/history">>;
}

export const similarTo = (ref: string, scope: string) => ask("/asset/related", { ref, scope });

/** The view of an asset that an address names. `history=1` is how History was asked for before. */
export const viewOf = (query: Query) => (query.get("history") === "1" ? "history" : (query.get("view") ?? ""));

export async function askView(query: Query, document: () => Promise<DocumentAnswer | undefined>) {
  const ref = query.get("ref");
  const view = viewOf(query);
  const answers: AssetViewAnswers = {};
  if (view === "edit") await editorReady(await document());
  else if (ref && view === "related") {
    answers.links = ask("/asset/links", { ref });
    // The comparison takes longer than the links, so it does not hold them up.
    answers.related = similarTo(ref, "all");
    await shown(answers.links);
  } else if (ref && view === "history") {
    answers.history = ask("/asset/history", { ref, revision: query.get("revision") ?? "", limit: "200" });
    await shown(answers.history);
  }
  return answers;
}

/** The editor starts from the file as it is now, not as it was when the page last showed it. */
export async function editorReady(document: DocumentAnswer | undefined) {
  if (!editorCode.current) void editorCode.revisit();
  await shown(editorCode, ...(document ? [{ shown: () => document.revisit() }] : []));
}

/** A folder of the tree, with the folders it is in. */
export async function openFolder(bundle: string, path: string) {
  const way = fileTree.way(bundle, path);
  await shown(...way);
  return way[0];
}
/** What git says of a bundle: it stands beside the folders, and does not hold them up. */
export async function openGit(bundle: string) {
  // Whether a bundle is in Git is in the list of bundles, which the shell reads as it starts.
  await shown({ shown: bundlesRead }).catch(() => undefined);
  return gitOf(bundle);
}

/** The bundle Files opens when the address names none: the one that new content goes to. */
export async function firstBundle(): Promise<string> {
  await bundlesRead().catch(() => undefined);
  return workspace.defaultWriteTarget || (workspace.bundles.find((bundle) => bundle.enabled)?.name ?? "");
}

/** What an address that only names an asset for Files waits for, by `invalidate`. */
const PLACE = "library:place";
/** Sends an address that only names an asset on to its file, in Files. It returns for an asset with no file there. */
export async function toFile(
  document: DocumentAnswer,
  query: Query,
  depends: (dependency: `${string}:${string}`) => void,
) {
  depends(PLACE);
  await shown(document);
  const asset = document.current?.asset;
  if (!asset) {
    if (!document.error) void document.shown().then(() => invalidate(PLACE));
    return;
  }
  const ref = query.get("ref") ?? "";
  const at = asset.redacted ? await protectedPlace(ref) : asset.location;
  if (!at) return;
  const from = query.get("returnTo") ?? "";
  const reviewing = from.startsWith("/review");
  const reading = /^\/library\/(search|asset)/.test(from) ? from : ownPage(query.get("readingFrom"));
  const file = { bundle: at.bundle, path: at.parent, file: at.path, open: true };
  const found = { ...file, ref: (!asset.redacted && asset.durableRef) || ref };
  redirect(307, appHref(filesHref(found, reviewing ? "" : reading, reviewing ? from : "")));
}
/** Where an env or secret file is. Nothing that is read about one is kept. */
const protectedPlace = (ref: string) =>
  api("/desktop/sensitive", { ref }).then(
    ({ location }) => location,
    () => null,
  );
