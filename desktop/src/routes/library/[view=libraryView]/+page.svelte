<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import { appHref, appPath } from "../../../lib/client";
  import Library from "../../../lib/Library.svelte";
  import { filesHref } from "../../../lib/library-files-model";
  import LibraryMap from "../../../lib/LibraryMap.svelte";
  import { workspace } from "../../../lib/state/workspace.svelte";
  import PageHeader from "../../../lib/ui/PageHeader.svelte";

  const view = $derived(page.params.view ?? "search");
  const query = $derived(new URLSearchParams(page.url.search));
  const inFiles = $derived(["files", "new-sensitive"].includes(view));
  // An asset being read or edited, a comparison and the searches with no results are pages of their own, with a way back.
  const section = $derived(
    inFiles ||
      view === "map" ||
      (!["asset", "edit"].includes(view) &&
        !query.has("ref") &&
        query.getAll("compare").filter(Boolean).length !== 2 &&
        query.get("tab") !== "misses"),
  );
  // Each tab returns to the search, the folder or the map it was left at. This page stays while the views change.
  let last = $state({ search: "/library/search", files: "", map: "/library/map" });
  $effect.pre(() => {
    const here = appPath(page.url.pathname) + page.url.search;
    if (view === "files") last.files = here;
    else if (view === "map") last.map = here;
    else if (view === "search" && section) last.search = here;
  });
  const firstFolder = $derived(
    filesHref({
      bundle: (workspace.bundles.find((b) => b.default) ?? workspace.bundles.find((b) => b.enabled))?.name ?? "",
      path: "",
    }),
  );
</script>

<div class="library-page" class:in-files={inFiles}>
  {#if section}<PageHeader
      title="Library"
      tabs={[
        { name: "Search", href: appHref(last.search) },
        { name: "Files", href: appHref(last.files || firstFolder) },
        { name: "Map", href: appHref(last.map) },
      ]}
      current={inFiles ? "Files" : view === "map" ? "Map" : "Search"}
    />{/if}
  {#if view === "map"}<LibraryMap {query} />{:else}<Library
      route={view}
      {query}
      bundles={workspace.bundles}
      defaultWriteTarget={workspace.defaultWriteTarget}
      bundleRevision={workspace.bundleRevision}
    />{/if}
</div>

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
