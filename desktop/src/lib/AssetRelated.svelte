<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { onDestroy } from "svelte";
  import type { GetResult } from "./client";
  import { libraryRead, typedLinks } from "./library-model";
  import type { Json } from "./types";
  import AssetMap from "./AssetMap.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Segmented from "./ui/Segmented.svelte";
  import { linkLabel } from "./link-kinds";
  let {
    ref,
    links,
    href,
    onCompare,
  }: {
    ref: string;
    links: unknown;
    href: (ref: string) => string;
    /** Compare this asset with the one chosen. */
    onCompare?: (refs: string[]) => void;
  } = $props();
  let view = $state("connections"),
    withSimilar = $state(false),
    scope = $state("all"),
    loading = $state(false),
    error = $state("");
  let result = $state<GetResult<"/asset/related"> | null>(null);
  let controller: AbortController;
  const connections = $derived(typedLinks(links));
  const label = (value: string) => value.split("//").at(-1) ?? value;
  async function similar() {
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    loading = true;
    error = "";
    result = null;
    try {
      const next = await libraryRead("/asset/related", { ref, scope }, signal);
      if (!signal.aborted) result = next;
    } catch (cause) {
      if (!signal.aborted) error = (cause as Error).message;
    } finally {
      if (!signal.aborted) loading = false;
    }
  }
  onDestroy(() => controller?.abort());
</script>

<Segmented
  label="Related assets"
  options={[
    { value: "connections", label: "Links" },
    { value: "map", label: "Link map" },
    { value: "similar", label: "Similar" },
  ]}
  bind:value={view}
  onchange={(next) => {
    if (next === "similar" && !result && !loading) void similar();
  }}
/>
{#if view === "connections"}
  {#if !connections.length}<Empty text="No links to or from this asset." />{/if}
  {#each connections as group}
    <section class="connection-group">
      <h4>
        {group.direction === "incoming" ? "Linked from" : "Links to"}
        <span>{linkLabel(group.kind)}{group.direction === "unresolved" ? " (missing)" : ""}</span>
      </h4>
      <ul class="related-list">
        {#each group.refs as target}
          <li>
            {#if group.direction === "unresolved"}
              <div class="missing" title={target}>
                <strong>{label(target)}</strong><span>Not found</span>
              </div>
            {:else}
              <a href={appHref(href(target))}><strong>{label(target)}</strong><span>{target.split("//")[0]}</span></a
              ><button class="btn-secondary" onclick={() => onCompare?.([ref, target])}>Compare</button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if group.total > group.refs.length}<p class="muted small">
          Showing {group.refs.length} of {group.total}.
        </p>{/if}
    </section>
  {/each}
{:else if view === "map"}
  <div class="similar-toolbar">
    <p class="muted small">What links here is on the left. What this asset links to is on the right.</p>
    <label class="map-option"
      ><input
        type="checkbox"
        bind:checked={withSimilar}
        onchange={() => {
          if (withSimilar && !result && !loading) void similar();
        }}
      />Add similar assets</label
    >
  </div>
  {#if withSimilar && loading}<Loading label="Finding similar assets…" />{/if}
  {#if withSimilar && error}<ErrorBlock title="Similar assets could not load" {error} retry={similar} />{/if}
  {#if withSimilar && result?.note}<p class="muted small">{result.note}</p>{/if}
  {#if !connections.length && !(withSimilar && result?.matches.length)}<Empty
      text="No links to or from this asset."
    />{:else}<AssetMap {ref} {connections} similar={withSimilar ? (result?.matches ?? []) : []} {href} />{/if}
{:else}
  <div class="similar-toolbar">
    <label
      >Look in<select bind:value={scope} onchange={similar}
        ><option value="all">All enabled bundles</option><option value="bundle">This bundle</option></select
      ></label
    >
  </div>
  {#if loading}<Loading label="Finding similar assets…" />
  {:else if error}<ErrorBlock title="Similar assets could not load" {error} retry={similar} />
  {:else if result}
    {#if result.note}<p class="muted small">{result.note}</p>{/if}
    {#if result.available && !result.matches.length}<Empty text="No similar assets found." />{/if}
    <ul class="related-list">
      {#each result.matches as match}
        <li>
          <a href={appHref(href(match.ref))}
            ><strong>{match.title}</strong><span>{match.type} in {match.ref.split("//")[0]}</span></a
          ><span class="score" title="Cosine similarity, from −1 to 1"
            >Similarity <strong>{match.cosine.toFixed(2)}</strong></span
          ><button class="btn-secondary" onclick={() => onCompare?.([ref, match.ref])}>Compare</button>
        </li>
      {/each}
    </ul>
  {/if}
{/if}

<style>
  .connection-group {
    margin: var(--space-5) 0;
  }
  .connection-group h4 {
    font-size: var(--text-s);
    margin-bottom: var(--space-2);
  }
  .connection-group h4 span {
    font-weight: normal;
    color: var(--muted);
    margin-left: var(--space-3);
  }
  .related-list {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .related-list li {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    padding: var(--space-4) 0;
    border-bottom: 1px solid var(--border);
  }
  .related-list a {
    flex: 1;
    min-width: 0;
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .related-list a strong {
    font-size: var(--text-s);
    font-weight: var(--weight-medium);
  }
  .related-list .missing {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--muted);
  }
  .related-list .missing strong {
    font-size: var(--text-s);
    font-weight: var(--weight-medium);
  }
  .related-list .missing span {
    display: block;
    font-size: var(--text-xs);
    margin-top: var(--space-1);
  }
  .related-list a span {
    display: block;
    color: var(--muted);
    font-size: var(--text-xs);
    margin-top: var(--space-1);
  }
  .related-list button {
    flex: none;
  }
  .score {
    font-size: var(--text-xs);
    color: var(--muted);
    white-space: nowrap;
  }
  .score strong {
    font-variant-numeric: tabular-nums;
    color: var(--text);
    font-weight: var(--weight-medium);
  }
  .similar-toolbar {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    margin: var(--space-4) 0;
  }
  .similar-toolbar p {
    flex: 1;
    line-height: var(--leading);
  }
  .similar-toolbar .map-option {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
    white-space: nowrap;
  }
  .similar-toolbar label {
    font-size: var(--text-xs);
    color: var(--muted);
    display: grid;
    gap: var(--space-2);
    min-width: 180px;
  }
  @media (width < 48rem) {
    .similar-toolbar {
      align-items: stretch;
      flex-direction: column;
      gap: var(--space-3);
    }
    .related-list li {
      flex-wrap: wrap;
      gap: var(--space-3);
    }
    .related-list a {
      flex-basis: 100%;
    }
    .related-list .score {
      flex: 1;
    }
  }
</style>
