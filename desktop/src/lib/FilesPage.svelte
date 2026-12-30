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
  import { type FileListing, type FileLocation, filesHref, parentPath, type Uncommitted } from "./library-files-model";
  import type { AssetViewAnswers, DocumentAnswer } from "./library-load";
  import { searchHref } from "./library-model";
  import { navigate } from "./navigation";
  import { ownPage } from "./page-title";
  import SensitiveAsset from "./SensitiveAsset.svelte";
  import { fileSaved } from "./state/library.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Unread from "./ui/Unread.svelte";
  let {
    query,
    listing,
    git,
    document,
    improve,
    view,
    source,
  }: {
    query: ReadonlyURLSearchParams;
    listing?: Answer<FileListing>;
    git?: Answer<Uncommitted>;
    /** The open asset, and what its view shows. */
    document?: DocumentAnswer;
    improve?: Answer<StateResult<"/asset/improve">>;
    view?: AssetViewAnswers;
    /** The open file, when it is no asset. */
    source?: DocumentAnswer;
  } = $props();
  const bundle = $derived(query.get("bundle") ?? "");
  const path = $derived(query.get("path") ?? "");
  const file = $derived(query.get("file") ?? "");
  const ref = $derived(query.get("ref") ?? "");
  const editing = $derived(query.get("view") === "edit");
  const readingHref = $derived(ownPage(query.get("readingFrom")));
  const reviewHref = $derived(ownPage(query.get("reviewFrom")));
  const entry = $derived(listing?.current?.entries.find((one) => one.path === file));
  const missing = $derived(isGone(listing?.error));
  const place = (location: FileLocation) => filesHref(location, readingHref, reviewHref);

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
  {git}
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
    {:else if listing?.error && !missing && !listing.current}<ErrorBlock
        title="The folder could not load"
        error={listing.error}
        retry={() => listing.refresh()}
      />
      <a href={appHref(place({ bundle, path }))}>Back to folder</a>
    {:else if listing && !listing.current && !missing}<Unread
        answer={listing}
        title="The folder could not load"
        label="Opening the file…"
        rows={8}
      />
    {:else if entry?.protected}{#key bundle + ":" + file}<SensitiveAsset {bundle} {file} />{/key}
    {:else if entry?.unavailable}<PageHeader level={2} title={entry.name} />
      <p class="notice">{entry.unavailable}</p>
    {:else if entry && entry.assets.length > 1}<PageHeader level={2} title={entry.name}
        >{plural(entry.assets.length, "asset")} in this file</PageHeader
      >
      <ul class="asset-choices">
        {#each entry.assets as { ref: choice } (choice)}<li>
            <a href={appHref(place({ bundle, path, file, ref: choice, open: true }))}>{choice}</a>
          </li>{/each}
      </ul>
    {:else if entry && source}{#key bundle + ":" + file}<LibraryFile
          answer={source}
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
