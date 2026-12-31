<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Answer } from "./answers.svelte";
  import { appHref, assetSource } from "./client";
  import { nameTitle } from "./format";
  import { type AssetRead, documentTitle } from "./library-model";
  import Diff from "./Diff.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Unread from "./ui/Unread.svelte";
  let {
    refs,
    answers,
    crumbs,
    href,
  }: {
    /** The two assets. */
    refs: string[];
    answers: Answer<AssetRead>[];
    /** The way back. */
    crumbs: { label: string; href: string }[];
    /** Opens one of them. */
    href: (ref: string) => string;
  } = $props();
  const read = $derived(answers.map((answer) => answer.current));
  const failed = $derived(answers.find((answer) => answer.error));
  const unread = $derived(answers.find((answer) => !answer.current));
  const names = $derived(refs.map((ref, i) => (read[i]?.asset ? documentTitle(read[i].asset) : nameTitle(ref))));
</script>

<PageHeader title="Compare assets" {crumbs}>
  {#each refs as ref, i (i)}<span
      ><a href={appHref(href(ref))}>{names[i]}</a>{#if read[i] && !read[i].redacted}{" "}in {read[i].bundle ??
          "this library"}{/if}</span
    >{/each}
</PageHeader>
{#if failed && !unread}<ErrorBlock
    title="The assets could not be read again"
    error={failed.error}
    retry={() => failed.refresh()}
  />{/if}
{#if unread}<Unread
    answer={failed ?? unread}
    title="The assets could not be compared"
    label="Loading both assets…"
    rows={10}
  />
{:else if read.some((asset) => asset?.redacted)}<Empty text="Sensitive values cannot be compared." />
{:else}<Diff
    before={assetSource(read[0]?.asset)}
    after={assetSource(read[1]?.asset)}
    beforeLabel={names[0]}
    afterLabel={names[1]}
  />{/if}
