<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import { appHref } from "../../../../lib/client";
  import AssetPage from "../../../../lib/AssetPage.svelte";
  import CreateAsset from "../../../../lib/CreateAsset.svelte";
  import LibraryCompare from "../../../../lib/LibraryCompare.svelte";
  import LibraryGaps from "../../../../lib/LibraryGaps.svelte";
  import { createdHref } from "../../../../lib/library-files-model";
  import { resultContext, searchHref } from "../../../../lib/library-model";
  import LibrarySearch from "../../../../lib/LibrarySearch.svelte";
  import { navigate } from "../../../../lib/navigation";
  import { wayBack } from "../../../../lib/page-title";
  import { workspace } from "../../../../lib/state/workspace.svelte";
  import { assetHref } from "../../../../lib/ui/lib.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const query = $derived(page.url.searchParams);
  const context = $derived(resultContext(query));
  const pair = $derived(query.getAll("compare").filter(Boolean));
  const back = $derived(wayBack(page.url));
  /** What a search did not find, while the form that creates it is open. */
  let missing = $state<string | null>(null);
</script>

{#if data.document && data.improve && data.view}<AssetPage
    document={data.document}
    improve={data.improve}
    view={data.view}
    {query}
  />
{:else if data.compared}<LibraryCompare
    refs={pair}
    answers={data.compared}
    crumbs={[{ label: back.label, href: appHref(back.href || searchHref(context)) }]}
    href={(chosen) => (back.href ? assetHref(chosen, back.href) : searchHref(context, chosen))}
  />
{:else if data.misses}<LibraryGaps found={data.misses} onCreate={(topic) => (missing = topic)} />
{:else if data.results}<LibrarySearch
    results={data.results}
    params={context}
    choosing={query.has("compare") ? pair : null}
    onCreate={(topic) => (missing = topic)}
  />{/if}
{#if missing !== null}<CreateAsset
    bundles={workspace.bundles}
    bundle={workspace.defaultWriteTarget}
    topic={missing}
    onCreated={(created) => {
      missing = null;
      void navigate(createdHref(created));
    }}
    onCancel={() => (missing = null)}
  />{/if}
