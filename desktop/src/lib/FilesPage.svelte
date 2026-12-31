<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<!-- A folder of a bundle, or a file open beside the folders. -->
<script lang="ts">
  import type { ReadonlyURLSearchParams } from "$app/state";
  import type { Answer } from "./answers.svelte";
  import { appHref, type StateResult } from "./client";
  import { isGone } from "./file-tree-state.svelte";
  import { plural } from "./format";
  import LibraryAsset from "./LibraryAsset.svelte";
  import LibraryFile from "./LibraryFile.svelte";
  import LibraryFiles from "./LibraryFiles.svelte";
  import { type FileListing, type FileLocation, filesHref, parentPath } from "./library-files-model";
  import { type AssetViewAnswers, type DocumentAnswer, heldOpen, whyLost } from "./library-load";
  import { searchHref } from "./library-model";
  import { navigate } from "./navigation";
  import { ownPage } from "./page-title";
  import SensitiveAsset from "./SensitiveAsset.svelte";
  import { fileSaved } from "./state/library.svelte";
  import { workspace } from "./state/workspace.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Unread from "./ui/Unread.svelte";
  let {
    query,
    listing,
    document,
    improve,
    view,
  }: {
    query: ReadonlyURLSearchParams;
    listing?: Answer<FileListing>;
    /** The open asset or file, and what the view of an asset shows. */
    document?: DocumentAnswer;
    improve?: Answer<StateResult<"/asset/improve">>;
    view?: AssetViewAnswers;
  } = $props();
  const bundle = $derived(query.get("bundle") ?? "");
  const path = $derived(query.get("path") ?? "");
  const file = $derived(query.get("file") ?? "");
  const ref = $derived(query.get("ref") ?? "");
  const editing = $derived(query.get("view") === "edit");
  const readingHref = $derived(ownPage(query.get("readingFrom")));
  const reviewHref = $derived(ownPage(query.get("reviewFrom")));
  /** The open file, when the address names no asset. */
  const source = $derived(ref ? undefined : document);
  const held = heldOpen();
  /** The editor of a protected file is open, which has no address. */
  let editingProtected = $derived.by(() => (void `${bundle}:${file}`, false));
  const read = $derived(held(`${bundle}:${file}`, editing || editingProtected, source?.current));
  /** The file as its folder lists it, which came with it: the folder itself may have been read before the file was there. */
  const entry = $derived(read?.entry);
  const missing = $derived(isGone(listing?.error));
  const place = (location: FileLocation) => filesHref(location, readingHref, reviewHref);

  // The `load` opens the first bundle; this is for a list of bundles that came later.
  $effect(() => {
    if (!bundle && !ref && workspace.firstBundle)
      void navigate(filesHref({ bundle: workspace.firstBundle, path: "" }), true);
  });

  /** One that became an asset, or that akm no longer reads as the asset it was, opens as what it is now. */
  function saved(at: { bundle: string; file: string }, unchanged: boolean, became?: { ref: string | null }) {
    fileSaved(at.bundle, unchanged);
    if (became) void navigate(place({ ...at, path: parentPath(at.file), ref: became.ref ?? "", open: true }), true);
  }
  function compare(refs: string[]) {
    void navigate(searchHref(new URLSearchParams(refs.map((chosen) => ["compare", chosen]))));
  }
</script>

<LibraryFiles
  bundleName={bundle}
  {path}
  {file}
  {listing}
  {readingHref}
  {reviewHref}
  writing={editing}
  documentOnly={editing}
  documentOpen={!!ref || query.get("open") === "1"}
>
  <section class="inspector files-inspector" aria-label="Asset workspace">
    {#if ref}{#if document && improve && view}<LibraryAsset
          {ref}
          {document}
          {improve}
          {view}
          returnTo={place({ bundle, path })}
          mode="files"
          {readingHref}
          onCompare={compare}
          onSaved={saved}
        />{/if}
    {:else if source && !read}<Unread
        answer={source}
        title="The file could not load"
        label="Opening the file…"
        rows={8}
      />
    {:else if entry?.protected}{#key bundle + ":" + file}<SensitiveAsset
          {bundle}
          {file}
          bind:editing={editingProtected}
          lost={source && whyLost(source)}
        />{/key}
    {:else if entry?.unavailable}<PageHeader level={2} title={entry.name} />
      <p class="notice">{entry.unavailable}</p>
    {:else if entry && entry.assets.length > 1 && !editing}<PageHeader level={2} title={entry.name}
        >{plural(entry.assets.length, "asset")} in this file</PageHeader
      >
      <ul class="asset-choices">
        {#each entry.assets as { ref: choice } (choice)}<li>
            <a href={appHref(place({ bundle, path, file, ref: choice, open: true }))}>{choice}</a>
          </li>{/each}
      </ul>
    {:else if entry && read && source}{#key bundle + ":" + file}<LibraryFile
          answer={source}
          {read}
          {bundle}
          {file}
          onSaved={saved}
        />{/key}
    {:else}
      <!-- Without the file its folder is the place to go on, and without that one the bundle. -->
      {const folder = $derived(missing ? "" : path)}
      <ErrorBlock title="This file no longer exists" error="It may have been moved, renamed or deleted."
        ><a class="btn btn-secondary" href={appHref(place({ bundle, path: folder }))}
          >Open {folder.split("/").at(-1) || bundle}</a
        ></ErrorBlock
      >{/if}
  </section>
</LibraryFiles>

<style>
  .inspector {
    min-width: 0;
    margin-block-start: 0;
    padding: var(--space-5) calc(var(--space-5) - var(--scrollbar)) var(--space-5) var(--space-5);
  }
  .asset-choices {
    padding-left: var(--space-4);
  }
  .asset-choices li {
    margin: var(--space-3) 0;
    overflow-wrap: anywhere;
  }
  @media (width < 48rem) {
    .inspector {
      padding: var(--space-5) var(--space-4);
    }
  }
</style>
