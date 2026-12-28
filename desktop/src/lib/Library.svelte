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
  import LibraryEditor from "./LibraryEditor.svelte";
  import LibraryFile from "./LibraryFile.svelte";
  import SensitiveAsset from "./SensitiveAsset.svelte";
  import SensitiveEditor from "./SensitiveEditor.svelte";
  import LibraryFiles from "./LibraryFiles.svelte";
  import LibraryCompare from "./LibraryCompare.svelte";
  import LibraryGaps from "./LibraryGaps.svelte";
  import LibrarySearch from "./LibrarySearch.svelte";
  import MovedLinks from "./MovedLinks.svelte";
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
    localFileRevision = $state(0),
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
  const editing = $derived(normalizedRoute === "edit");
  const newSensitive = $derived(normalizedRoute === "new-sensitive");
  const inFiles = $derived(normalizedRoute === "files" || editing || newSensitive);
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
  /** The page outside Files that Edit was pressed on. */
  const editedFrom = $derived(editing ? ownPage(query.get("readingFrom")) : "");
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
  const sourceHref = $derived(
    activeLocation
      ? filesHref(
          {
            bundle: activeLocation.bundle,
            path: activeLocation.parent,
            file: activeLocation.path,
            ref: loadedAsset?.durableRef || ref,
            open: true,
          },
          inFiles ? readingHref : currentHref,
        )
      : inFiles
        ? returnTo
        : "",
  );
  const editHref = $derived(
    sourceHref
      ? "/library/edit?" +
          new URLSearchParams({
            ref: loadedAsset?.durableRef || ref,
            returnTo: withReview(sourceHref),
            // The page Edit is on, which Save and Close return to. In Files that is the file, which `returnTo` names.
            ...(inFiles ? {} : { readingFrom: currentHref }),
          })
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
      if (query.has("saved")) localFileRevision++;
      if (editing && ref && !parseFilesHref(query.get("returnTo"))) void resolveLocation(true);
      // A link inside a document names only the asset: the folders open at its file.
      else if (normalizedRoute === "files" && ref && !selectedFilePath) void resolveLocation(false);
    } else if (normalizedRoute === "asset" && query.get("view") === "files") void resolveLocation(false);
    else if (!inGaps && !ref && compareRefs.length < 2) {
      search.show(resultContext(query));
      if (query.has("saved")) search.load();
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
  async function resolveLocation(edit: boolean) {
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
        if (!edit) error = "This asset is not in a folder on this computer, so Files cannot show it.";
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
      const href = "/library/files?" + destination;
      await navigate(
        edit
          ? "/library/edit?" +
              new URLSearchParams({
                ref,
                returnTo: href,
                ...(origin?.startsWith("/library/search") ? { readingFrom: origin } : {}),
              })
          : href,
        true,
      );
    } catch (cause) {
      // The editor opens without a folder too, and says itself what it could not read.
      if (!signal.aborted && !edit) error = cause;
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
    return navigate(
      "/library/edit?" +
        new URLSearchParams({
          ...(created.ref ? { ref: created.ref } : { bundle: created.bundle, file: created.file }),
          returnTo: filesHref(
            {
              bundle: created.bundle,
              path: created.folder,
              file: created.file,
              ...(created.ref ? { ref: created.ref, open: true } : { open: true }),
            },
            readingHref,
          ),
        }),
    );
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
  async function savedAsset(savedRef: string, unchanged: boolean, saved?: { bundle: string; file: string }) {
    const owner = saved?.bundle ?? fileBundle,
      git = bundles.find((entry) => entry.name === owner)?.git;
    showToast(
      unchanged
        ? { kind: "info", title: "No changes to save" }
        : {
            title: "Changes saved",
            ...(git && !git.error ? { action: { label: "Commit…", run: () => askToCommit(owner) } } : {}),
          },
    );
    // Each of these takes the editor's place, so that Back does not open it again.
    if (query.get("file")) {
      const params = new URLSearchParams((query.get("returnTo") ?? "").split("?")[1]);
      params.set("saved", unchanged ? "unchanged" : "1");
      await navigate("/library/files?" + params, true);
      return;
    }
    // The saved file opens where it is. When akm indexes it as an asset it opens as that asset; a file akm could not
    // read as one (it dropped out of the index) opens as a file, which says why.
    let href: string;
    if (saved) {
      const folder = parentPath(saved.file);
      const entry = (await libraryRead("/bundles/files", { bundle: saved.bundle, path: folder })).entries.find(
        (listed) => listed.path === saved.file,
      );
      if (editedFrom && entry?.assets.length === 1) {
        search.refresh();
        await navigate(editedFrom, true);
        return;
      }
      href = filesHref(
        {
          bundle: saved.bundle,
          path: folder,
          file: saved.file,
          ...(entry?.assets.length === 1 ? { ref: entry.assets[0].ref } : {}),
          open: true,
        },
        readingHref,
      );
    } else href = filesHref({ bundle: fileBundle, path: filePath, ref: savedRef, open: true }, readingHref);
    const params = new URLSearchParams(href.split("?")[1]);
    params.set("saved", unchanged ? "unchanged" : "1");
    await navigate(withReview("/library/files?" + params), true);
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
    writing={editing || newSensitive}
    documentOpen={editing || newSensitive || !!ref || fileQuery.get("open") === "1"}
    revision={bundleRevision + localFileRevision + mutationRevision}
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
        {#if reviewHref}<a href={appHref(reviewHref)}>Back to review</a>{:else if readingHref && !editing}<a
            href={appHref(readingHref)}>Back to the asset</a
          >{/if}
      </div>{/snippet}
    {#snippet children({ selectedFile, loading: folderLoading, error: folderError })}<section
        class="inspector files-inspector"
        class:editing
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
        {:else if editing && resolvingLocation}
          <!-- The address is about to name the file's folder. An editor with a restored draft would ask about leaving it. -->
          <Loading label="Opening the editor…" />
        {:else if editing}
          {#key normalizedRoute + ":" + ref + ":" + query.get("file")}<LibraryEditor
              {ref}
              file={normalizedRoute === "edit" && !ref && query.get("file")
                ? { bundle: fileBundle, path: query.get("file")! }
                : undefined}
              returnTo={withReview(returnTo)}
              cancelHref={editedFrom || (query.get("file") && ownPage(query.get("returnTo"))) || withReview(returnTo)}
              {readingHref}
              onSaved={savedAsset}
            />{/key}
        {:else if ref}
          {#key bundleRevision + ":" + localFileRevision}<LibraryAsset
              {ref}
              returnTo={withReview(filesHref({ bundle: fileBundle, path: filePath }, readingHref))}
              {bundles}
              mode="files"
              filesHref={folderHref}
              {editHref}
              {readingHref}
              onLoaded={receiveAsset}
              onCompare={(chosen) => compare([chosen])}
              onComparePair={compare}
              onChanged={changed}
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
          {#key fileBundle + ":" + selectedFilePath + ":" + localFileRevision}<LibraryFile
              bundle={fileBundle}
              file={selectedFilePath}
              returnTo={currentHref}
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
  <div class="reading">
    {#if search.hits?.some((hit) => matchesAssetRef(hit, ref, defaultBundle))}<nav
        class="results"
        aria-label="Search results"
      >
        <ul class="plain">
          {#each search.hits as hit (hit.ref)}<li>
              <a
                href={appHref(searchHref(resultContext(query), hit.ref))}
                aria-current={matchesAssetRef(hit, ref, defaultBundle) ? "page" : undefined}
                >{title(hit)}<span>{typeTitle(hit.type ?? "")}</span></a
              >
            </li>{/each}
        </ul>
      </nav>{/if}
    <section class="inspector" aria-label="Asset workspace">
      <LibraryAsset
        {ref}
        {returnTo}
        {crumbs}
        {bundles}
        mode="search"
        filesHref={folderHref}
        {editHref}
        onLoaded={receiveAsset}
        onCompare={(chosen) => compare([chosen])}
        onComparePair={compare}
        onChanged={changed}
        match={search.hits?.find((hit) => matchesAssetRef(hit, ref, defaultBundle)) ?? null}
      />
    </section>
  </div>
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
  /* On a large screen the results stay beside the asset that was opened from them. */
  .results {
    display: none;
  }
  @container page (width >= 100rem) {
    .reading:has(> .results) {
      display: grid;
      grid-template-columns: 20rem minmax(0, 1fr);
      gap: var(--space-6);
    }
    .results {
      display: block;
      position: sticky;
      inset-block-start: 0;
      align-self: start;
      block-size: 100dvh;
      margin-block: calc(-1 * var(--space-5)) calc(-1 * var(--space-7));
      margin-inline-start: calc(-1 * var(--page-inset));
      padding: var(--space-3);
      border-inline-end: 1px solid var(--border);
      overflow-y: auto;
      & a {
        display: block;
        padding: var(--space-2) var(--space-3);
        border-radius: var(--radius-small);
        color: var(--text);
        overflow-wrap: anywhere;
        text-decoration: none;
        &:hover {
          background: var(--surface-2);
        }
        &[aria-current="page"] {
          background: var(--accent-bg);
          font-weight: var(--weight-medium);
        }
      }
      & span {
        display: block;
        color: var(--muted);
        font-size: var(--text-xs);
        font-weight: normal;
      }
    }
  }
  .files-inspector {
    padding: var(--space-5) calc(var(--space-5) - var(--scrollbar)) var(--space-5) var(--space-5);
  }
  @media (width >= 48rem) {
    .files-inspector.editing {
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      block-size: 100%;
    }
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
