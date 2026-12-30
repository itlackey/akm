<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import { appHref } from "../../../../lib/client";
  import AssetPage from "../../../../lib/AssetPage.svelte";
  import ErrorBlock from "../../../../lib/ui/ErrorBlock.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const ref = $derived(page.url.searchParams.get("ref") ?? "");
  const asset = $derived(data.document?.current?.asset);
</script>

{#if page.url.searchParams.get("view") === "files" && asset && !asset.redacted && !asset.location}<ErrorBlock
    title="This asset could not open"
    error="This asset is not in a folder on this computer, so Files cannot show it."
    ><a class="btn btn-secondary" href={appHref("/library/asset?ref=" + encodeURIComponent(ref))}>Read it in Search</a
    ></ErrorBlock
  >{:else if data.document && data.improve}<AssetPage
    document={data.document}
    improve={data.improve}
    view={data.view}
    query={page.url.searchParams}
  />{/if}
