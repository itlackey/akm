<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { api, appHref, title } from "./client";
  import { navigate } from "./navigation";
  import { plural } from "./review-model";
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
      .join(" · "),
  );
  const preferText = $derived(
    Object.keys(row.entry.prefer ?? {}).length
      ? scopeText(row.entry.prefer)
          .map((f) => `${f.key} = ${f.values.join(", ")}`)
          .join(" · ")
      : `project = ${name}`,
  );
  const n = (v: number) => v.toLocaleString("en-US");
  const hits = $derived(result?.hits ?? []);
  const searching = $derived(!!q || !!type);
</script>

<nav class="crumbs" aria-label="Breadcrumb">
  <a href={appHref("/projects")}>Projects</a> › <a href={appHref(base)}>{name}</a> ›
  {#if bundle}<a href={appHref(`${base}/assets`)}>{bundle}</a>{:else}<span aria-current="page">All read bundles</span
    >{/if}
</nav>
<div class="head" bind:this={root}>
  <h1 id="assets-title" tabindex="-1">Assets in {bundle || name}</h1>
  {#if overview}{#if counts}<p class="count">
        <strong>{n(counts.eligible)}</strong> eligible of <strong>{n(counts.total)}</strong> indexed
      </p>{:else}<p class="count">{COUNTS_UNKNOWN}</p>{/if}{/if}
</div>
<p class="muted small context">
  {filtersText ? `Filtered by ${filtersText}.` : "No filters."} Ranked by {preferText}.
  <a href={appHref(`${base}/edit`)}>Edit project</a>
</p>
<div class="controls">
  <nav class="chips" aria-label="Bundles">
    <a class="chip" href={appHref(href({ bundle: "" }))} aria-current={!bundle ? "page" : undefined}>All read bundles</a
    >
    {#each overview?.bundles ?? [] as b}
      {#if b.configured && b.enabled && b.readable}<a
          class="chip"
          href={appHref(href({ bundle: b.name }))}
          aria-current={bundle === b.name ? "page" : undefined}>{b.name}</a
        >{:else}<span
          class="chip disabled"
          title={b.configured
            ? "Disabled: akm skips this bundle until it is enabled."
            : "Not registered: akm skips this bundle until it is registered."}>{b.name}</span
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
{#if error}<div class="notice notice-fail" role="alert">Assets could not load: {error}</div>{/if}
{#if overview && !readable.length}<div class="state">
    <h2>Nothing to read</h2>
    <p>Every bundle this project reads is disabled or not registered.</p>
    <a class="btn" href={appHref("/settings/bundles")}>Bundles & index</a>
  </div>{:else if result && !hits.length && !loading}
  {#if searching}<div class="state">
      <h2>No matches</h2>
      <p>Try other words or clear the search.</p>
      <a class="btn" href={appHref(href({ q: "", type: "" }))}>Clear search</a>
    </div>{:else if !counts}<div class="state">
      <h2>No assets to show</h2>
      <p>{COUNTS_UNKNOWN}</p>
      <a class="btn" href={appHref("/settings/bundles")}>Bundles & index</a>
    </div>{:else}<div class="state">
      <h2>No assets match this project</h2>
      <p>
        The read {bundle ? "bundle has" : "bundles have"}
        {plural(counts.total, "asset")}, but none match the filters.
      </p>
      <a class="btn" href={appHref(`${base}/edit`)}>Edit project</a>
    </div>{/if}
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
            {hit.origin || (hit.ref.includes("//") ? hit.ref.split("//")[0] : "Default bundle")} · {hit.type}
          </div>
        </article>
      </li>{/each}
  </ul>
  {#if hits.length}<p class="muted small">
      {#if searching}{plural(hits.length, "match", "matches")} from AKM.{:else}Showing {hits.length}{counts
          ? ` of ${n(counts.eligible)}`
          : ""}.{/if}
      {#if hits.length >= limit && limit < MAX && (searching || maybeMore(hits.length))}<button
          class="btn-secondary"
          onclick={() => (limit = Math.min(MAX, limit + PAGE))}>Show {PAGE} more</button
        >{:else if hits.length >= MAX && (searching || !counts || counts.eligible > MAX)}Showing the first {MAX}{counts
          ? ` of ${n(counts.eligible)}`
          : ""}. Narrow with a bundle, type or search.{/if}
    </p>{/if}
{/if}

<style>
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-2) var(--space-4);
    margin-block: var(--space-3) var(--space-1);
  }
  h1 {
    scroll-margin-top: calc(var(--top-inset) + 8px);
    margin: 0;
  }
  .count,
  .context {
    margin: 0;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-3);
    margin-block: var(--space-3);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    flex: 1 1 auto;
  }
  .chip {
    padding: var(--space-1) var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--surface);
    color: var(--text);
    text-decoration: none;
    font-size: var(--text-s);
  }
  .chip[aria-current="page"] {
    background: var(--accent-bg);
    border-color: var(--accent);
    color: var(--accent);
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
    margin: 0 0 20px;
    padding: 0 0 18px;
    border-bottom: 1px solid var(--border);
  }
  .search-result:last-child {
    border: 0;
  }
  .search-result article {
    min-width: 0;
  }
  .search-result h2 {
    font-size: var(--text-result);
    font-weight: 600;
    line-height: 1.4;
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
    line-height: 1.7;
    margin: 5px 0 0;
    max-width: 72ch;
  }
  .result-context {
    font-size: var(--text-2xs);
    color: var(--muted);
    margin-top: 6px;
  }
</style>
