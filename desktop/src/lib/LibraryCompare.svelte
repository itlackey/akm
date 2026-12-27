<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import { appHref, assetSource } from "./client";
  import { nameTitle } from "./format";
  import { documentTitle, libraryRead } from "./library-model";
  import type { AssetRead } from "./library-model";
  import Diff from "./Diff.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  let {
    refs,
    backHref,
    href,
  }: {
    /** The two assets. */
    refs: string[];
    backHref: string;
    /** Opens one of them. */
    href: (ref: string) => string;
  } = $props();
  let read = $state<AssetRead[] | null>(null),
    error = $state<unknown>(null);
  let controller: AbortController | undefined;
  const pair = $derived(refs.join("\n"));
  const names = $derived(refs.map((ref, i) => (read?.[i]?.asset ? documentTitle(read[i].asset) : nameTitle(ref))));
  $effect.pre(() => {
    void pair;
    untrack(() => void load());
    return () => controller?.abort();
  });
  async function load() {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    read = null;
    error = null;
    try {
      const both = await Promise.all(refs.map((ref) => libraryRead("/asset", { ref }, signal)));
      if (!signal.aborted) read = both;
    } catch (cause) {
      if (!signal.aborted) error = cause;
    }
  }
</script>

<PageHeader title="Compare assets" crumbs={[{ label: "Search results", href: appHref(backHref) }]}>
  {#each refs as ref, i (i)}<span
      ><a href={appHref(href(ref))}>{names[i]}</a>{#if read?.[i] && !read[i].redacted}{" "}in {read[i].bundle ??
          "this library"}{/if}</span
    >{/each}
</PageHeader>
{#if error}<ErrorBlock title="The assets could not be compared" {error} retry={load} />
{:else if !read}<Loading label="Loading both assets…" rows={10} />
{:else if read.some((asset) => asset.redacted)}<Empty text="Sensitive values cannot be compared." />
{:else}<Diff
    before={assetSource(read[0].asset)}
    after={assetSource(read[1].asset)}
    beforeLabel={names[0]}
    afterLabel={names[1]}
  />{/if}
