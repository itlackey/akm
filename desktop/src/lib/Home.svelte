<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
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
  import { healthProblems } from "./health-model";
  import { conceptLocation } from "./review-model";
  import Outcome from "./Outcome.svelte";
  import { OUTCOME_LABEL } from "./run-model";
  import type { Health } from "./state/health.svelte";
  import type { Runs } from "./state/runs.svelte";
  import type { Answer } from "./answers.svelte";
  import type { StateResult } from "./client";

  let {
    health,
    queue: waiting,
    runs: week,
  }: { health: Health; queue: Answer<StateResult<"/proposals">>; runs: Runs } = $props();
  /** As many concerns as fit one window with the rest. */
  const CONCERNS = 6;
  /** And as many suggested changes. */
  const CHANGES = 10;
  /** One run's row, and what stands above the first and below the last. */
  const ROW = 40,
    AROUND = 160;

  const queue = $derived(waiting.current);
  const runs = $derived(week.rows);
  const problems = $derived(healthProblems(health.current, runs));
  /** What of the page could not be read now. While anything is here, Home does not say that all is well. */
  const unread = $derived([
    ...(waiting.error ? [{ name: "suggested changes", kept: queue !== undefined }] : []),
    ...(week.error ? [{ name: "runs", kept: runs !== undefined }] : []),
  ]);
  /** The list of runs is as long as the window has room for. */
  const shownRuns = $derived(Math.max(8, Math.floor(((innerHeight.current ?? 0) - AROUND) / ROW)));
  /** How the week's runs ended, in the order of the bar. */
  const outcomes = $derived(
    (["completed", "failed", "running", "waiting", "unknown"] as const)
      .map((outcome) => ({ outcome, count: runs?.filter((run) => run.outcome === outcome).length ?? 0 }))
      .filter(({ count }) => count),
  );
  let checkButton = $state<HTMLButtonElement>();
  /** Reads what is missing again. The button that asked goes away when it works: the one beside it has the focus then. */
  async function retry() {
    // A failure of the checks is kept too: only a new run can put it right.
    await Promise.all([waiting.refresh(), week.refresh(), health.error ? health.check() : health.refresh()]);
    await tick();
    if (document.activeElement === document.body) checkButton?.focus();
  }
</script>

{#snippet checked()}
  <span class="checked" role="status">
    {#if health.checking}Checking…{:else if health.current}Checked <Time value={health.current.checkedAt} />{/if}
  </span>
  <!-- Busy, not disabled: a disabled button drops keyboard focus to the page. -->
  <button
    class="btn-quiet icon-button"
    aria-label="Check health"
    aria-disabled={health.checking}
    bind:this={checkButton}
    onclick={() => health.check()}
    title="Check health"
  >
    <Icon name="refresh" />
  </button>
{/snippet}

<div class="home-page" aria-busy={health.checking}>
  <PageHeader title="Home" titleHidden />
  {#if waiting.error && week.error && !queue && !runs}<ErrorBlock
      title="Home could not load"
      error={waiting.error}
      {retry}
    />{:else}
    {#if health.error}<ErrorBlock title="akm's health could not load" error={health.error} {retry} />
    {:else if unread.length}<Notice tone="warn" title="Some of this page could not load">
        {#each unread as { name, kept } (name)}<p>{kept ? "Not up to date" : "Missing"}: {name}.</p>{/each}
        <button class="btn-secondary" onclick={retry}>Try again</button>
      </Notice>{/if}
    <div class="columns">
      <div class="todo">
        {#if queue?.fullCount}
          <section aria-labelledby="home-review-title">
            <div class="section-head">
              <h2 id="home-review-title">{plural(queue.fullCount, "suggested change")} to review</h2>
              <a class="btn" href={appHref("/review")}>
                <span>Review<span class="sr-only-phone">&nbsp;changes</span></span>
              </a>
            </div>
            <ul class="row-list changes" {@attach rowLinks}>
              {#each queue.proposals.slice(0, CHANGES) as change (change.id)}<li>
                  <a href={appHref(`/review/${encodeURIComponent(change.id)}`)} title={change.ref}>{title(change)}</a>
                  <span class="where">
                    {change.isRetire ? "Archives the asset" : conceptLocation(change.ref, change.type)}
                  </span>
                  <Time value={change.waitingSince} />
                </li>{/each}
            </ul>
          </section>
        {:else if !queue && !waiting.error}<Loading label="Loading suggested changes…" rows={3} />{/if}
        {#if !health.current && !health.error}<section aria-labelledby="home-checking-title">
            <div class="section-head"><h2 id="home-checking-title">Checking your library…</h2></div>
            <Loading label="Checking your library…" rows={4} />
          </section>
        {:else if problems.length}<Attention
            {problems}
            limit={CONCERNS}
            onchange={() => health.refresh()}
            actions={checked}
          />
        {:else if !health.error && !unread.length && queue && runs}
          <section aria-labelledby="home-clear-title">
            <div class="section-head">
              <h2 id="home-clear-title">Nothing needs attention</h2>
              {@render checked()}
            </div>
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
                  <a href={appHref(runsHref({ result: outcome }))}>
                    <i data-outcome={outcome}></i>{number(count)}
                    {OUTCOME_LABEL[outcome].toLowerCase()}
                  </a>
                </li>{/each}
            </ul>
            <ul class="row-list runs" {@attach rowLinks}>
              {#each runs.slice(0, shownRuns) as run (run.key)}<li>
                  <a href={appHref(run.href)} title={run.name}>{run.name}</a>
                  <span><Outcome outcome={run.outcome} /></span>
                  <span class="took num">{run.durationMs === null ? "" : duration(run.durationMs)}</span>
                  <Time value={run.startedAt} />
                </li>{/each}
            </ul>{/if}
        </section>{:else if !week.error}<Loading label="Loading runs…" rows={14} />{/if}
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
  /* The columns of a list are as wide as the longest text in them, in whatever font the desktop has. */
  .changes,
  .runs {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    column-gap: var(--space-4);
  }
  .runs {
    grid-template-columns: minmax(0, 1fr) auto auto auto;
  }
  .changes li,
  .runs li {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    row-gap: var(--space-1);
  }
  /* One line for each: a name too long for its column ends in dots. */
  .changes li > *,
  .runs li > * {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .changes a::first-letter {
    text-transform: uppercase;
  }
  .where,
  .took,
  .row-list :global(time) {
    color: var(--muted);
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
    .runs {
      grid-template-columns: minmax(0, 1fr) auto auto;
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
    .runs {
      grid-template-columns: minmax(0, 1fr) auto auto auto;
    }
    .runs .took {
      display: inline;
    }
  }
  @media (width < 48rem) {
    .changes,
    .runs {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .changes a {
      grid-column: 1 / -1;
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
