<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import { filesHref } from "../../../lib/library-files-model";
  import { appHref } from "../../../lib/client";
  import LibraryMap from "../../../lib/LibraryMap.svelte";
  import { workspace } from "../../../lib/state/workspace.svelte";
  import PageHeader from "../../../lib/ui/PageHeader.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const first = $derived(
    (workspace.bundles.find((b) => b.default) ?? workspace.bundles.find((b) => b.enabled))?.name ?? "",
  );
</script>

<div class="library-page">
  <PageHeader
    title="Library"
    tabs={[
      { name: "Search", href: appHref("/library/search") },
      { name: "Files", href: appHref(filesHref({ bundle: first, path: "" })) },
      { name: "Map", href: appHref("/library/map") },
    ]}
    current="Map"
  />
  <LibraryMap {...data} query={page.url.searchParams} />
</div>
