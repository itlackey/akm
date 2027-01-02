<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { type Answer, shown } from "./answers.svelte";
  import { appHref, type StateResult, title } from "./client";
  import { kindIn } from "./format";
  import { similarTo } from "./library-load";
  import AssetMap from "./AssetMap.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Segmented from "./ui/Segmented.svelte";
  import Unread from "./ui/Unread.svelte";
  import { linkLabel } from "./link-kinds";
  import { semanticGap } from "./settings-presenter";
  import { workspace } from "./state/workspace.svelte";
  let {
    ref,
    links,
    related,
    name,
    level,
    map,
    onMap,
    href,
    onCompare,
  }: {
    ref: string;
    links: Answer<StateResult<"/asset/links">>;
    /** The assets like it in all bundles. */
    related: Answer<StateResult<"/asset/related">>;
    /** The asset's title. */
    name: string;
    level: 2 | 3;
    /** The links are drawn as a map, not listed. */
    map: boolean;
    onMap: (map: boolean) => void;
    href: (ref: string) => string;
    /** Compare this asset with the one chosen. */
    onCompare: (refs: string[]) => void;
  } = $props();
  let scope = $state("all"),
    // The list changes with the scope once the other answer is there.
    listed = $derived(related);
  const connections = $derived(links.current);
  const similar = $derived(listed.current);
  async function look() {
    const wanted = scope;
    const asked = wanted === "all" ? related : similarTo(ref, wanted);
    await shown(asked);
    if (scope === wanted) listed = asked;
  }
  const groups = $derived(
    [
      { title: "Linked from", direction: "incoming" },
      { title: "Links to", direction: "outgoing" },
      { title: "Links to assets that do not exist", direction: "unresolved" },
    ]
      .map((group) => ({
        ...group,
        kinds: connections?.links.filter((link) => link.direction === group.direction) ?? [],
      }))
      .filter((group) => group.kinds.length),
  );
</script>

{#snippet row(target: string, name: string, about: string)}
  <a href={appHref(href(target))} title={target}>{name}</a>
  <span class="about">{about}</span>
  <button type="button" class="btn-quiet" aria-label={`Compare with ${name}`} onclick={() => onCompare([ref, target])}>
    Compare
  </button>
{/snippet}

{#if connections && links.error}<ErrorBlock
    title="The links could not load"
    error={links.error}
    retry={() => links.refresh()}
  />{/if}
{#if !connections}<Unread answer={links} title="The links could not load" label="Loading the links…" rows={3} />
{:else if connections.links.length}
  <Segmented
    label="Show links as"
    options={[
      { value: "list", label: "List" },
      { value: "map", label: "Map" },
    ]}
    value={map ? "map" : "list"}
    onchange={(next) => onMap(next === "map")}
  />
  {#if map}<AssetMap {ref} {name} connections={connections.links} similar={similar?.matches ?? []} {href} />
  {:else}{#each groups as group (group.direction)}<section>
        <svelte:element this={`h${level}`}>{group.title}</svelte:element>
        {#each group.kinds as links (links.kind)}<ul class="row-list">
            {#each links.assets as asset (asset.ref)}<li>
                {#if group.direction === "unresolved"}<span class="missing">{asset.ref.split("//").at(-1)}</span>
                {:else}{@render row(
                    asset.ref,
                    title(asset),
                    links.kind === "links_to"
                      ? kindIn(asset.type, asset.ref)
                      : `${kindIn(asset.type, asset.ref)}, ${linkLabel(links.kind).toLowerCase()}`,
                  )}{/if}
              </li>{/each}
          </ul>
          {#if links.total > links.assets.length}<p class="muted">
              Showing {links.assets.length} of {links.total.toLocaleString()}
            </p>{/if}{/each}
      </section>{/each}{/if}
{:else}<Empty
    text={connections.available
      ? "No links to or from this asset."
      : "This asset is not in the search index, so its links are not known."}
  />{/if}

<section aria-label="Similar assets" aria-busy={listed.loading}>
  <svelte:element this={`h${level}`}>Similar assets</svelte:element>
  {#if similar && listed.error}<ErrorBlock
      title="Similar assets could not load"
      error={listed.error}
      retry={() => listed.refresh()}
    />{/if}
  {#if !similar}<Unread
      answer={listed}
      title="Similar assets could not load"
      label="Finding similar assets…"
      rows={6}
    />
  {:else if !similar.available}
    <!-- With semantic search on, the index leaves this asset out until it is refreshed. -->
    {const gap = $derived(semanticGap("", workspace.semantic === "ready" ? "waiting" : workspace.semantic))}<Empty
      text="akm cannot compare this asset yet. Its text is not in the semantic index."
    >
      {#if gap.href}<a href={appHref(gap.href)}>{gap.action}</a>{/if}
    </Empty>
  {:else}<label>
      Look in<select bind:value={scope} onchange={look}>
        <option value="all">All bundles</option><option value="bundle">This bundle</option>
      </select>
    </label>
    {#if similar.matches.length}<ul class="row-list">
        {#each similar.matches as match (match.ref)}<li>
            {@render row(
              match.ref,
              title(match),
              `${kindIn(match.type, match.ref)}, ${Math.round(match.cosine * 100)}% similar`,
            )}
          </li>{/each}
      </ul>{:else}<Empty text="No similar assets found." />{/if}{/if}
</section>

<style>
  section {
    margin-block-start: var(--space-5);
  }
  :is(h2, h3) {
    margin-block-end: var(--space-2);
  }
  li {
    --control-height: var(--control-height-small);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 var(--space-4);
  }
  .row-list > li {
    padding-block: var(--space-1);
  }
  li > a,
  .missing {
    flex: 1 1 16rem;
    min-inline-size: 0;
    min-block-size: var(--control-height);
    align-content: center;
    overflow-wrap: anywhere;
  }
  .about,
  .missing {
    color: var(--muted);
  }
  p {
    margin: 0;
  }
  label {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-block-end: var(--space-2);
    color: var(--muted);
  }
  select {
    --control-height: var(--control-height-small);
  }
</style>
