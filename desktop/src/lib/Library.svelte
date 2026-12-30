<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { api, ApiError, apiPost, appHref, appPath, matchesAssetRef, title } from "./client";
  import { libraryRead, resultContext, searchHref } from "./library-model";
  import { filesHref, parentPath, parseFilesHref } from "./library-files-model";
  import type { FileListing, FileLocation, FilesViewState, MovedLinksReport, Uncommitted } from "./library-files-model";
  import type { AssetRead } from "./library-model";
  import { SearchState } from "./library-search-state.svelte";
  import type { Bundle } from "./types";
  import CommitDialog from "./CommitDialog.svelte";
  import CreateAsset from "./CreateAsset.svelte";
  import LibraryAsset from "./LibraryAsset.svelte";
  import LibraryFile from "./LibraryFile.svelte";
  import SensitiveAsset from "./SensitiveAsset.svelte";
  import SensitiveEditor from "./SensitiveEditor.svelte";
  import LibraryFiles from "./LibraryFiles.svelte";
  import LibraryCompare from "./LibraryCompare.svelte";
  import LibraryGaps from "./LibraryGaps.svelte";
  import LibrarySearch from "./LibrarySearch.svelte";
  import MovedLinks from "./MovedLinks.svelte";
  import Beside from "./ui/Beside.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { plural, typeTitle } from "./format";
  import { explain } from "./messages";
  import { showToast } from "./state/toasts.svelte";
  import { refreshBundles } from "./state/workspace.svelte";
  import { navigate } from "./navigation";
  import { ownPage, wayBack } from "./page-title";
  import { assetHref } from "./ui/lib.js";
  let {
    route = "/search",
    query = new URLSearchParams(),
    bundles = [],
    defaultWriteTarget = "",
    bundleRevision = 0,
  }: {
    route?: string;
    query?: URLSearchParams;
    bundles?: Bundle[];
    defaultWriteTarget?: string;
    bundleRevision?: number;
  } = $props();
  // Plain, not state, like `observed` below: what the two effects last acted on.
  let seenRevision = -1,
    observed = "",
    lastRef = "";
  const search = new SearchState();
  let error = $state<unknown>(null);
  let loadedAsset = $state<AssetRead | null>(null),
    locatedRef = $state(""),
    mutationRevision = $state(0);
  let resolvingLocation = $state(false),
    locationController: AbortController;
  const filesViewState: FilesViewState = {};
  let movedLinks = $state<MovedLinksReport | null>(null),
    movedLinksError = $state(""),
    movedChecks = $state(0);
  let writeWarnings = $state<string[]>([]);
  /** What a commit would take, while the dialog that a saved file's message opened is shown. */
  let committing = $state<Uncommitted | null>(null);
  /** What a search did not find, while the form that creates it is open. */
  let missing = $state<string | null>(null);
  const defaultBundle = $derived(bundles.find((b) => b.default)?.name ?? "");
  const normalizedRoute = $derived(route.replace(/^#?\//, ""));
  const editing = $derived(query.get("view") === "edit");
  const newSensitive = $derived(normalizedRoute === "new-sensitive");
  const inFiles = $derived(normalizedRoute === "files" || newSensitive);
  const ref = $derived(query.get("ref") ?? "");
  // `compare` is in the address while two assets are chosen: once and empty, then the first, then both.
  const compareRefs = $derived(query.getAll("compare").filter(Boolean));
  const inGaps = $derived(query.get("tab") === "misses");
  const fileQuery = $derived(
    normalizedRoute === "files" ? query : (parseFilesHref(query.get("returnTo")) ?? new URLSearchParams()),
  );
  const fileBundle = $derived(
    fileQuery.get("bundle") || query.get("bundle") || defaultWriteTarget || bundles.find((b) => b.enabled)?.name || "",
  );
  const filePath = $derived(fileQuery.get("path") ?? query.get("path") ?? "");
  const selectedFilePath = $derived(fileQuery.get("file") ?? "");
  const readingHref = $derived(ownPage(query.get("readingFrom") || fileQuery.get("readingFrom")));
  const reviewHref = $derived(ownPage(query.get("reviewFrom") || fileQuery.get("reviewFrom")));
  const back = $derived(wayBack({ pathname: "/library/" + normalizedRoute, searchParams: query }));
  const returnTo = $derived(
    inFiles
      ? filesHref({ bundle: fileBundle, path: filePath, file: selectedFilePath, ref, open: !!ref }, readingHref)
      : back.href || searchHref(resultContext(query)),
  );
  const crumbs = $derived([{ label: back.label, href: appHref(returnTo) }]);
  const currentHref = $derived("/library/" + normalizedRoute + (query.size ? "?" + query : ""));
  const activeLocation = $derived(locatedRef === ref ? loadedAsset?.location : null);
  const folderHref = $derived(
    activeLocation
      ? filesHref(
          { bundle: activeLocation.bundle, path: activeLocation.parent, file: activeLocation.path },
          inFiles ? readingHref : currentHref,
        )
      : "",
  );
  // The address decides what is shown. When it changes, the search, the open asset and the comparison are brought in
  // line with it before the page updates, so nothing is drawn for the new address from the state of the one before.
  $effect.pre(() => {
    if (currentHref === observed) return;
    observed = currentHref;
    untrack(synchronize);
  });
  // Bundles were added, removed, renamed or reindexed: the results read before are searched again.
  $effect.pre(() => {
    if (seenRevision === bundleRevision) return;
    seenRevision = bundleRevision;
    untrack(() => search.refresh());
  });
  function withReview(href: string) {
    if (!reviewHref || !href) return href;
    const [base, params = ""] = href.split("?"),
      next = new URLSearchParams(params);
    next.set("reviewFrom", reviewHref);
    return base + "?" + next;
  }
  function synchronize() {
    if (ref !== lastRef) {
      loadedAsset = null;
      locatedRef = "";
    }
    // Back from an asset, its row gets the focus. An asset opened from the list is remembered for that.
    if (lastRef && !ref && !inFiles) search.opened = lastRef;
    else if (ref) search.opened = "";
    lastRef = ref;
    error = null;
    if (inFiles) {
      // A link inside a document names only the asset: the folders open at its file.
      if (normalizedRoute === "files" && ref && !selectedFilePath) void resolveLocation();
    } else if (normalizedRoute === "asset" && query.get("view") === "files") void resolveLocation();
    else if (!inGaps && !ref && compareRefs.length < 2) {
      search.show(resultContext(query));
    }
  }
  /** After a move akm lists the links that still name the old place; a failed read is said, never shown as none. */
  async function checkMovedLinks() {
    try {
      movedLinks = await libraryRead("/assets/moved-links", {});
      movedLinksError = "";
    } catch (cause) {
      movedLinks = null;
      movedLinksError = `Could not check for links to the old place: ${(cause as Error).message}`;
    }
  }
  async function resolveLocation() {
    locationController?.abort();
    locationController = new AbortController();
    const signal = locationController.signal;
    resolvingLocation = true;
    error = null;
    try {
      const read = await libraryRead("/asset", { ref }, signal);
      if (signal.aborted) return;
      loadedAsset = read;
      locatedRef = ref;
      if (!read.location) {
        error = "This asset is not in a folder on this computer, so Files cannot show it.";
        return;
      }
      const location = read.location;
      const destination = new URLSearchParams(
        filesHref({
          bundle: location.bundle,
          path: location.parent,
          file: location.path,
          ref: read.durableRef || ref,
          open: true,
        }).split("?")[1],
      );
      const origin = query.get("returnTo");
      if (origin?.startsWith("/review")) destination.set("reviewFrom", origin);
      else if (origin?.startsWith("/library/search") || origin?.startsWith("/library/asset"))
        destination.set("readingFrom", origin);
      else if (readingHref) destination.set("readingFrom", readingHref);
      await navigate("/library/files?" + destination, true);
    } catch (cause) {
      if (!signal.aborted) error = cause;
    } finally {
      if (!signal.aborted) resolvingLocation = false;
    }
  }
  export async function openSearch() {
    const left = search.hits ? search.params : resultContext(new URLSearchParams(readingHref.split("?")[1] ?? ""));
    await navigate(searchHref(left));
    await tick();
    document.querySelector<HTMLInputElement>('main input[type="search"]')?.focus();
  }
  /** Ctrl/Cmd+K returns to the search box with the results in view; the shell handles it from other sections. */
  function searchShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
    event.preventDefault();
    openSearch().catch((cause) => (error = cause));
  }
  function receiveAsset(read: AssetRead) {
    loadedAsset = read;
    locatedRef = ref;
  }
  /** The search with these assets chosen: one waits for the second, and two are compared. */
  function compare(refs: string[]) {
    const params = inFiles ? new URLSearchParams() : resultContext(query);
    for (const chosen of refs) params.append("compare", chosen);
    void navigate(searchHref(params));
  }
  function changed() {
    mutationRevision++;
    search.refresh();
  }
  function navigateFiles(location: FileLocation) {
    void navigate(withReview(filesHref(location, readingHref)));
  }
  /** A file was made: it opens in the editor, and Back returns to its folder. */
  function openCreated(created: { bundle: string; folder: string; file: string; ref: string | null }) {
    const { bundle, folder, file, ref } = created;
    return navigate(`${filesHref({ bundle, path: folder, file, ref: ref ?? "", open: true }, readingHref)}&view=edit`);
  }
  const pageHeading = () => document.querySelector<HTMLElement>("main :is(h1, h2)[tabindex]");
  /** Lists what a commit would take, from the message that a file was saved. */
  async function askToCommit(bundle: string) {
    try {
      const changes = await api("/bundles/status", { bundle });
      // The dialog gives focus back to what had it: the message with the button is gone by then.
      pageHeading()?.focus({ preventScroll: true });
      if (changes.uncommitted) committing = changes;
      else showToast({ kind: "info", title: "Nothing to commit" });
    } catch (cause) {
      showToast({ kind: "error", title: "Git could not be read", detail: explain(cause).message });
    }
  }
  /** A file was saved. One that became an asset, or that akm no longer reads as the asset it was, opens as what it is now. */
  function savedFile(at: { bundle: string; file: string }, unchanged: boolean, found: string | null) {
    const git = bundles.find((entry) => entry.name === at.bundle)?.git;
    showToast(
      unchanged
        ? { kind: "info", title: "No changes to save" }
        : {
            title: "Changes saved",
            ...(git && !git.error ? { action: { label: "Commit…", run: () => askToCommit(at.bundle) } } : {}),
          },
    );
    changed();
    if (found !== (ref ? (loadedAsset?.durableRef ?? ref) : null))
      void navigate(
        withReview(filesHref({ ...at, path: parentPath(at.file), ref: found ?? "", open: true }, readingHref)),
        true,
      );
  }
  async function savedSensitive(saved: { bundle: string; file: string; ref: string; warnings: string[] }) {
    showToast({ title: `${saved.file.split("/").at(-1)} created` });
    writeWarnings = saved.warnings;
    mutationRevision++;
    await navigate(
      filesHref({
        bundle: saved.bundle,
        path: saved.file.split("/").slice(0, -1).join("/"),
        file: saved.file,
        open: true,
      }),
    );
  }
  onDestroy(() => {
    search.stop();
    locationController?.abort();
  });
</script>

<svelte:window onkeydown={searchShortcut} />
{#each writeWarnings as warning}<p class="notice notice-warn">{warning}</p>{/each}
{#if error}<ErrorBlock title="This asset could not open" {error}
    >{#if query.get("view") === "files" && !resolvingLocation}<a
        class="btn btn-secondary"
        href={appHref("/library/asset?ref=" + encodeURIComponent(ref))}>Read it in Search</a
      >{/if}</ErrorBlock
  >{/if}
{#if movedLinksError}<p class="notice notice-warn" role="alert">{movedLinksError}</p>{/if}
<div class="moved" aria-live="polite">
  {#if movedLinks}{#key movedChecks}<MovedLinks
        report={movedLinks}
        onUpdated={() => {
          mutationRevision++;
          void checkMovedLinks();
          // The button is about to go.
          const next = document.querySelector<HTMLElement>(".files-content") ?? pageHeading();
          next?.focus({ preventScroll: true });
        }}
      />{/key}{/if}
</div>

{#if inFiles}
  <LibraryFiles
    {bundles}
    viewState={filesViewState}
    bundleName={fileBundle}
    path={filePath}
    file={selectedFilePath}
    writing={newSensitive || editing}
    documentOnly={editing}
    documentOpen={newSensitive || !!ref || fileQuery.get("open") === "1"}
    revision={bundleRevision + mutationRevision}
    onNavigate={navigateFiles}
    onSearch={(name) => navigate(searchHref(new URLSearchParams({ bundle: name })))}
    onCreated={openCreated}
    onChanged={(change) => {
      mutationRevision++;
      if (change?.moved) {
        movedChecks++;
        void checkMovedLinks();
      }
    }}
  >
    {#snippet actions()}<div class="files-actions">
        {#if reviewHref}<a href={appHref(reviewHref)}>Back to review</a>{:else if readingHref}<a
            href={appHref(readingHref)}>Back to the asset</a
          >{/if}
      </div>{/snippet}
    {#snippet children({ selectedFile, loading: folderLoading, error: folderError })}<section
        class="inspector files-inspector"
        aria-label="Asset workspace"
      >
        {#if newSensitive}
          {#key query.get("kind")}<SensitiveEditor
              creating
              type={query.get("kind") === "secret" ? "secret" : "env"}
              named={query.get("name") ?? ""}
              bundle={fileBundle}
              {bundles}
              onSaved={savedSensitive}
              onCancel={() => navigate(ownPage(query.get("returnTo")) || "/library/files")}
            />{/key}
        {:else if ref}
          {#key bundleRevision}<LibraryAsset
              {ref}
              returnTo={withReview(filesHref({ bundle: fileBundle, path: filePath }, readingHref))}
              {bundles}
              mode="files"
              filesHref={folderHref}
              {readingHref}
              onLoaded={receiveAsset}
              onCompare={(chosen) => compare([chosen])}
              onComparePair={compare}
              onChanged={changed}
              onSaved={savedFile}
            />{/key}
        {:else if selectedFile?.protected}
          {#key fileBundle + ":" + selectedFilePath}<SensitiveAsset
              bundle={fileBundle}
              file={selectedFilePath}
              onChanged={() => mutationRevision++}
            />{/key}
        {:else if folderError && !(folderError instanceof ApiError && folderError.code === "FILE_NOT_FOUND")}<ErrorBlock
            title="The folder could not load"
            error={folderError}
          />
          <a href={appHref(withReview(filesHref({ bundle: fileBundle, path: filePath }, readingHref)))}
            >Back to folder</a
          >
        {:else if folderLoading}<Loading label="Opening the file…" />
        {:else if selectedFile?.unavailable}<PageHeader level={2} title={selectedFile.name} />
          <p class="notice">{selectedFile.unavailable}</p>
        {:else if selectedFile && selectedFile.assets.length > 1}<PageHeader level={2} title={selectedFile.name}
            >{plural(selectedFile.assets.length, "asset")} in this file</PageHeader
          >
          <ul class="asset-choices">
            {#each selectedFile.assets as { ref: choice }}<li>
                <a
                  href={appHref(
                    withReview(
                      filesHref(
                        { bundle: fileBundle, path: filePath, file: selectedFile.path, ref: choice, open: true },
                        readingHref,
                      ),
                    ),
                  )}>{choice}</a
                >
              </li>{/each}
          </ul>
        {:else if selectedFile}
          {#key fileBundle + ":" + selectedFilePath}<LibraryFile
              bundle={fileBundle}
              file={selectedFilePath}
              onSaved={savedFile}
            />{/key}
        {:else}
          <!-- Without the file its folder is the place to go on, and without that one the bundle. -->
          {@const folder = folderError ? "" : filePath}
          <ErrorBlock title="This file no longer exists" error="It may have been moved, renamed or deleted."
            ><a
              class="btn btn-secondary"
              href={appHref(withReview(filesHref({ bundle: fileBundle, path: folder }, readingHref)))}
              >Open {folder.split("/").at(-1) || fileBundle}</a
            ></ErrorBlock
          >{/if}
      </section>{/snippet}
  </LibraryFiles>
{:else if normalizedRoute === "asset" && query.get("view") === "files"}
  {#if resolvingLocation}<Loading label="Opening the asset’s folder…" />{/if}
{:else if ref}
  <Beside
    label="Search results"
    wide
    under={false}
    items={search.hits?.some((hit) => matchesAssetRef(hit, ref, defaultBundle))
      ? search.hits.map((hit) => ({
          href: appHref(searchHref(resultContext(query), hit.ref)),
          title: title(hit),
          note: typeTitle(hit.type ?? ""),
          current: matchesAssetRef(hit, ref, defaultBundle),
        }))
      : []}
  >
    <section class="inspector" aria-label="Asset workspace">
      <LibraryAsset
        {ref}
        {returnTo}
        {crumbs}
        {bundles}
        mode="search"
        filesHref={folderHref}
        onLoaded={receiveAsset}
        onCompare={(chosen) => compare([chosen])}
        onComparePair={compare}
        onChanged={changed}
        onSaved={savedFile}
        match={search.hits?.find((hit) => matchesAssetRef(hit, ref, defaultBundle)) ?? null}
      />
    </section>
  </Beside>
{:else if compareRefs.length > 1}
  <section class="inspector" aria-label="Asset workspace">
    <LibraryCompare
      refs={compareRefs.slice(0, 2)}
      {crumbs}
      href={(chosen) => (back.href ? assetHref(chosen, back.href) : searchHref(resultContext(query), chosen))}
    />
  </section>
{:else if inGaps}<LibraryGaps onCreate={(topic) => (missing = topic)} />
{:else}<LibrarySearch
    {search}
    {bundles}
    choosing={query.has("compare") ? compareRefs : null}
    onCreate={(topic) => (missing = topic)}
  />{/if}
{#if committing}<CommitDialog
    changes={committing}
    onDone={() => {
      committing = null;
      void refreshBundles().catch(() => undefined);
    }}
    onCancel={() => (committing = null)}
  />{/if}
{#if missing !== null}<CreateAsset
    {bundles}
    bundle={defaultWriteTarget}
    topic={missing}
    onCreated={(created) => {
      missing = null;
      void openCreated(created);
    }}
    onCancel={() => (missing = null)}
  />{/if}

<style>
  /* On a phone the page has scrolled to the file that was renamed, so what can be updated comes along. */
  @media (width < 48rem) {
    .moved:has(:global(button)) {
      position: sticky;
      inset-block-start: var(--space-2);
      z-index: 10;
    }
  }
  .inspector {
    min-width: 0;
    margin-block-start: 0;
  }
  .files-inspector {
    padding: var(--space-5) calc(var(--space-5) - var(--scrollbar)) var(--space-5) var(--space-5);
  }
  .files-actions {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    margin-left: auto;
    font-size: var(--text-s);
  }
  .asset-choices {
    padding-left: var(--space-4);
  }
  .asset-choices li {
    margin: var(--space-3) 0;
    overflow-wrap: anywhere;
  }
  @media (width < 48rem) {
    .files-inspector {
      padding: var(--space-5) var(--space-4);
    }
    .files-actions {
      font-size: var(--text-xs);
    }
  }
</style>
