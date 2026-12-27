<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { api, apiState, appHref, type GetResult, type StateResult } from "./client";
  import { navigate } from "./navigation";
  import ActivityOverview from "./ActivityOverview.svelte";
  import ActivityImpact from "./ActivityImpact.svelte";
  import ActivityReplay from "./ActivityReplay.svelte";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";
  import { rowLinks } from "./ui/row-links";
  import { exactDate, number, plural } from "./format";
  import type {
    ActivityOverview as Overview,
    ActivityImpact as Impact,
    ActivityRetrieval as Retrieval,
    ActivityPulse as Pulse,
    ActivityHealth,
  } from "./activity-types";
  let { route = "overview", query = new URLSearchParams() }: { route?: string; query?: URLSearchParams } = $props();
  let overview = $state<Overview | null>(null),
    impact = $state<Impact | null>(null),
    retrieval = $state<Retrieval | null>(null),
    pulse = $state<Pulse | null>(null),
    pulseNote = $state(""),
    /** Why the weekly retrieval series or the search gaps could not be read, when akm said. */
    retrievalNote = $state(""),
    missesNote = $state(""),
    impactProcess = $state("");
  // A latch, not a derivation: the process the address last named stays selected when a later address names none.
  $effect.pre(() => {
    if (route === "improve" && query.has("process")) impactProcess = query.get("process") ?? "";
  });
  let changes = $state<GetResult<"/changes"> | null>(null);
  let misses = $state<StateResult<"/search/misses"> | null>(null);
  /** A read that needs akm's state database: the data, or null with the reason it could not be read. */
  async function readState<T>(read: Promise<T>): Promise<{ data: T | null; note: string }> {
    try {
      return { data: await read, note: "" };
    } catch (cause) {
      return { data: null, note: (cause as Error).message };
    }
  }
  // Plain, not state: the key of the view that was last asked for.
  let loaded = "";
  let loading = $state(false),
    error = $state<unknown>(null),
    generation = 0,
    refreshedAt = $state(""),
    probedAt = $state(""),
    historyFilter = $state(""),
    refreshButton = $state<HTMLButtonElement>(),
    // A refresh reloads the view that is on screen; `refreshSaid` is what the status line says once it is back.
    refreshing = $state(false),
    refreshSaid = $state("");
  // A first load or a change of view hides the view until its measurements arrive; a refresh keeps it on screen.
  const shown = $derived(!loading || refreshing);
  const view = $derived(
    route === "improve"
      ? "Improve impact"
      : route === "replay"
        ? "Replay"
        : route === "history"
          ? "Source history"
          : query.get("view") === "runs"
            ? "Runs"
            : ["retrieval", "usage", "misses"].includes(query.get("view") ?? "")
              ? "Usage & retrieval"
              : "Health",
  );
  const window = $derived(query.get("window") === "7d" ? "7d" : query.get("window") === "90d" ? "90d" : "30d");
  const since = $derived(query.get("since") === "365d" ? "365d" : "90d");
  // In-page evidence links must not discard chart/run drill state or reload measurements.
  const key = $derived(`${route}|${view}|${window}|${since}|${route === "history" ? query.toString() : ""}`);
  // Load when the view, its window or (for history) its filters change: before the page updates, so the new view is
  // never drawn with the measurements of the one before.
  $effect.pre(() => {
    if (key === loaded) return;
    loaded = key;
    untrack(() => void load());
  });
  // An anchor in the address is opened, focused and scrolled to once per arrival, when its view is on screen. A
  // refresh reloads the same address, so it reveals nothing and leaves focus and the page where they are. Plain, not
  // state: the address whose anchor was last revealed (each arrival hands this view a new `query`).
  let revealed: URLSearchParams | undefined;
  $effect(() => {
    if (loading || revealed === query) return;
    revealed = query;
    void revealAnchor(query.get("anchor"));
  });
  /** The queries that found nothing on two or more days, as akm reports them: a gap, not a one-off. */
  const repeatedMisses = $derived((misses?.misses ?? []).filter((miss) => miss.repeated));
  const filteredCommits = $derived(
    (changes?.commits ?? []).filter(
      (commit) =>
        !historyFilter.trim() ||
        [commit.subject, commit.author, commit.sha, ...(commit.paths ?? [])].some((value) =>
          String(value ?? "")
            .toLowerCase()
            .includes(historyFilter.trim().toLowerCase()),
        ),
    ),
  );
  const views = [
    { name: "Health", path: "/activity/overview" },
    { name: "Runs", path: "/activity/overview?view=runs" },
    { name: "Usage & retrieval", path: "/activity/overview?view=retrieval" },
    { name: "Improve impact", path: "/activity/improve" },
    { name: "Replay", path: "/activity/replay" },
    { name: "Source history", path: "/activity/history" },
  ];
  async function revealAnchor(anchor: string | null) {
    if (!anchor) return;
    await tick();
    const target = document.getElementById(anchor);
    if (target instanceof HTMLDetailsElement) target.open = true;
    if (target) {
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    }
  }
  async function load() {
    const request = ++generation;
    loading = true;
    error = null;
    refreshSaid = "";
    try {
      if (view === "Health" || view === "Runs" || view === "Usage & retrieval") {
        let nextPulseNote = "";
        const [next, nextPulse, nextRetrieval] = await Promise.all([
          api("/overview", { metricsSince: window }),
          apiState("/overview/pulse").catch((cause: Error) => {
            nextPulseNote = cause.message;
            return null;
          }),
          readState(apiState("/retrieval", { since: view === "Usage & retrieval" ? window : "84d" })),
        ]);
        if (request === generation) {
          overview = next;
          pulse = nextPulse;
          pulseNote = nextPulseNote;
          retrieval = nextRetrieval.data;
          retrievalNote = nextRetrieval.note;
          refreshedAt = new Date().toISOString();
          probedAt = "";
        }
        if (view === "Usage & retrieval") {
          const nextMisses = await readState(apiState("/search/misses", { since: window }));
          if (request === generation) {
            misses = nextMisses.data;
            missesNote = nextMisses.note;
          }
        }
      } else if (view === "Improve impact") {
        const [next, nextRetrieval] = await Promise.all([
          api("/improve/impact", { since }),
          readState(apiState("/retrieval", {})),
        ]);
        if (request === generation) {
          impact = next;
          retrieval = nextRetrieval.data;
          retrievalNote = nextRetrieval.note;
        }
      } else if (view === "Replay") {
        // The replay reads its own data.
      } else if (view === "Source history") {
        const next = await api("/changes", { limit: "100" });
        if (request === generation) {
          changes = next;
          historyFilter = query.get("q") ?? "";
        }
      } else {
        const next = await apiState("/search/misses", { since: window });
        if (request === generation) misses = next;
      }
    } catch (cause) {
      if (request === generation) error = cause;
    } finally {
      if (request === generation) loading = false;
    }
  }
  /** Refresh is disabled while it loads, which drops focus: the button has it again when the page is back. */
  async function refresh() {
    refreshing = true;
    await load();
    refreshing = false;
    if (!error && !loading) refreshSaid = `${view} refreshed.`;
    await tick();
    if (document.activeElement === document.body) refreshButton?.focus();
  }
  async function probe() {
    const request = generation;
    error = null;
    try {
      const health = await api("/health", { probe: "1" });
      if (request === generation && overview) {
        overview = { ...overview, health };
        probedAt = new Date().toISOString();
      }
    } catch (cause) {
      if (request === generation) error = cause;
    }
  }
  function changeWindow(value: string) {
    const params = new URLSearchParams(query);
    params.set(route === "improve" ? "since" : "window", value);
    void navigate(`/activity/${route}?${params}`);
  }
  function filterHistory() {
    const params = new URLSearchParams();
    if (historyFilter) params.set("q", historyFilter);
    void navigate(`/activity/history${params.size ? `?${params}` : ""}`);
  }
  onDestroy(() => {
    generation++;
  });
</script>

<PageHeader title="Activity" tabs={views.map((tab) => ({ name: tab.name, href: appHref(tab.path) }))} current={view}>
  {#snippet actions()}
    {#if view !== "Source history" && view !== "Health" && view !== "Replay"}<label class="period"
        ><span class="sr-only-phone">Period</span><select
          value={route === "improve" ? since : window}
          onchange={(event) => changeWindow(event.currentTarget.value)}
          >{#if route === "improve"}<option value="90d">90 days</option><option value="365d">1 year</option
            >{:else}<option value="7d">7 days</option><option value="30d">30 days</option><option value="90d"
              >90 days</option
            >{/if}</select
        ></label
      >{/if}{#if view !== "Replay"}<button
        class="btn-quiet"
        bind:this={refreshButton}
        onclick={refresh}
        disabled={loading}><Icon name="refresh" /> <span class="sr-only-phone">Refresh</span></button
      >{/if}
  {/snippet}
</PageHeader>
{#if error}<ErrorBlock title={`${view} could not load`} {error} retry={load} />{/if}
<!-- Always in the page, so a refresh and its end are heard while the view stays on screen. -->
<p id="activity-status" role="status" class="sr-only">
  {refreshing ? `Refreshing ${view.toLowerCase()}…` : refreshSaid}
</p>
{#if !shown}<Loading label={`Loading ${view.toLowerCase()}…`} rows={8} />{/if}
{#if shown && (view === "Health" || view === "Runs" || view === "Usage & retrieval")}{#if overview}{#if view !== "Health"}<p
        class="muted small"
      >
        {overview.metrics
          ? `${exactDate(overview.metrics.window.since)} to ${exactDate(overview.metrics.window.until)}`
          : ""}
      </p>{/if}<ActivityOverview
      mode={view === "Health" ? "health" : view === "Runs" ? "runs" : "usage"}
      data={overview}
      {pulse}
      {pulseNote}
      {retrieval}
      {retrievalNote}
      {probe}
      {refreshedAt}
      {probedAt}
      requestedTask={query.get("task") ?? ""}
      requestedRun={query.get("run") ?? ""}
      requestedImprove={query.get("improve") ?? ""}
      requestedAt={query.get("at") ?? ""}
    />{/if}
{:else if shown && view === "Improve impact"}{#if impact}<ActivityImpact
      {impact}
      {retrieval}
      {retrievalNote}
      bind:selectedProcess={impactProcess}
    />{/if}
{:else if view === "Replay"}<ActivityReplay />
{:else if shown && view === "Source history" && changes}<h2>{changes.bundle}</h2>
  <p class="mono wrap small muted">{changes.path}</p>
  {#if !changes.git}<Empty
      text="This bundle is not a Git repository, so it has no history."
    />{:else if changes.error}<ErrorBlock title="The history could not load" error={changes.error} />{:else}<form
      class="history-filter"
      role="search"
      aria-label="Filter commits"
      onsubmit={(event) => {
        event.preventDefault();
        filterHistory();
      }}
    >
      <label>Subject, author or path<input type="search" bind:value={historyFilter} /></label><button
        class="btn-secondary">Filter history</button
      >
    </form>
    <ol class="commits">
      {#each filteredCommits as commit}<li class="commit">
          <div class="commit-head">
            <strong>{commit.subject}</strong><Time value={commit.time} />
          </div>
          <p class="muted small">
            <code>{commit.shortSha ?? commit.sha.slice(0, 8)}</code> by {commit.author ?? "an unnamed author"}
          </p>
          {#if commit.pathCount || commit.paths?.length}<details>
              <summary>{plural(commit.pathCount ?? commit.paths?.length ?? 0, "changed file")}</summary>
              <ul>
                {#each commit.paths ?? [] as path}<li class="mono wrap">{path}</li>{/each}
              </ul>
              {#if (commit.pathCount ?? 0) > (commit.paths?.length ?? 0)}<p>
                  And {plural((commit.pathCount ?? 0) - (commit.paths?.length ?? 0), "more file", "more files")}.
                </p>{/if}
            </details>{/if}
        </li>{/each}
    </ol>
    {#if !filteredCommits.length}<Empty
        text={changes.commits.length ? "No commits match." : "No commits yet."}
      />{/if}{/if}
{/if}
{#if view === "Usage & retrieval"}<section id="search-gaps" class="search-gaps" aria-labelledby="search-gaps-title">
    <h2 id="search-gaps-title">Searches with no results</h2>
    {#if misses}<p class="muted small">
        {number(misses.foundNothing)} of {plural(misses.searches, "search", "searches")}. These had no results on more
        than one day.
      </p>
      {#if repeatedMisses.length}<div class="table-wrap">
          <table {@attach rowLinks}>
            <caption>Searches with no results on more than one day</caption><thead
              ><tr><th>Search</th><th class="num">Times</th><th class="num">Days</th><th>Last searched</th></tr></thead
            ><tbody
              >{#each repeatedMisses as miss}<tr
                  ><th
                    ><a href={appHref(`/library/search?tab=misses&q=${encodeURIComponent(miss.query)}`)}>{miss.query}</a
                    ></th
                  ><td class="num">{number(miss.count)}</td><td class="num">{number(miss.days)}</td><td
                    ><Time value={miss.lastAt} /></td
                  ></tr
                >{/each}</tbody
            >
          </table>
        </div>{:else}<Empty text="No search came back empty on more than one day." />{/if}{:else}<ErrorBlock
        title="These searches could not load"
        error={missesNote}
      />{/if}
  </section>{/if}

<style>
  .period {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .commits {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .commit {
    padding-block: var(--space-3);
    border-block-end: 1px solid var(--border);
  }
  .commit-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-1) var(--space-3);
  }

  .search-gaps {
    margin-block: var(--space-6);
    border-top: 1px solid var(--border);
    padding-top: var(--space-4);
  }
  .search-gaps h2 {
    font-size: var(--text-l);
    font-weight: var(--weight-strong);
  }

  .history-filter {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: var(--space-3);
    margin-block: var(--space-4);
  }
  .history-filter label {
    display: grid;
    gap: var(--space-1);
  }
</style>
