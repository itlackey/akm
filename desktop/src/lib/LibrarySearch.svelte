<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script module lang="ts">
  /** Where the list was when an asset was opened from it. */
  let left = 0;
</script>

<script lang="ts">
  import { tick, untrack } from "svelte";
  import { afterNavigate, beforeNavigate } from "$app/navigation";
  import { navigating } from "$app/state";
  import type { Answer } from "./answers.svelte";
  import { appHref, appPath, matchesAssetRef, title } from "./client";
  import { nameTitle, number, plural, typeTitle } from "./format";
  import { searchHref, type SearchHit, type SearchResponse } from "./library-model";
  import { FILTERS, SCOPES, SEARCH_MAX, SEARCH_STEP } from "./library-search";
  import { navigate } from "./navigation";
  import { library } from "./state/library.svelte";
  import { workspace } from "./state/workspace.svelte";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Unread from "./ui/Unread.svelte";
  import { rowLinks } from "./ui/row-links";
  let {
    results,
    params,
    choosing,
    onCreate,
  }: {
    results: Answer<SearchResponse>;
    /** The words, the filters and the limit, as the address has them. */
    params: URLSearchParams;
    /** The assets chosen so far for a comparison; null when none is being made. */
    choosing: string[] | null;
    /** Writes the asset a search did not find. */
    onCreate: (topic: string) => void;
  } = $props();
  const bundles = $derived(workspace.bundles);
  const asked = $derived(params.get("q") ?? "");
  const query = $derived(params.toString());
  // What is typed and picked, until the search is sent: the address holds what was asked. Words that are typed are sent
  // when the typing pauses, so what comes back with an older address does not replace newer ones.
  let words = $state(untrack(() => asked)),
    sent = untrack(() => asked),
    timer: ReturnType<typeof setTimeout> | undefined;
  $effect.pre(() => {
    if (asked !== sent) words = sent = asked;
  });
  // Whatever else is opened first wins over words that were not sent yet.
  beforeNavigate(() => clearTimeout(timer));
  const picked = () =>
    Object.fromEntries(FILTERS.map((key) => [key, params.get(key) || (key === "belief" ? "current" : "")]));
  let filters = $derived.by(() => {
    void query;
    const chosen = $state(picked());
    return chosen;
  });
  let details = $state<HTMLDetailsElement>(),
    filtering = $state(false),
    trigger = $state<HTMLElement>(),
    list = $state<HTMLElement>();
  // What was found for the words before stays until the first answer to the new ones is there.
  let last: SearchResponse | undefined;
  const found = $derived((last = results.current ?? (results.error ? undefined : last)));
  const hits = $derived((found?.hits ?? []).filter((hit) => "ref" in hit));
  /** How many match, the ones not listed included. */
  const total = $derived(Math.max(found?.total ?? 0, hits.length));
  /** akm's remarks about the state of its index. */
  const warnings = $derived(found?.warnings ?? []);
  const active = $derived(FILTERS.filter((key) => !isDefault(key, params.get(key) ?? "")));
  const made = $derived(active.filter((key) => key.startsWith("scope_")).length);
  const project = $derived(params.get("project") ?? "");
  const defaultBundle = $derived(bundles.find((bundle) => bundle.default)?.name ?? "");
  const types = $derived(
    [
      ...new Set([
        ...bundles.flatMap((bundle) => Object.keys(bundle.byType ?? {})),
        ...hits.map((hit) => hit.type ?? ""),
      ]),
    ]
      .filter(Boolean)
      .sort(),
  );
  /** The first asset of a comparison, when it is in this list. */
  const chosen = $derived(choosing?.[0] && hits.find((hit) => matchesAssetRef(hit, choosing[0], defaultBundle)));
  const chosenName = $derived(chosen ? title(chosen) : nameTitle(choosing?.[0] ?? ""));
  const count = $derived(
    found
      ? hits.length < total
        ? `Showing ${number(hits.length)} of ${plural(total, "asset")}`
        : plural(hits.length, "asset")
      : "",
  );
  /** Other results of this list are on their way. */
  const searching = $derived(
    (!results.current && !results.error) ||
      (navigating.to?.url.pathname === appHref("/library/search") && !navigating.to.url.searchParams.has("ref")),
  );
  // They stand beside an asset that is opened from them.
  $effect(() => {
    library.found = { params, results };
  });
  function isDefault(key: string, value: string) {
    return !value || (key === "belief" && value === "current");
  }
  function resetFilters() {
    filters = picked();
  }
  // Back from an asset: the list is where it was, with focus on the asset that was opened.
  afterNavigate(async ({ from }) => {
    const opened = from?.url.searchParams.get("ref");
    if (!opened || !/^\/library\/(search|asset)$/.test(appPath(from!.url.pathname))) return;
    await tick();
    window.scrollTo(0, left);
    const at = hits.findIndex((hit) => matchesAssetRef(hit, opened, defaultBundle));
    // An asset that is gone (it was archived) leaves focus at the top of the list.
    const link = list?.querySelectorAll<HTMLElement>(".library-hit-content")[at] ?? list;
    link?.focus({ preventScroll: true });
  });
  /** The address of this list with other words, filters, limit or choice. */
  function href(change: Record<string, string>) {
    const next = new URLSearchParams();
    for (const [key, value] of [...params, ...Object.entries(change)])
      if (key !== "tab" && !isDefault(key, value)) next.set(key, value);
      else next.delete(key);
    for (const ref of choosing ? [...choosing, ""].slice(0, 1) : []) next.append("compare", ref);
    return searchHref(next);
  }
  const clearHref = $derived(appHref(href(Object.fromEntries(FILTERS.map((key) => [key, ""])))));
  function type() {
    clearTimeout(timer);
    timer = setTimeout(() => apply(true), 250);
  }
  function submit(event: SubmitEvent) {
    event.preventDefault();
    apply();
  }
  function apply(typing = false) {
    clearTimeout(timer);
    if (details?.open) {
      // Applied from inside the panel: focus goes back to Filters instead of being dropped with the panel.
      const inside = details.contains(document.activeElement);
      details.open = false;
      if (inside) trigger?.focus();
    }
    sent = words.trim();
    const next = href({ q: sent, ...filters, limit: "" });
    if (appPath(location.pathname) + location.search !== next) void navigate(next, typing);
    else if (!typing) void results.refresh();
  }
  async function showMore(limit: number) {
    const before = hits.length;
    await navigate(href({ limit: String(limit) }), true);
    // The button goes when everything is listed, and focus moves on to the first asset it brought. The page opens before
    // a slow answer is there.
    await results.shown();
    await tick();
    if (document.activeElement === document.body)
      list?.querySelectorAll<HTMLElement>(".library-hit-content")[before]?.focus();
  }
  function closeFilters() {
    if (details) details.open = false;
    resetFilters();
    trigger?.focus();
  }
  /** Focus that moves out of an open overlay closes it, so it is not left open over the control that has focus. */
  function leaveFilters(event: FocusEvent) {
    if (!details?.open || !(event.relatedTarget instanceof Node) || details.contains(event.relatedTarget)) return;
    details.open = false;
    resetFilters();
  }
  function dismissFilters(event: MouseEvent | KeyboardEvent) {
    if (!details?.open) return;
    if (event instanceof KeyboardEvent) {
      if (event.key === "Escape") closeFilters();
    } else if (event.target instanceof Node && !details.contains(event.target)) {
      details.open = false;
      resetFilters();
    }
  }
  const bundleOf = (hit: SearchHit) => hit.origin || (hit.ref.includes("//") ? hit.ref.split("//")[0] : "this library");
  const path = (hit: SearchHit) => hit.ref.split("//").at(-1) ?? "";
  /** Its folder, where that says more than its type does: "knowledge/postgres". */
  const folder = (hit: SearchHit) => {
    const parts = path(hit).split("/").slice(0, -1);
    return parts.length > 1 ? parts.join("/") : "";
  };
  /** Titles that several of these assets have: each then says its own file name as well. */
  const shared = $derived.by(() => {
    const seen = new Set<string>();
    return new Set(hits.map((hit) => title(hit)).filter((name) => seen.size === seen.add(name).size));
  });
  /** The asset's description, unless it only repeats the title. */
  const about = (hit: SearchHit) =>
    hit.description?.toLowerCase() === title(hit).toLowerCase() ? "" : (hit.description ?? "");
  /** This list with these assets chosen: "" starts the choice, and two open the comparison. */
  const choose = (...refs: string[]) => {
    const next = new URLSearchParams(params);
    for (const ref of refs) next.append("compare", ref);
    return appHref(searchHref(next));
  };
</script>

<svelte:window onclick={dismissFilters} onkeydown={dismissFilters} />
<div class="bar">
  <form role="search" onsubmit={submit}>
    <div class="words">
      <input
        type="search"
        bind:value={words}
        oninput={type}
        placeholder="Search the library"
        aria-label="Search library"
      />
      <button class="btn-quiet icon-button" aria-label="Search" title="Search"><Icon name="search" /></button>
    </div>
    <div class="filters" role="group" aria-label="Filters">
      <select aria-label="Bundle" bind:value={filters.bundle} onchange={() => apply()}>
        <option value="">All bundles</option>{#each bundles as bundle (bundle.name)}<option value={bundle.name}>
            {bundle.name}{bundle.writable ? "" : " (read only)"}
          </option>{/each}
      </select>
      <select aria-label="Type" bind:value={filters.type} onchange={() => apply()}>
        <option value="">All types</option>{#each types as type (type)}<option value={type}>
            {typeTitle(type)}
          </option>{/each}
      </select>
      <select aria-label="Status" bind:value={filters.belief} onchange={() => apply()}>
        <option value="current">Current</option><option value="historical">Outdated</option><option value="all">
          Current and outdated
        </option>
      </select>
      <details class="search-filters" bind:open={filtering} bind:this={details} onfocusout={leaveFilters}>
        <summary
          class="btn btn-secondary"
          bind:this={trigger}
          onclick={() => {
            if (details?.open) resetFilters();
          }}
        >
          Made by{made ? ` (${made})` : ""}<Icon name="chevron-down" />
        </summary>
        <div class="filter-panel" role="group" aria-label="Made by">
          {#each SCOPES as { key, label } (key)}<label class="field">
              <span class="field-label">{label}</span><input bind:value={filters[key]} placeholder="Any" />
            </label>{/each}
          <div class="btn-row at-end">
            <button type="button" class="btn-secondary" onclick={closeFilters}>Cancel</button><button type="submit">
              Apply
            </button>
          </div>
        </div>
      </details>
    </div>
  </form>

  <div class="toolbar">
    <!-- A wait too short to notice shows nothing; a count is shown only for the results it counts. -->
    <span class="count" role="status">
      {#if searching}<span class="searching">Searching…</span>{:else}{count}{/if}
    </span>
    {#if active.length}<a class="btn btn-quiet" href={clearHref} data-sveltekit-reset="false" onclick={closeFilters}>
        Clear filters
      </a>{/if}
    <span class="space"></span>
    {#if !choosing}<a class="btn btn-quiet" href={choose("")} data-sveltekit-reset="false">Compare assets</a>{/if}
    <a class="btn btn-quiet" href={appHref("/library/search?tab=misses")}>Searches with no results</a>
  </div>
</div>

{#if project}<p class="scope">
    Showing only the assets that the project <a href={appHref(`/projects/${encodeURIComponent(project)}`)}>{project}</a>
    uses.
    <a href={appHref(href({ project: "" }))} data-sveltekit-reset="false">Search the whole library</a>
  </p>{/if}
{#if choosing}<div class="choosing" role="status">
    <Icon name="compare" />
    <span>
      {chosenName ? `Choose an asset to compare with ${chosenName}.` : "Choose the first of two assets to compare."}
    </span>
    <a class="btn btn-quiet" href={appHref(searchHref(params))} data-sveltekit-reset="false">Cancel</a>
  </div>{/if}
{#if warnings.length}<Notice tone="warn" title="These results can be incomplete">
    {#each warnings as warning (warning)}<p>{warning}</p>{/each}
    <p><a href={appHref("/settings/bundles")}>Open Bundles</a></p>
  </Notice>{/if}
<section aria-label="Search results" aria-busy={searching} tabindex="-1" bind:this={list}>
  {#if found && results.error}<ErrorBlock
      title="The search did not work"
      error={results.error}
      retry={() => results.refresh()}
    />{/if}
  {#if !found}<Unread answer={results} title="The search did not work" label="Searching…" rows={12} />
  {:else if !hits.length}<Empty
      text={asked
        ? `No assets match “${asked}”. Try other words.`
        : active.length
          ? "No assets match these filters."
          : "There are no assets yet."}
    >
      {#if asked || !active.length}<button type="button" class="btn-secondary" onclick={() => onCreate(asked)}>
          Create asset
        </button>{/if}
      {#if active.length}<a class="btn btn-quiet" href={clearHref} data-sveltekit-reset="false">Clear filters</a>{/if}
    </Empty>
  {:else}<ul class="row-list" {@attach rowLinks}>
      {#each hits as hit (hit.ref)}
        <li class="search-result">
          <h2>
            <a
              class="library-hit-content"
              href={appHref(searchHref(params, hit.ref))}
              onclick={() => (left = window.scrollY)}
            >
              {title(hit)}
            </a>{#if shared.has(title(hit))}<span class="file" title={path(hit)}>
                {path(hit).split("/").at(-1)}
              </span>{/if}
          </h2>
          <p class="row-more">{about(hit)}</p>
          <div class="where">
            <span>{typeTitle(hit.type ?? "")}<span class="in">{" "}in{" "}</span></span><span>
              {bundleOf(hit)}
            </span><span class="folder">{folder(hit)}</span>
          </div>
          {#if choosing}<div class="choose">
              {#if hit === chosen}<span class="muted">Chosen</span>{:else}<a
                  class="btn btn-secondary"
                  aria-label={`${chosenName ? "Compare with" : "Choose"} ${title(hit)}`}
                  data-sveltekit-reset="false"
                  href={choose(...(choosing ?? []), hit.ref)}
                >
                  {chosenName ? "Compare" : "Choose"}
                </a>{/if}
            </div>{/if}
        </li>{/each}
    </ul>
    {#if hits.length >= SEARCH_MAX && hits.length < total}<p class="limit">
        {count}. Search or filter to find the others.
      </p>
    {:else if total > SEARCH_STEP}<ShowMore
        bind:shown={() => hits.length, showMore}
        {total}
        step={SEARCH_STEP}
        one="asset"
      />{/if}
    {#if asked && !choosing}<p class="limit">
        None of these? <button type="button" class="btn-secondary" onclick={() => onCreate(asked)}>Create asset</button>
      </p>{/if}{/if}
</section>

<style>
  .bar {
    display: grid;
    gap: var(--space-2);
    margin-block-end: var(--space-3);
  }
  form {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  .words {
    position: relative;
    flex: 1 1 18rem;
    min-inline-size: 0;
    & > input {
      inline-size: 100%;
      padding-inline-start: var(--control-height);
    }
    & > button {
      position: absolute;
      inset: 0 auto 0 0;
      background: none;
    }
  }
  .filters {
    display: flex;
    gap: var(--space-2);
    & > select {
      max-inline-size: 11rem;
    }
  }
  .search-filters {
    position: relative;
    flex: none;
  }
  .search-filters > summary > :global(svg) {
    color: var(--muted);
  }
  .search-filters > summary::before {
    display: none;
  }
  .filter-panel {
    position: absolute;
    z-index: 20;
    inset-block-start: calc(100% + var(--space-2));
    inset-inline-end: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-4);
    inline-size: 28rem;
    padding: var(--space-5);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: var(--shadow-menu);
    & > .btn-row {
      grid-column: 1 / -1;
    }
  }
  .scope {
    margin: var(--space-4) 0 0;
    overflow-wrap: anywhere;
  }
  /* It stays in view, so a person far down the list knows what the choice is for. */
  .choosing {
    position: sticky;
    z-index: 5;
    inset-block-start: var(--top-inset);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    margin-block-start: var(--space-4);
    padding: var(--space-2) var(--space-4);
    border-radius: var(--radius);
    background: var(--accent-bg);
    & > span {
      flex: 1;
      min-inline-size: 0;
      font-weight: var(--weight-medium);
      overflow-wrap: anywhere;
    }
  }
  .toolbar {
    --control-height: var(--control-height-small);
    gap: var(--space-2) var(--space-5);
    & > .space {
      flex: 1;
    }
    /* Its words, and not its unseen box, end on the margin. */
    & > .btn {
      padding-inline: 0;
      &:hover {
        background: none;
      }
    }
  }
  .count {
    color: var(--muted);
  }
  .searching {
    animation: appear 0s 300ms both;
  }
  @keyframes appear {
    from {
      visibility: hidden;
    }
  }
  section {
    margin: 0;
    &:focus {
      outline: none;
    }
  }
  .search-result {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 16rem) auto;
    column-gap: var(--space-5);
  }
  .search-result p {
    grid-column: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    &:empty {
      display: none;
    }
  }
  .search-result h2 {
    display: flex;
    align-items: baseline;
    gap: var(--space-3);
    & > a {
      min-inline-size: 0;
    }
  }
  .file {
    flex: 0 99 auto;
    min-inline-size: 6rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
    font-size: var(--text-xs);
    font-weight: normal;
  }
  .where {
    grid-row: 1 / span 2;
    grid-column: 2;
    color: var(--muted);
  }
  .folder {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .choose {
    --control-height: var(--control-height-small);
    grid-row: 1 / span 2;
    grid-column: 3;
    align-self: center;
    min-inline-size: 6rem;
    text-align: end;
  }
  /* With the room for it, one line an asset: title, description, type, bundle and folder, each in its own column. */
  @container page (width >= 80rem) {
    .search-result {
      grid-template-columns: minmax(0, 5fr) minmax(0, 7fr) minmax(0, 7fr) auto;
      align-items: baseline;
    }
    .search-result p {
      grid-column: 2;
      &:empty {
        display: block;
      }
    }
    .where {
      display: grid;
      grid-template-columns: 7rem minmax(0, 9rem) minmax(0, 1fr);
      gap: var(--space-4);
      grid-row: auto;
      grid-column: 3;
    }
    .in {
      display: none;
    }
    .choose {
      align-self: baseline;
      grid-row: auto;
      grid-column: 4;
    }
  }
  .limit {
    margin: 0;
    padding-block: var(--space-3);
    color: var(--muted);
  }
  @media (width < 48rem) {
    /* The panel spans the search form, which is the page column, so no field is cut at the edge. */
    .search-filters {
      position: static;
      & > summary {
        inline-size: 100%;
      }
    }
    .words {
      flex-basis: 100%;
    }
    .filters {
      display: grid;
      flex: 1;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      & > select {
        max-inline-size: none;
      }
    }
    .filter-panel {
      inset-inline: 0;
      inline-size: auto;
      padding: var(--space-4);
    }
    .toolbar > .space {
      display: none;
    }
    .count {
      flex-basis: 100%;
    }
    .search-result {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .search-result p {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      white-space: normal;
    }
    .where {
      grid-row: auto;
      grid-column: 1;
      font-size: var(--text-xs);
    }
    .folder {
      display: inline;
      margin-inline-start: var(--space-3);
    }
    .choose {
      grid-row: 1 / span 3;
      grid-column: 2;
    }
  }
</style>
