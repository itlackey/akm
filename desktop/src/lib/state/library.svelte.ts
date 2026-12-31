// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { untrack } from "svelte";
import { page } from "$app/state";
import { Answer, ask } from "../answers.svelte";
import { api } from "../client";
import { FileTreeState } from "../file-tree-state.svelte";
import type { Uncommitted } from "../library-files-model";
import type { SearchResponse } from "../library-model";
import { explain } from "../messages";
import { showToast } from "./toasts.svelte";
import { workspace } from "./workspace.svelte";

/** What stays of the Library while the window is open, whichever page is shown. */
export const library = $state({
  /** What a commit would take, while the dialog that a saved file's message opened is shown. */
  committing: null as Uncommitted | null,
  /** The search that was shown last: its results stand beside an asset opened from them. */
  found: null as FoundLast | null,
});
export interface FoundLast {
  params: URLSearchParams;
  results: Answer<SearchResponse>;
}

/** The editor's code, the largest part of the application: read when a document is about to be edited. */
export const editorCode = new Answer(() => import("../MarkdownEditor.svelte"));

/** The tree of Files, as it was left. */
export const files = $state({
  /** The entry that has, or had, the focus. */
  focused: "",
  /** Where the tree was scrolled to, and what was open then. */
  scroll: 0,
  location: "",
});
export const fileTree = new FileTreeState();

/** What git says of a bundle, for one that is in Git: the list of bundles does not ask git. */
export function gitOf(bundle: string): Answer<Uncommitted> | undefined {
  return workspace.bundles.find((entry) => entry.name === bundle)?.inGit
    ? ask("/bundles/status", { bundle })
    : undefined;
}

/**
 * What git says of the bundles a page shows, from inside a component. It takes git several commands a bundle, so the
 * page does not wait for it: it is asked once the list of bundles says which are in Git, and whenever the page is read
 * again, which makes `page.data` anew.
 */
export function gitOnPage(names: () => string[]) {
  const asked = $derived(
    names()
      .filter((name) => workspace.bundles.find((entry) => entry.name === name)?.inGit)
      .join("\n"),
  );
  let answers = $state.raw<Record<string, ReturnType<typeof gitOf>>>({});
  $effect.pre(() => {
    void page.data;
    const now = asked.split("\n").filter(Boolean);
    answers = untrack(() => Object.fromEntries(now.map((name) => [name, gitOf(name)])));
  });
  return {
    get answers() {
      return answers;
    },
  };
}

/** A file was written, moved or deleted: what the Library shows of files is read again. */
export async function filesChanged(bundle = "") {
  gitOf(bundle);
  await Promise.all([fileTree.refresh(), library.found?.results.revisit()]);
}

/** Says that a file was saved, and offers the commit where its bundle is in Git. */
export function fileSaved(bundle: string, unchanged: boolean) {
  const inGit = workspace.bundles.find((entry) => entry.name === bundle)?.inGit;
  showToast(
    unchanged
      ? { kind: "info", title: "No changes to save" }
      : {
          title: "Changes saved",
          ...(inGit ? { action: { label: "Commit…", run: () => askToCommit(bundle) } } : {}),
        },
  );
  void filesChanged(bundle);
}
/** Lists what a commit would take, from the message that a file was saved. */
async function askToCommit(bundle: string) {
  try {
    const changes = await api("/bundles/status", { bundle });
    // The dialog gives focus back to what had it: the message with the button is gone by then.
    document.querySelector<HTMLElement>("main :is(h1, h2)[tabindex]")?.focus({ preventScroll: true });
    if (changes.uncommitted) library.committing = changes;
    else if (changes.error) throw new Error(changes.error);
    else showToast({ kind: "info", title: "Nothing to commit" });
  } catch (cause) {
    showToast({ kind: "error", title: "Git could not be read", detail: explain(cause).message });
  }
}
