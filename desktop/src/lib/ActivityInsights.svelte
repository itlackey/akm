<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Insights: is search finding what is needed, and are accepted changes holding up. Each answer is a sentence with
  // the list that leads to something to do. A drawing only where there are enough weeks to have a shape.
  import { onDestroy, untrack } from "svelte";
  import { type Window, WINDOWS } from "./activity-address";
  import type { ActivityImpact } from "./activity-types";
  import { api, appHref, type StateResult } from "./client";
  import { nameTitle, number, plural, shortDate } from "./format";
  import { changesVerdict, HARM, searchVerdict, whole } from "./insights-model";
  import { navigate, openAsset } from "./navigation";
  import { conceptLocation } from "./review-model";
  import { knownState, reread } from "./state/answers";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import { rowLinks } from "./ui/row-links";
  import Segmented from "./ui/Segmented.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";

  let { query, onload }: { query: URLSearchParams; onload: () => void } = $props();
  type Misses = StateResult<"/search/misses">;
  const PERIODS = ["7d", "30d", "90d"] as const;
  const FEW = 5;
  const period = $derived<Window>(PERIODS.find((one) => one === query.get("window")) ?? "30d");

  let misses = $state.raw<Misses | null>(null),
    twice = $state.raw<Misses | null>(null),
    trend = $state.raw<StateResult<"/retrieval"> | null>(null),
    impact = $state.raw<ActivityImpact | null>(null),
    of = $state<Window | null>(null),
    searchError = $state<unknown>(null),
    impactError = $state<unknown>(null),
    view = $state<"chart" | "table">("chart"),
    shown = $state(FEW),
    generation = 0;

  export async function load() {
    const mine = ++generation;
    const since = period;
    searchError = impactError = null;
    const keep = { "7d": "14d", "30d": "60d", "90d": "" }[since as "7d" | "30d" | "90d"];
    const [search, changes] = await Promise.allSettled([
      // akm keeps 90 days of searches, so the longest period has none before it to compare with.
      Promise.all([
        knownState("/search/misses", { since }),
        keep ? knownState("/search/misses", { since: keep }) : null,
        knownState("/retrieval", { since }),
      ]),
      knownState("/improve/impact", { since }),
    ]);
    if (mine !== generation) return;
    if (search.status === "fulfilled") [misses, twice, trend] = search.value;
    else searchError = search.reason;
    if (changes.status === "fulfilled") impact = changes.value.available ? changes.value : null;
    else impactError = changes.reason;
    if (searchError && impactError) return;
    shown = FEW;
    of = since;
    onload();
  }
  $effect(() => {
    void period;
    untrack(() => void load());
  });
  reread(load);
  onDestroy(() => {
    generation++;
  });

  const search = $derived(misses && of && searchVerdict(misses, twice, of));
  const changes = $derived(impact && of && changesVerdict(impact.summary, of));
  const weeks = $derived(trend?.weekly ?? []);
  // Below five weeks the sentence says all there is.
  const drawn = $derived(weeks.filter((week) => week.n > 0).length >= 5);
  const day = (week: string) =>
    new Date(`${week}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  /** A rejection that was taken back is no change that caused a problem. */
  const harm = $derived(impact?.harm.filter((item) => item.kind !== "reopened") ?? []);
  const judge = $derived(impact?.judgeAndYou.judge);
  const changeHref = (id: string) =>
    `/review/${encodeURIComponent(id)}?${new URLSearchParams({ status: "recent", returnTo: `/activity/insights?window=${period}` })}`;
</script>

<div>
  <div class="toolbar">
    <label
      ><span class="sr-only">Period</span><select
        value={period}
        onchange={(event) => navigate(`/activity/insights?window=${event.currentTarget.value}`)}
        >{#each PERIODS as value (value)}<option {value}>Last {WINDOWS[value]}</option>{/each}</select
      ></label
    >
  </div>
  <!-- With nothing read there is one failure to say, and no question to answer. -->
  {#if searchError && impactError}<ErrorBlock title="Insights could not load" error={searchError} retry={load} />
  {:else if !of}<Loading label="Loading insights…" rows={14} />{:else}<div class="answers" class:stale={of !== period}>
      <section aria-labelledby="search-title">
        <h2 id="search-title">Is search finding what you need?</h2>
        {#if searchError}<ErrorBlock title="The searches could not load" error={searchError} retry={load} />
        {:else if !search}<Empty text={`No searches in the last ${WINDOWS[of]}.`} />
        {:else}<div class="columns">
            <div>
              <p class="verdict">
                <strong>{search.share}</strong>
                <span title="A search that returned at least one asset">of searches found something</span>
              </p>
              <p>{search.counted} {search.compared}</p>
              {#if drawn}<div class="weeks">
                  <div class="weeks-head">
                    <h3>Searches that found something, by week</h3>
                    <Segmented
                      label="Show the weeks as"
                      options={[
                        { value: "chart", label: "Chart" },
                        { value: "table", label: "Table" },
                      ]}
                      bind:value={view}
                    />
                  </div>
                  {#if view === "chart"}<div
                      class="chart"
                      role="img"
                      aria-label="Percent of searches that found something, by week. The table has the same figures."
                    >
                      {#each weeks as week (week.week)}<div
                          class="column"
                          class:partial={week.partial}
                          title={week.rate === null
                            ? `Week of ${day(week.week)}: no searches`
                            : `Week of ${day(week.week)}: ${week.n - week.x} of ${plural(week.n, "search", "searches")} found something${week.partial ? ". Not a whole week." : ""}`}
                        >
                          <span class="space"
                            >{#if week.rate !== null}<span class="value num">{whole(1 - week.rate)}</span><span
                                class="fill"
                                style:block-size={`${Math.round((1 - week.rate) * 100)}%`}
                              ></span>{/if}</span
                          ><span class="week">{day(week.week)}</span>
                        </div>{/each}
                    </div>
                    {#if weeks.some((week) => week.partial)}<p class="muted small">
                        Lighter: not a whole week.
                      </p>{/if}{:else}<div class="table-wrap">
                      <table>
                        <caption>Searches that found something, by week</caption>
                        <thead
                          ><tr
                            ><th scope="col">Week of</th><th scope="col" class="num">Searches</th><th
                              scope="col"
                              class="num">Found something</th
                            ><th scope="col" class="num">Share</th></tr
                          ></thead
                        >
                        <tbody
                          >{#each weeks as week (week.week)}<tr
                              ><th scope="row">{day(week.week)}{week.partial ? " (not a whole week)" : ""}</th><td
                                class="num">{number(week.n)}</td
                              ><td class="num">{number(week.n - week.x)}</td><td class="num"
                                >{week.rate === null ? "No data" : whole(1 - week.rate)}</td
                              ></tr
                            >{/each}</tbody
                        >
                      </table>
                    </div>{/if}
                </div>{/if}
            </div>
            {#if misses?.misses.length}<div>
                <h3>Searches with no results</h3>
                <div class="table-wrap">
                  <table {@attach rowLinks}>
                    <caption>Searches with no results</caption>
                    <thead
                      ><tr
                        ><th scope="col">Search</th><th scope="col" class="num">Times</th><th scope="col"
                          >Last searched</th
                        ></tr
                      ></thead
                    >
                    <tbody
                      >{#each misses.misses.slice(0, FEW) as miss (miss.query)}<tr
                          ><th scope="row" class="wrap"
                            ><a href={appHref(`/library/search?${new URLSearchParams({ q: miss.query })}`)}
                              >{miss.query}</a
                            ></th
                          ><td class="num">{number(miss.count)}</td><td><Time value={miss.lastAt} /></td></tr
                        >{/each}</tbody
                    >
                  </table>
                </div>
                {#if misses.misses.length > FEW}<p class="all">
                    <a href={appHref("/library/search?tab=misses")}>View all searches with no results</a>
                  </p>{/if}
              </div>{/if}
          </div>
        {/if}
      </section>

      <section aria-labelledby="changes-title">
        <h2 id="changes-title">Are accepted changes holding up?</h2>
        {#if impactError}<ErrorBlock title="The changes could not load" error={impactError} retry={load} />
        {:else if !impact || !changes}<Empty text="No suggested changes from improve runs yet." />
        {:else}<div class="columns">
            <div>
              {#if changes.share}<p class="verdict">
                  <strong>{changes.share}</strong> of accepted changes were kept
                </p>{/if}
              <p>{changes.text}</p>
              {#if judge && judge.accepted + judge.reverted > 0}<p>
                  Of all changes that were accepted automatically, {number(judge.accepted)} stayed and {number(
                    judge.reverted,
                  )}
                  {judge.reverted === 1 ? "was" : "were"} reverted.
                </p>{/if}
              {#if impact.errors}<Notice tone="warn"
                  ><p>Some records could not be read, so these figures may be too low.</p></Notice
                >{/if}
            </div>
            {#if harm.length}<div>
                <h3>Changes that caused problems</h3>
                {#if !impact.usageComplete}<p class="muted">
                    Ratings are recorded from {shortDate(impact.usageSince)}.
                  </p>{/if}
                <div class="table-wrap">
                  <table {@attach rowLinks}>
                    <caption>Changes that caused problems</caption>
                    <thead
                      ><tr
                        ><th scope="col">Asset</th><th scope="col">What happened</th><th scope="col" class="date"
                          >When</th
                        ></tr
                      ></thead
                    >
                    <tbody
                      >{#each harm.slice(0, shown) as item, index (index)}<tr
                          ><th scope="row" class="wrap"
                            ><a href={item.proposalId ? appHref(changeHref(item.proposalId)) : openAsset(item.ref)}
                              >{item.title || nameTitle(item.ref)}</a
                            ><span class="row-more">{conceptLocation(item.ref)}</span></th
                          ><td
                            >{HARM[item.kind] ?? item.detail}<span class="row-more when"><Time value={item.at} /></span
                            ></td
                          ><td class="date"><Time value={item.at} /></td></tr
                        >{/each}</tbody
                    >
                  </table>
                </div>
                <ShowMore bind:shown total={harm.length} step={20} one="change" />
              </div>{/if}
          </div>
        {/if}
      </section>
    </div>{/if}
</div>

<style>
  /* Each question has its figure, and beside it the list to act on. */
  .columns {
    display: grid;
    gap: var(--space-5) var(--space-7);
    & > div {
      min-inline-size: 0;
    }
    & > div > h3:first-child {
      margin-block-start: 0;
    }
  }
  @container page (width >= 60rem) {
    .columns:has(> div + div) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .toolbar {
    margin-block-end: var(--space-5);
  }
  .stale {
    opacity: 0.5;
  }
  section + section {
    margin-block-start: var(--space-6);
    padding-block-start: var(--space-6);
    border-block-start: 1px solid var(--border);
  }
  h3 {
    margin-block: var(--space-5) var(--space-2);
  }
  .verdict {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-2);
    margin-block-end: var(--space-1);
    font-size: var(--text-m);
  }
  .verdict strong {
    font-size: var(--text-stat);
    font-weight: var(--weight-strong);
    line-height: var(--leading-tight);
  }
  .weeks-head {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    justify-content: space-between;
    gap: var(--space-2);
    margin-block: var(--space-5) var(--space-3);
  }
  .weeks-head h3 {
    margin: 0;
  }
  .chart {
    display: flex;
    gap: var(--space-1);
    border-block-end: 1px solid var(--border);
    margin-block-end: var(--space-5);
  }
  .column {
    position: relative;
    flex: 1 1 0;
    min-inline-size: 0;
  }
  .space {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-end;
    block-size: 8rem;
  }
  .value {
    color: var(--muted);
    font-size: var(--text-xs);
  }
  .fill {
    inline-size: 100%;
    max-inline-size: 24px;
    min-block-size: 1px;
    border-radius: var(--radius-xs) var(--radius-xs) 0 0;
    background: var(--s1);
  }
  .column:hover .value {
    color: var(--text);
    font-weight: var(--weight-strong);
  }
  .partial .fill {
    opacity: 0.45;
  }
  .week {
    position: absolute;
    inset-block-start: calc(100% + var(--space-1));
    inset-inline: 0;
    color: var(--muted);
    font-size: var(--text-xs);
    text-align: center;
    white-space: nowrap;
  }
  .when {
    display: none;
  }
  .all {
    margin-block-start: var(--space-3);
  }
  @media (width < 48rem) {
    /* A phone has no column for the date: it stands under what happened. */
    .date {
      display: none;
    }
    .when {
      display: block;
    }
    /* A phone has room for every third week's name. */
    .column:not(:nth-child(3n + 1)) .week {
      display: none;
    }
    .week {
      text-align: start;
    }
  }
</style>
