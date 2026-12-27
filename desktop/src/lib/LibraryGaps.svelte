<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { appHref, type StateResult, stateUnavailableText } from "./client";
  import { number, plural } from "./format";
  import { libraryRead, searchHref } from "./library-model";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";
  let {
    onCreate,
  }: {
    /** Writes the asset a search did not find. */
    onCreate: (topic: string) => void;
  } = $props();
  let found = $state<StateResult<"/search/misses"> | null>(null),
    error = $state<unknown>(null),
    shown = $state(50);
  const controller = new AbortController();
  async function load() {
    error = null;
    try {
      const read = await libraryRead("/search/misses", { since: "30d" }, controller.signal);
      if (!read.available) throw new Error(stateUnavailableText(read));
      found = read;
    } catch (cause) {
      if (!controller.signal.aborted) error = cause;
    }
  }
  onMount(() => {
    void load();
    return () => controller.abort();
  });
</script>

<PageHeader title="Searches with no results" crumbs={[{ label: "Search", href: appHref("/library/search") }]}>
  {#if found?.searches}<span
      >{number(found.foundNothing)} of {plural(found.searches, "search", "searches")} in the last 30 days</span
    >{/if}
</PageHeader>
{#if error}<ErrorBlock title="The searches could not load" {error} retry={load} />
{:else if !found}<Loading label="Loading searches with no results…" rows={8} />
{:else if !found.misses.length}<Empty
    text={found.searches ? "Every search in the last 30 days had results." : "No searches in the last 30 days."}
  />
{:else}<ul class="plain" aria-label="Searches with no results">
    {#each found.misses.slice(0, shown) as miss (miss.query)}<li>
        <a href={appHref(searchHref(new URLSearchParams({ q: miss.query })))}>{miss.query}</a>
        <span class="when"
          >{miss.count === 1 ? "Searched once," : `Searched ${plural(miss.count, "time")}, last`}
          <Time value={miss.lastAt} /></span
        >
        <button
          type="button"
          class="btn-quiet"
          aria-label={`Create asset for ${miss.query}`}
          onclick={() => onCreate(miss.query)}>Create asset</button
        >
      </li>{/each}
  </ul>
  {#if found.misses.length > 50}<ShowMore
      bind:shown
      total={found.misses.length}
      one="search"
      many="searches"
    />{/if}{/if}

<style>
  ul {
    max-inline-size: var(--reading-max);
    border-block-start: 1px solid var(--border);
  }
  li {
    --control-height: var(--control-height-small);
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: var(--space-1) var(--space-5);
    padding-block: var(--space-2);
    border-block-end: 1px solid var(--border);
  }
  a {
    font-weight: var(--weight-medium);
    text-decoration: none;
    overflow-wrap: anywhere;
    &:hover {
      text-decoration: underline;
    }
  }
  .when {
    color: var(--muted);
  }
  @media (width < 48rem) {
    li {
      --control-height: 2.75rem;
      grid-template-columns: minmax(0, 1fr);
      justify-items: start;
      padding-block: var(--space-3) var(--space-1);
    }
    button {
      padding-inline: 0;
    }
  }
</style>
