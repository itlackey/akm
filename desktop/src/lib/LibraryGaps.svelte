<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Answer } from "./answers.svelte";
  import { appHref, type StateResult } from "./client";
  import { number, plural } from "./format";
  import { searchHref } from "./library-model";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { rowLinks } from "./ui/row-links";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";
  import Unread from "./ui/Unread.svelte";
  let {
    found: answer,
    onCreate,
  }: {
    found: Answer<StateResult<"/search/misses">>;
    /** Writes the asset a search did not find. */
    onCreate: (topic: string) => void;
  } = $props();
  const found = $derived(answer.current);
  let shown = $state(50);
</script>

<PageHeader title="Searches with no results" crumbs={[{ label: "Search", href: appHref("/library/search") }]}>
  {#if found?.searches}<span>
      {number(found.foundNothing)} of {plural(found.searches, "search", "searches")} in the last 30 days
    </span>{/if}
</PageHeader>
{#if found && answer.error}<ErrorBlock
    title="The searches could not load"
    error={answer.error}
    retry={() => answer.refresh()}
  />{/if}
{#if !found}<Unread {answer} title="The searches could not load" label="Loading searches with no results…" rows={8} />
{:else if !found.misses.length}<Empty
    text={found.searches ? "Every search in the last 30 days had results." : "No searches in the last 30 days."}
  />
{:else}<div class="table-wrap">
    <table {@attach rowLinks}>
      <caption>Searches with no results</caption>
      <thead>
        <tr>
          <th scope="col">Search</th><th scope="col" class="num times">Times</th><th scope="col" class="last">
            Last searched
          </th><th class="create"><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {#each found.misses.slice(0, shown) as miss (miss.query)}<tr>
            <th scope="row" class="wrap">
              <a href={appHref(searchHref(new URLSearchParams({ q: miss.query })))}>{miss.query}</a><span
                class="row-more when"
              >
                {miss.count === 1 ? "Searched once," : `Searched ${plural(miss.count, "time")}, last`}
                <Time value={miss.lastAt} />
              </span>
            </th><td class="num times">{number(miss.count)}</td><td class="last"><Time value={miss.lastAt} /></td><td
              class="create"
            >
              <button
                type="button"
                class="btn-quiet"
                aria-label={`Create asset for ${miss.query}`}
                onclick={() => onCreate(miss.query)}
              >
                Create asset
              </button>
            </td>
          </tr>{/each}
      </tbody>
    </table>
  </div>
  {#if found.misses.length > 50}<ShowMore
      bind:shown
      total={found.misses.length}
      one="search"
      many="searches"
    />{/if}{/if}

<style>
  /* The button's own space puts its text on the edge; the row keeps the height of the others. */
  .create {
    inline-size: 0;
    padding-block: 0;
    vertical-align: middle;
    white-space: nowrap;
  }
  .when {
    display: none;
  }
  @media (width >= 48rem) {
    table {
      table-layout: fixed;
    }
    .times {
      inline-size: 12%;
    }
    .last {
      inline-size: 25%;
      padding-inline-start: var(--space-7);
    }
    .create {
      inline-size: 16%;
      text-align: end;
    }
  }
  @media (width < 48rem) {
    .times,
    .last {
      display: none;
    }
    .when {
      display: block;
    }
  }
</style>
