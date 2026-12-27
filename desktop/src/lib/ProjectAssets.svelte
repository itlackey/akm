<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { api, appHref, title } from "./client";
  import { navigate } from "./navigation";
  import { number, plural } from "./format";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { assetCounts, COUNTS_UNKNOWN, scopeText, type Overview, type ProjectRow } from "./projects-model";
  import { localSearchResults } from "./library-model";
  import type { SearchResult } from "./library-model";

  let { row, query }: { row: ProjectRow; query: URLSearchParams } = $props();
  const PAGE = 50;
  const MAX = 200;
  const name = $derived(row.name);
  const base = $derived(`/projects/${encodeURIComponent(name)}`);
  const bundle = $derived(query.get("bundle") ?? "");
  const type = $derived(query.get("type") ?? "");
  const q = $derived(query.get("q") ?? "");
  // Show more grows the list in place: no navigation, so the reader keeps their place and focus moves to the first new row.
  let limit = $state(PAGE);

  let overview = $state<Overview | null>(null),
    result = $state<SearchResult | null>(null),
    error = $state(""),
    loading = $state(true),
    root = $state<HTMLElement>(),
    search = $state("");
  let generation = 0,
    previousShown = 0;

  onMount(async () => {
    try {
      overview = await api("/projects/overview", { project: name });
    } catch (cause) {
      error = (cause as Error).message;
    }
  });
  $effect(() => {
    void q;
    void type;
    void bundle;
    untrack(() => {
      limit = PAGE;
      previousShown = 0;
    });
    search = q;
  });
  $effect(() => {
    const params = { q, type, bundle, limit: String(limit) };
    untrack(() => void run(params));
  });
  async function run(params: { q: string; type: string; bundle: string; limit: string }) {
    const mine = ++generation;
    loading = true;
    error = "";
    try {
      const next = await api("/search", { ...params, project: name });
      if (mine !== generation) return;
      result = localSearchResults(next);
      const first = previousShown;
      previousShown = next.hits.length;
      if (first > 0 && next.hits.length > first) {
        await tick();
        root?.parentElement?.querySelectorAll<HTMLElement>(".asset-row a")[first]?.focus();
      }
    } catch (cause) {
      if (mine === generation) error = (cause as Error).message;
    } finally {
      if (mine === generation) loading = false;
    }
  }
  const href = (changes: Record<string, string>) => {
    const params = new URLSearchParams(query);
    for (const [key, value] of Object.entries(changes)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    return `${base}/assets${params.size ? `?${params}` : ""}`;
  };
  const here = $derived(`${base}/assets${query.size ? `?${query}` : ""}`);
  const readable = $derived((overview?.bundles ?? []).filter((b) => b.configured && b.enabled && b.readable));
  const selected = $derived(bundle ? readable.filter((b) => b.name === bundle) : readable);
  const counts = $derived(assetCounts(selected));
  /** Whether more assets than `shown` may exist: yes unless akm's eligible count says no. */
  const maybeMore = (shown: number) => counts === null || shown < counts.eligible;
  const types = $derived([...new Set(selected.flatMap((b) => Object.keys(b.total?.byType ?? {})))].sort());
  const filtersText = $derived(
    scopeText(row.entry.filters)
      .map((f) => {
        const values = f.values.filter(Boolean);
        return `${f.key} = ${values.join(", ")}${f.values.includes("") ? (values.length ? ` or no ${f.key}` : `no ${f.key}`) : ""}`;
      })
      .join(", "),
  );
  const preferText = $derived(
    Object.keys(row.entry.prefer ?? {}).length
      ? scopeText(row.entry.prefer)
          .map((f) => `${f.key} = ${f.values.join(", ")}`)
          .join(", ")
      : `project = ${name}`,
  );
  const hits = $derived(result?.hits ?? []);
  const searching = $derived(!!q || !!type);
</script>

<div bind:this={root}>
  <PageHeader
    title={`Assets in ${bundle || name}`}
    id="assets-title"
    crumbs={[
      { label: "Projects", href: appHref("/projects") },
      { label: name, href: appHref(base) },
    ]}
  >
    {#snippet actions()}<a class="btn btn-secondary" href={appHref(`${base}/edit`)}>Edit project</a>{/snippet}
    {#if overview}<span
        >{counts ? `${number(counts.eligible)} of ${plural(counts.total, "asset")}` : COUNTS_UNKNOWN}</span
      >{/if}
    {#if filtersText}<span>Filtered by {filtersText}</span>{/if}
    <span>{preferText} first</span>
  </PageHeader>
</div>
<div class="controls">
  <nav class="chips" aria-label="Bundles">
    <a class="chip" href={appHref(href({ bundle: "" }))} aria-current={!bundle ? "page" : undefined}>All bundles</a>
    {#each overview?.bundles ?? [] as b}
      {#if b.configured && b.enabled && b.readable}<a
          class="chip"
          href={appHref(href({ bundle: b.name }))}
          aria-current={bundle === b.name ? "page" : undefined}>{b.name}</a
        >{:else}<span
          class="chip disabled"
          title={b.configured
            ? "Disabled: akm skips this bundle until it is enabled."
            : "Not added: akm skips this bundle until it is added."}>{b.name}</span
        >{/if}
    {/each}
  </nav>
  <label class="type"
    >Type<select value={type} onchange={(e) => navigate(href({ type: e.currentTarget.value }))}
      ><option value="">Any type</option>{#each types as t}<option value={t}>{t}</option>{/each}</select
    ></label
  >
  <form
    class="search"
    onsubmit={(event) => {
      event.preventDefault();
      void navigate(href({ q: search.trim() }));
    }}
  >
    <label class="sr-only" for="project-search">Search these assets</label>
    <input id="project-search" type="search" bind:value={search} placeholder="Search these assets…" />
  </form>
</div>
{#if error}<ErrorBlock title="Assets could not load" {error} />{/if}
{#if overview && !readable.length}<Empty text="Every bundle this project reads is disabled or was removed."
    ><a class="btn btn-secondary" href={appHref("/settings/bundles")}>Open Bundles and index</a></Empty
  >{:else if result && !hits.length && !loading}
  {#if searching}<Empty text="No assets match. Try other words."
      ><a class="btn btn-secondary" href={appHref(href({ q: "", type: "" }))}>Clear search</a></Empty
    >{:else if !counts}<Empty text={COUNTS_UNKNOWN}
      ><a class="btn btn-secondary" href={appHref("/settings/bundles")}>Open Bundles and index</a></Empty
    >{:else}<Empty text="No assets match this project's filters."
      ><a class="btn btn-secondary" href={appHref(`${base}/edit`)}>Edit project</a></Empty
    >{/if}
{:else}
  <p role="status" class="sr-only">{loading ? "Loading assets…" : `${plural(hits.length, "asset")} shown`}</p>
  <ul class="search-results" aria-busy={loading} class:dim={loading}>
    {#each hits as hit (hit.ref)}<li class="search-result asset-row">
        <article>
          <h2>
            <a
              class="library-hit-content"
              href={appHref(`${base}/asset?ref=${encodeURIComponent(hit.ref)}&returnTo=${encodeURIComponent(here)}`)}
              >{title(hit)}</a
            >
          </h2>
          {#if hit.description}<p>{hit.description}</p>{/if}
          <div class="result-context">
            {hit.type} in {hit.origin || (hit.ref.includes("//") ? hit.ref.split("//")[0] : "the default bundle")}
          </div>
        </article>
      </li>{/each}
  </ul>
  {#if hits.length}<p class="muted small">
      {#if searching}{plural(hits.length, "match", "matches")}.{:else}Showing {hits.length}{counts
          ? ` of ${number(counts.eligible)}`
          : ""}.{/if}
      {#if hits.length >= limit && limit < MAX && (searching || maybeMore(hits.length))}<button
          class="btn-secondary"
          onclick={() => (limit = Math.min(MAX, limit + PAGE))}>Show {PAGE} more</button
        >{:else if hits.length >= MAX && (searching || !counts || counts.eligible > MAX)}Showing the first {MAX}{counts
          ? ` of ${number(counts.eligible)}`
          : ""}. Narrow with a bundle, type or search.{/if}
    </p>{/if}
{/if}

<style>
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-3);
    margin-block-end: var(--space-4);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    flex: 1 1 auto;
  }
  .chip {
    min-block-size: var(--control-height-small);
    padding-inline: var(--space-3);
    text-decoration: none;
  }
  .chip[aria-current="page"] {
    background: var(--accent-bg);
    box-shadow: inset 0 0 0 1px var(--accent);
    color: var(--link);
  }
  .chip.disabled {
    color: var(--faint);
    background: var(--surface-2);
  }
  .type {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-s);
  }
  .search input {
    min-width: 14rem;
  }
  /* The same look as Library's search results. */
  .search-results {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .search-results.dim {
    opacity: 0.6;
  }
  .search-result {
    display: flex;
    gap: var(--space-3);
    margin: 0 0 var(--space-4);
    padding: 0 0 var(--space-4);
    border-bottom: 1px solid var(--border);
  }
  .search-result:last-child {
    border: 0;
  }
  .search-result article {
    min-width: 0;
  }
  .search-result h2 {
    font-size: var(--text-m);
    font-weight: var(--weight-strong);
    line-height: var(--leading);
    margin: 0;
  }
  .search-result h2 a {
    text-decoration: none;
    color: var(--accent);
  }
  .search-result h2 a:hover {
    text-decoration: underline;
  }
  .search-result p {
    font-size: var(--text-s);
    line-height: var(--leading);
    margin: var(--space-1) 0 0;
    max-width: 72ch;
  }
  .result-context {
    font-size: var(--text-xs);
    color: var(--muted);
    margin-top: var(--space-1);
  }
</style>
