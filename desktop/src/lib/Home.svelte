<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { innerHeight } from "svelte/reactivity/window";
  import Attention from "./Attention.svelte";
  import { runsHref } from "./activity-address";
  import { appHref, title } from "./client";
  import Icon from "./Icon.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";
  import { rowLinks } from "./ui/row-links";
  import { duration, number, plural } from "./format";
  import { healthProblems, notRun } from "./health-model";
  import { conceptLocation } from "./review-model";
  import Outcome from "./Outcome.svelte";
  import { OUTCOME_LABEL, type RunRow } from "./run-model";
  import { forget, knownState, reread } from "./state/answers";
  import { readHealth } from "./state/health.svelte";
  import { readRuns } from "./state/runs.svelte";
  import { workspace } from "./state/workspace.svelte";
  import type { ActivityHealth } from "./activity-types";
  import type { ProposalQueue } from "./types";

  /** As many of each as fit one window together. */
  const CHANGES = 10;
  const CONCERNS = 6;
  /** One run's row, and what stands above the first and below the last. */
  const ROW = 38,
    AROUND = 160;

  let health = $state.raw<ActivityHealth | null>(null);
  let runs = $state.raw<RunRow[] | null>(null);
  let queue = $state<ProposalQueue | null>(null);
  let loading = $state(false);
  let loaded = $state(false),
    checksRead = $state(false);
  /** When the checks were last read; "" when they could not be. */
  let checkedAt = $state("");
  let error = $state<unknown>(null);
  let generation = 0;
  let checkButton = $state<HTMLButtonElement>();

  const problems = $derived(healthProblems(health, runs));
  /** What of the page could not be read. While anything is here, Home does not say that all is well. */
  const missing = $derived([...(queue ? [] : ["suggested changes"]), ...(runs ? [] : ["runs"])]);
  const waiting = $derived(notRun(health));
  /** The list of runs is as long as the window has room for. */
  const shownRuns = $derived(Math.max(8, Math.floor(((innerHeight.current ?? 0) - AROUND) / ROW)));
  /** How the week's runs ended, in the order of the bar. */
  const outcomes = $derived(
    (["completed", "failed", "running", "waiting", "unknown"] as const)
      .map((outcome) => ({ outcome, count: runs?.filter((run) => run.outcome === outcome).length ?? 0 }))
      .filter(({ count }) => count),
  );
  /** `quiet`: an answer changed behind the page, which stays as it is until the new ones are here. */
  async function load(quiet = false) {
    const mine = ++generation;
    if (!quiet) {
      loading = true;
      error = null;
    }
    // The checks take the longest, so what else the page shows does not wait for them.
    const [recent, changes] = await Promise.allSettled([
      readRuns("7d"),
      knownState("/proposals", { status: "pending", limit: String(CHANGES) }),
    ]);
    if (mine !== generation) return;
    runs = recent.status === "fulfilled" ? recent.value.rows : null;
    queue = changes.status === "fulfilled" ? changes.value : null;
    workspace.pendingCount = queue?.fullCount ?? null;
    loaded = true;
    const [checks] = await Promise.allSettled([readHealth()]);
    if (mine !== generation) return;
    health = checks.status === "fulfilled" ? checks.value : null;
    error = checks.status === "rejected" ? checks.reason : null;
    checkedAt = health ? new Date().toISOString() : "";
    checksRead = true;
    loading = false;
  }
  /** A retry button may be gone once the snapshot loads, so focus goes to the refresh control first, not to the page. */
  function retry() {
    checkButton?.focus();
    check();
  }
  function check() {
    forget();
    void load();
  }
  reread(() => load(true));
  onMount(() => {
    void load();
    return () => generation++;
  });
</script>

{#snippet checked()}
  <span class="checked" role="status"
    >{#if loading}Checking…{:else if checkedAt}Checked <Time value={checkedAt} />{/if}</span
  >
  <!-- Busy, not disabled: a disabled button drops keyboard focus to the page. -->
  <button
    class="btn-quiet icon-button"
    bind:this={checkButton}
    aria-label="Check health"
    aria-disabled={loading}
    onclick={check}
    title="Check health. The connections are tested in Activity, Health."><Icon name="refresh" /></button
  >
{/snippet}

<div class="home-page" aria-busy={loading}>
  <PageHeader title="Home" titleHidden />
  <!-- Once loaded, the page stays on screen while it refreshes, so the page does not blank and focus is kept. -->
  {#if !loaded}<Loading label="Loading…" rows={8} />{:else if checksRead && !health && !runs && !queue}<ErrorBlock
      title="Home could not load"
      {error}
      {retry}
    />{:else}
    {#if error}<ErrorBlock title={queue ? "akm's health could not load" : "Home could not load"} {error} {retry} />
    {:else if missing.length}<Notice tone="warn" title="Some of this page could not load">
        <p>Missing: {missing.join(", ")}.</p>
        <button class="btn-secondary" aria-disabled={loading} onclick={retry}>Try again</button>
      </Notice>{/if}
    <div class="columns">
      <div class="todo">
        {#if queue?.fullCount}
          <section aria-labelledby="home-review-title">
            <div class="section-head">
              <h2 id="home-review-title">{plural(queue.fullCount, "suggested change")} to review</h2>
              <a class="btn" href={appHref("/review")}
                ><span>Review<span class="sr-only-phone">&nbsp;changes</span></span></a
              >
            </div>
            <ul class="row-list changes" {@attach rowLinks}>
              {#each queue.proposals as change (change.id)}<li>
                  <a href={appHref(`/review/${encodeURIComponent(change.id)}`)} title={change.ref}>{title(change)}</a>
                  <span class="where"
                    >{change.isRetire ? "Archives the asset" : conceptLocation(change.ref, change.type)}</span
                  >
                  <Time value={change.waitingSince} />
                </li>{/each}
            </ul>
          </section>
        {/if}
        {#if !checksRead}<section aria-labelledby="home-checking-title">
            <div class="section-head"><h2 id="home-checking-title">Checking your library…</h2></div>
            <Loading label="Checking your library…" rows={4} />
          </section>
        {:else if problems.length}<Attention {problems} limit={CONCERNS} onchange={load} actions={checked} />
        {:else if !error && !missing.length}
          <section aria-labelledby="home-clear-title">
            <div class="section-head">
              <h2 id="home-clear-title">Nothing needs attention</h2>
              {@render checked()}
            </div>
            {#if waiting}<p class="muted">
                {plural(waiting, "check has", "checks have")} not run yet.
                <a href={appHref("/activity/health")}>Run all checks</a>
              </p>{/if}
          </section>
        {:else}{@render checked()}{/if}
      </div>
      {#if runs}<section aria-labelledby="home-runs-title">
          <div class="section-head">
            <h2 id="home-runs-title">
              {runs.length ? `${plural(runs.length, "run")} this week` : "No runs this week"}
            </h2>
            <a href={appHref("/activity/runs")}>All runs</a>
          </div>
          {#if runs.length}
            <div class="bar" aria-hidden="true">
              {#each outcomes as { outcome, count } (outcome)}<span data-outcome={outcome} style:flex-grow={count}
                ></span>{/each}
            </div>
            <ul class="plain legend">
              {#each outcomes as { outcome, count } (outcome)}<li>
                  <a href={appHref(runsHref({ result: outcome }))}
                    ><i data-outcome={outcome}></i>{number(count)} {OUTCOME_LABEL[outcome].toLowerCase()}</a
                  >
                </li>{/each}
            </ul>
            <ul class="row-list runs" {@attach rowLinks}>
              {#each runs.slice(0, shownRuns) as run (run.key)}<li>
                  <a href={appHref(run.href)}>{run.name}</a>
                  <span><Outcome outcome={run.outcome} /></span>
                  <span class="took num">{run.durationMs === null ? "" : duration(run.durationMs)}</span>
                  <Time value={run.startedAt} />
                </li>{/each}
            </ul>{/if}
        </section>{/if}
    </div>
  {/if}
</div>

<style>
  .home-page section,
  .todo > :global(section) {
    margin: 0;
  }
  .columns {
    display: grid;
    gap: var(--space-6) var(--space-7);
  }
  .todo {
    display: grid;
    align-content: start;
    gap: var(--space-6) var(--space-7);
    min-inline-size: 0;
  }
  .checked {
    margin-inline-start: auto;
    color: var(--muted);
    font-size: var(--text-xs);
  }
  .changes li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 14rem) 7rem;
    gap: var(--space-1) var(--space-4);
  }
  .runs li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 5.5rem 5rem 7.5rem;
    gap: var(--space-1) var(--space-3);
  }
  .row-list a {
    overflow-wrap: anywhere;
  }
  .changes a::first-letter {
    text-transform: uppercase;
  }
  .where,
  .took,
  .row-list :global(time) {
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .row-list :global(time) {
    text-align: end;
  }
  .bar {
    display: flex;
    gap: 2px;
    block-size: var(--space-2);
    overflow: hidden;
    border-radius: var(--radius-xs);
  }
  .bar span {
    min-inline-size: var(--space-1);
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--space-4);
    padding-block: var(--space-2) var(--space-3);
    & a {
      display: inline-flex;
      align-items: center;
      gap: var(--space-2);
      min-block-size: var(--target-min);
      color: var(--muted);
      text-decoration: none;
      &:hover {
        color: var(--text);
        text-decoration: underline;
      }
    }
    & i {
      inline-size: var(--space-2);
      block-size: var(--space-2);
      border-radius: 2px;
    }
  }
  [data-outcome] {
    background: var(--border-strong);
  }
  [data-outcome="completed"] {
    background: var(--ok);
  }
  [data-outcome="failed"] {
    background: var(--fail);
  }
  [data-outcome="running"] {
    background: var(--link);
  }
  /* What waits for the person, beside what akm did. On a large screen each of the three is a column. */
  @container page (width >= 60rem) {
    .columns {
      grid-template-columns: minmax(0, 7fr) minmax(0, 6fr);
    }
    .runs li {
      grid-template-columns: minmax(0, 1fr) 5.5rem 6.5rem;
    }
    .runs .took {
      display: none;
    }
  }
  @container page (width >= 100rem) {
    .columns {
      grid-template-columns: minmax(0, 7fr) minmax(0, 4fr);
    }
    .todo {
      grid-template-columns: repeat(auto-fit, minmax(28rem, 1fr));
    }
    .changes li {
      grid-template-columns: minmax(0, 1fr) minmax(0, 11rem) 6rem;
    }
    .runs li {
      grid-template-columns: minmax(0, 1fr) 5.5rem 5rem 7.5rem;
    }
    .runs .took {
      display: inline;
    }
  }
  @media (width < 48rem) {
    .changes li {
      grid-template-columns: minmax(0, 1fr) auto;
      & a {
        grid-column: 1 / -1;
      }
    }
    .runs li {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .runs .took {
      display: none;
    }
    .runs :global(time) {
      text-align: start;
    }
    .runs li:nth-child(n + 9) {
      display: none;
    }
  }
</style>
