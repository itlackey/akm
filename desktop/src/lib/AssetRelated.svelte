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
  import Icon from "./Icon.svelte";
  import AssetMap from "./AssetMap.svelte";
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
  function choose(next: string) {
    view = next;
    if (next === "similar" && !result && !loading) void similar();
  }
  onDestroy(() => controller?.abort());
</script>

<div class="related-tabs" role="group" aria-label="Related asset views">
  <button
    class:active={view === "connections"}
    aria-pressed={view === "connections"}
    onclick={() => choose("connections")}>Connections</button
  >
  <button class:active={view === "map"} aria-pressed={view === "map"} onclick={() => choose("map")}>Link map</button>
  <button class:active={view === "similar"} aria-pressed={view === "similar"} onclick={() => choose("similar")}
    >Similar content</button
  >
</div>
{#if view === "connections"}
  <p class="muted small">
    Follow the links recorded by AKM. These are explicit relationships, not inferred similarity.
  </p>
  {#if !connections.length}<p class="state">No recorded connections for this asset.</p>{/if}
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
                <strong>{label(target)}</strong><span>Not found: this asset does not exist or is not indexed</span>
              </div>
            {:else}
              <a href={appHref(href(target))}><strong>{label(target)}</strong><span>{target.split("//")[0]}</span></a
              ><button class="btn-secondary" onclick={() => onCompare?.([ref, target])}>Compare</button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if group.total > group.refs.length}<p class="muted small">
          Showing {group.refs.length} of {group.total} connections returned by AKM.
        </p>{/if}
    </section>
  {/each}
{:else if view === "map"}
  <div class="similar-toolbar">
    <p class="muted small">
      This asset in the middle, what links to it on the left and what it links to on the right. One step only: the links
      of the assets shown are on their own pages.
    </p>
    <label class="map-option"
      ><input
        type="checkbox"
        bind:checked={withSimilar}
        onchange={() => {
          if (withSimilar && !result && !loading) void similar();
        }}
      />Add similar content</label
    >
  </div>
  {#if withSimilar && loading}<p class="state" role="status">Finding similar content…</p>{/if}
  {#if withSimilar && error}<div class="notice notice-warn" role="alert">{error}</div>{/if}
  {#if withSimilar && result?.note}<p class="muted small">{result.note}</p>{/if}
  {#if !connections.length && !(withSimilar && result?.matches.length)}<p class="state">
      No recorded connections for this asset.
    </p>{:else}<AssetMap {ref} {connections} similar={withSimilar ? (result?.matches ?? []) : []} {href} />{/if}
{:else}
  <div class="similar-toolbar">
    <p class="muted small">Compare existing embeddings. A high score suggests overlap—not proof of duplication.</p>
    <label
      >Look in<select bind:value={scope} onchange={similar}
        ><option value="all">All enabled bundles</option><option value="bundle">This bundle</option></select
      ></label
    >
  </div>
  {#if loading}<p class="state" role="status">Finding similar content…</p>
  {:else if error}<div class="notice notice-warn" role="alert">
      {error}
      <p><button class="btn-secondary" onclick={similar}>Try again</button></p>
    </div>
  {:else if result}
    {#if result.note}<p class="muted small">{result.note}</p>{/if}
    {#if result.available && !result.matches.length}<p class="state">
        No comparable embeddings found in this scope.
      </p>{/if}
    <ul class="related-list">
      {#each result.matches as match}
        <li>
          <a href={appHref(href(match.ref))}
            ><strong>{match.title}</strong><span>{match.ref.split("//")[0]} · {match.type}</span></a
          ><span class="score" title="Cosine similarity, from −1 to 1"
            >Cosine <strong>{match.cosine.toFixed(3)}</strong></span
          ><button class="btn-secondary" onclick={() => onCompare?.([ref, match.ref])}
            ><Icon name="file" size={15} />Compare</button
          >
        </li>
      {/each}
    </ul>
  {/if}
{/if}

<style>
  .related-tabs {
    display: flex;
    gap: var(--space-5);
    border-bottom: 1px solid var(--border);
    margin-bottom: var(--space-4);
  }
  .related-tabs button {
    border: 0;
    border-radius: 0;
    background: none;
    color: var(--muted);
    padding: var(--space-3) 0;
    border-bottom: 2px solid transparent;
    font-weight: var(--weight-strong);
    min-height: 40px;
  }
  .related-tabs button.active {
    color: var(--text);
    border-bottom-color: var(--accent);
  }
  .connection-group {
    margin: var(--space-5) 0;
  }
  .connection-group h4 {
    font-size: var(--text-s);
    margin-bottom: var(--space-2);
  }
  .connection-group h4 span {
    font-weight: 400;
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
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 40px;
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
    margin: 0 0 var(--space-4);
  }
  .similar-toolbar p {
    flex: 1;
    line-height: 1.6;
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
