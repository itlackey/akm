<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick, type Snippet } from "svelte";
  import { onNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import { ahead } from "../../lib/answers.svelte";
  import { appHref, appPath } from "../../lib/client";
  import CommitDialog from "../../lib/CommitDialog.svelte";
  import { filesHref } from "../../lib/library-files-model";
  import { resultContext, searchHref } from "../../lib/library-model";
  import { explain } from "../../lib/messages";
  import { navigate } from "../../lib/navigation";
  import { ownPage, sectionHead } from "../../lib/page-title";
  import { editorCode, filesChanged, library } from "../../lib/state/library.svelte";
  import { showToast } from "../../lib/state/toasts.svelte";
  import { workspace } from "../../lib/state/workspace.svelte";
  import PageHeader from "../../lib/ui/PageHeader.svelte";

  let { children }: { children: Snippet } = $props();
  const query = $derived(page.url.searchParams);
  const view = $derived(appPath(page.url.pathname).split("/")[2] ?? "");
  const inFiles = $derived(view === "files" || view === "new-sensitive");
  const tab = $derived(inFiles ? "files" : view === "map" ? "map" : "search");
  // An asset being read or edited, a comparison and the searches with no results are pages of their own, with a way back.
  const section = $derived(
    tab !== "search" ||
      (view === "search" &&
        !query.has("ref") &&
        query.getAll("compare").filter(Boolean).length !== 2 &&
        query.get("tab") !== "misses"),
  );
  const here = $derived(appPath(page.url.pathname) + page.url.search);
  // Each tab returns to the search, the folder or the map it was left at. This page stays while the views change.
  const left = $state({ search: "", files: "", map: "" });
  onNavigate(() => {
    if (section && view !== "new-sensitive") left[tab] = here;
  });
  const firstFolder = $derived(
    filesHref({
      bundle: (workspace.bundles.find((b) => b.default) ?? workspace.bundles.find((b) => b.enabled))?.name ?? "",
      path: "",
    }),
  );
  const open = $derived({
    search: left.search || "/library/search",
    files: left.files || firstFolder,
    map: left.map || "/library/map",
    ...(section && { [tab]: here }),
  });
  const head = $derived({
    ...sectionHead("library", `/library/${tab}`),
    tabs: [
      { name: "Search", href: appHref(open.search) },
      { name: "Files", href: appHref(open.files) },
      { name: "Map", href: appHref(open.map), ahead: () => ahead("/graph") },
    ],
  });

  // The editor is most of the application's code: read while nobody waits for it, so that Edit does not have to.
  onMount(() => {
    (window.requestIdleCallback ?? setTimeout)(() => {
      if (!editorCode.current) void editorCode.revisit();
    });
  });

  /** Ctrl/Cmd+K returns to the search box with the results in view; the shell handles it from other sections. */
  async function searchShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
    event.preventDefault();
    const readingFrom = new URLSearchParams(ownPage(query.get("readingFrom")).split("?")[1]);
    try {
      await navigate(
        left.search || (tab === "search" && section) ? open.search : searchHref(resultContext(readingFrom)),
      );
      await tick();
      document.querySelector<HTMLInputElement>('main input[type="search"]')?.focus();
    } catch (cause) {
      showToast({ kind: "error", title: "Search could not open", detail: explain(cause).message });
    }
  }
</script>

<svelte:window onkeydown={searchShortcut} />
<div class={["library-page", { "in-files": inFiles }]}>
  {#if section}<PageHeader {...head} />{/if}
  {@render children()}
</div>
{#if library.committing}<CommitDialog
    changes={library.committing}
    onDone={() => {
      void filesChanged(library.committing?.name);
      library.committing = null;
    }}
    onCancel={() => (library.committing = null)}
  />{/if}

<style>
  /* The folder tree and the open file fill the window and scroll on their own, right under the tabs. */
  @media (width >= 48rem) {
    .in-files {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-block-size: 0;
    }
  }
  .in-files > :global(.page-header) {
    margin-block-end: 0;
  }
</style>
