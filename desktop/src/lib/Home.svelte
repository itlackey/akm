<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { api, apiState, appHref } from "./client";
  import BackupsPrune from "./BackupsPrune.svelte";
  import Icon from "./Icon.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";
  import { number, plural } from "./format";
  import { homeConcerns, homeCoverage, pruneSummary, taskOutcomes } from "./home-model";
  import { refreshContext, workspace } from "./state/workspace.svelte";
  import type { ActivityOverview, ActivityPulse } from "./activity-types";

  let data = $state<ActivityOverview | null>(null);
  let pulse = $state<ActivityPulse | null>(null);
  let pulseNote = $state("");
  let loading = $state(false);
  let refreshedAt = $state("");
  let error = $state<unknown>(null);
  let pruned = $state("");
  let generation = 0;
  let checkButton = $state<HTMLButtonElement>();

  const concerns = $derived(homeConcerns(data));
  const coverage = $derived(homeCoverage(data, pulse));
  const outcomes = $derived(taskOutcomes(data, pulse));
  const checks = $derived([...(data?.health?.hardChecks ?? []), ...(data?.health?.advisories ?? [])]);
  const passing = $derived(checks.filter((check) => check.status === "pass").length);
  const unknown = $derived(checks.filter((check) => check.status === "unknown").length);
  async function load() {
    const mine = ++generation;
    loading = true;
    error = null;
    const [overview, weekly] = await Promise.allSettled([
      api("/overview", { metricsSince: "7d" }),
      apiState("/overview/pulse"),
      refreshContext(),
    ]);
    if (mine !== generation) return;
    data = overview.status === "fulfilled" ? overview.value : null;
    pulse = weekly.status === "fulfilled" ? weekly.value : null;
    pulseNote = weekly.status === "rejected" && weekly.reason instanceof Error ? weekly.reason.message : "";
    if (overview.status === "rejected") error = overview.reason;
    refreshedAt = new Date().toISOString();
    loading = false;
  }
  /** A retry button may be gone once the snapshot loads, so focus goes to the refresh control first, not to the page. */
  function retry() {
    if (loading) return;
    checkButton?.focus();
    void load();
  }
  onMount(() => {
    void load();
    return () => generation++;
  });
</script>

<div class="home-page" aria-busy={loading}>
  <PageHeader title="Home">
    {#snippet actions()}
      <!-- Busy, not disabled: a disabled button drops keyboard focus to the page. -->
      <button
        class="btn-secondary"
        bind:this={checkButton}
        aria-disabled={loading}
        onclick={() => !loading && load()}
        title="Network checks are in Activity"><Icon name="refresh" />{loading ? "Checking…" : "Check health"}</button
      >
    {/snippet}
    <!-- A live region: the start and the end of a refresh are heard, not only repainted. -->
    <span role="status"
      >{#if loading}Checking…{:else if refreshedAt}Checked <Time value={refreshedAt} />{/if}</span
    >
  </PageHeader>
  {#if error}<ErrorBlock title="Your library's health could not load" {error} {retry} />{/if}
  {#if loading && !refreshedAt}<Loading label="Loading…" rows={8} />{/if}

  <!-- Once loaded, the page stays on screen while it refreshes, so the page does not blank and focus is kept. -->
  {#if !loading || refreshedAt}
    <div class="home-columns">
      <section class="home-attention" aria-labelledby="home-attention-title">
        <div class="home-section-title">
          <h2 id="home-attention-title">Needs attention</h2>
          {#if concerns.length}<span class="home-count"
              >{concerns.length}<span class="sr-only"
                >{" "}{concerns.length === 1 ? "item needs" : "items need"} attention</span
              ></span
            >{/if}
        </div>
        {#if pruned}<p class="home-pruned muted small" role="status">Removed {pruned}.</p>{/if}
        {#if concerns.length}
          <ul class="home-concerns">
            {#each concerns.slice(0, 4) as item}
              <li>
                <span
                  role="img"
                  class="home-signal"
                  class:failure={item.tone === "fail"}
                  aria-label={item.tone === "fail" ? "Failure" : "Warning"}
                  ><Icon name={item.tone === "fail" ? "alert" : "warning"} /></span
                >
                <div class="home-concern-copy">
                  <h3>{item.title}</h3>
                  <p>{item.description}</p>
                  {#if item.key === "data-dir-usage"}<BackupsPrune
                      onDone={(result) => {
                        pruned = pruneSummary(result);
                        void load();
                      }}
                    />{/if}
                </div>
                <a
                  href={appHref(item.href)}
                  class="home-detail-link"
                  aria-label={`${item.action}: ${item.title}, in ${item.destination}`}
                  >{item.action}<Icon name="arrow-right" /></a
                >
              </li>
            {/each}
          </ul>
          {#if concerns.length > 4}<a class="home-more" href={appHref("/activity/overview")}
              >View all health checks and activity <Icon name="arrow-right" /></a
            >{/if}
        {:else}<div class="home-empty">
            <Icon name={coverage.length ? "warning" : "check"} size={24} />
            <h3>{coverage.length ? "Some checks could not load" : "Nothing needs attention"}</h3>
            {#if !coverage.length && unknown}<p>{plural(unknown, "check has", "checks have")} no result yet.</p>{/if}
            <a href={appHref("/activity/overview")}>View health details <Icon name="arrow-right" /></a>
          </div>{/if}
        {#if coverage.length}<div class="home-coverage" role="status">
            <strong>Some of this page could not load</strong>
            <p>Missing: {coverage.join(", ")}.{pulseNote ? ` ${pulseNote}` : ""}</p>
            {#if !error}<button class="btn-quiet" aria-disabled={loading} onclick={retry}>Try again</button>{/if}
          </div>{/if}
      </section>
      <aside class="home-sidebar">
        <h2>Quick actions</h2>
        <nav class="home-shortcuts" aria-label="Quick actions">
          <a href={appHref("/library/search")}><Icon name="search" />Find an asset<Icon name="chevron-right" /></a>
          <a href={appHref("/library/files?" + new URLSearchParams({ bundle: workspace.defaultWriteTarget, path: "" }))}
            ><Icon name="plus" />Create in Files<Icon name="chevron-right" /></a
          >
          <a href={appHref("/settings/bundles")}><Icon name="folder" />Manage bundles<Icon name="chevron-right" /></a>
        </nav>
        <div class="home-glance">
          <h3>At a glance</h3>
          <dl>
            <div>
              <dt>Passing checks</dt>
              <dd>{data?.health ? `${passing} of ${checks.length}` : "No data"}</dd>
            </div>
            <div>
              <dt>Not measured</dt>
              <dd>{data?.health ? unknown : "No data"}</dd>
            </div>
            <div>
              <dt>Enabled bundles</dt>
              <dd>
                {workspace.bundlesReady
                  ? `${workspace.bundles.filter((bundle) => bundle.enabled).length} of ${workspace.bundles.length}`
                  : "No data"}
              </dd>
            </div>
          </dl>
          <a href={appHref("/activity/overview")} class="home-health-link">Health details <Icon name="arrow-right" /></a
          >
        </div>
      </aside>
    </div>
    <div class="home-bottom">
      <section aria-labelledby="home-runs-title">
        <div class="home-section-title">
          <h2 id="home-runs-title">Task runs</h2>
          <a href={appHref("/activity/overview?view=runs&window=7d")} class="home-detail-link"
            >All activity<Icon name="arrow-right" /></a
          >
        </div>
        {#if outcomes && outcomes.total > 0}
          <figure class="home-runs">
            <figcaption class="home-run-totals">
              <span><strong>{number(outcomes.completed)}</strong> completed</span><span
                ><strong>{number(outcomes.failed)}</strong> failed</span
              >{#if outcomes.other}<span><strong>{number(outcomes.other)}</strong> with no result</span>{/if}
            </figcaption>
            <div
              class="home-run-bar"
              role="img"
              aria-label={`${outcomes.completed} completed, ${outcomes.failed} failed, ${outcomes.other} with no result. ${plural(outcomes.total, "task run")} in the last 7 days.`}
            >
              {#if outcomes.completed}<span class="completed" style:flex={outcomes.completed}
                ></span>{/if}{#if outcomes.failed}<span class="failed" style:flex={outcomes.failed}
                ></span>{/if}{#if outcomes.other}<span class="other" style:flex={outcomes.other}></span>{/if}
            </div>
            <div class="home-run-legend">
              <span><i class="completed" aria-hidden="true"></i>Completed</span><span
                ><i class="failed" aria-hidden="true"></i>Failed</span
              >{#if outcomes.other}<span><i class="other" aria-hidden="true"></i>No result</span>{/if}
            </div>
            <p class="muted small">{plural(outcomes.total, "task run")} in the last 7 days</p>
          </figure>
        {:else}<p class="home-no-runs">
            {outcomes ? "No task runs in the last 7 days." : "Task runs could not load."}
          </p>{/if}
      </section>
      <section class="home-review" aria-labelledby="home-review-title">
        <h2 id="home-review-title">
          {workspace.pendingCount === null
            ? "Suggested changes could not load"
            : workspace.pendingCount === 0
              ? "Nothing to review"
              : `${plural(workspace.pendingCount, "suggested change")} to review`}
        </h2>
        <a class:btn-secondary={!workspace.pendingCount} class="btn" href={appHref("/review")}
          >Open Review<Icon name="arrow-right" /></a
        >
      </section>
    </div>
  {/if}
</div>

<style>
  .home-page :is(h2, h3, p, figure) {
    margin: 0;
  }
  .home-page section {
    margin: 0;
  }
  .home-page h2 {
    font-size: var(--text-l);
    line-height: var(--leading);
    letter-spacing: var(--tracking-snug);
  }
  .home-page h3 {
    font-size: var(--text-s);
    line-height: var(--leading);
    font-weight: var(--weight-strong);
  }
  .home-columns {
    display: grid;
    grid-template-columns: minmax(0, 1.85fr) minmax(0, 1fr);
    gap: var(--space-6);
  }
  .home-attention {
    padding: var(--space-5);
    border-radius: var(--radius-large);
    background: var(--surface);
    align-self: start;
  }
  .home-section-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    margin-bottom: var(--space-4);
  }
  .home-pruned {
    margin-bottom: var(--space-4);
  }
  .home-count {
    font-size: var(--text-xs);
    font-weight: var(--weight-strong);
    background: var(--surface-2);
    padding: 2px var(--space-2);
    border-radius: var(--radius-xs);
  }
  .home-concerns {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .home-concerns li {
    display: grid;
    grid-template-columns: 32px minmax(0, 1fr) auto;
    gap: var(--space-3);
    align-items: start;
    padding: var(--space-5) 0;
    border-top: 1px solid var(--border);
  }
  .home-concerns li:last-child {
    padding-bottom: var(--space-2);
  }
  .home-concern-copy p {
    font-size: var(--text-xs);
    line-height: var(--leading);
    color: var(--muted);
    margin-top: var(--space-1);
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .home-signal {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: var(--radius);
    color: var(--warn);
    background: var(--warn-bg);
  }
  .home-signal.failure {
    color: var(--fail);
    background: var(--fail-bg);
  }
  .home-detail-link,
  .home-more,
  .home-health-link {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 32px;
    text-decoration: none;
    color: var(--text);
    font-size: var(--text-s);
    font-weight: var(--weight-medium);
  }
  .home-detail-link {
    white-space: nowrap;
    padding: var(--space-1) 0;
  }
  .home-page a:hover {
    color: var(--link);
    text-decoration: underline;
  }
  .home-more {
    margin-top: var(--space-4);
  }
  .home-shortcuts {
    display: grid;
    gap: var(--space-1);
    margin-top: var(--space-4);
  }
  .home-shortcuts a {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-2);
    min-height: 48px;
    color: var(--text);
    text-decoration: none;
    border-radius: var(--radius);
  }
  .home-shortcuts a:hover {
    background: var(--surface-2);
  }
  .home-shortcuts a :global(svg:last-child) {
    margin-left: auto;
    color: var(--muted);
  }
  .home-glance {
    border-top: 1px solid var(--border);
    padding-top: var(--space-5);
    margin-top: var(--space-5);
  }
  .home-glance dl {
    display: grid;
    gap: var(--space-4);
    margin: var(--space-4) 0 var(--space-3);
    font-size: var(--text-s);
  }
  .home-glance dl div {
    display: flex;
    justify-content: space-between;
    gap: var(--space-4);
  }
  .home-glance dt {
    font-weight: normal;
  }
  .home-glance dd {
    margin: 0;
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  .home-bottom {
    display: grid;
    grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr);
    gap: var(--space-6);
    margin-top: var(--space-6);
  }
  .home-review {
    border-left: 1px solid var(--border);
    padding: var(--space-2) 0 var(--space-2) var(--space-6);
    display: flex;
    align-items: flex-start;
    flex-direction: column;
    gap: var(--space-3);
    justify-content: center;
  }
  .home-review a.btn {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    margin-top: var(--space-1);
    text-decoration: none;
  }
  .home-review a.btn:not(.btn-secondary):hover {
    color: var(--on-accent);
  }
  .home-runs {
    padding-top: var(--space-3);
  }
  .home-run-totals {
    display: flex;
    gap: var(--space-4);
    flex-wrap: wrap;
    font-size: var(--text-xs);
    color: var(--muted);
  }
  .home-run-totals strong {
    font-size: var(--text-title);
    letter-spacing: var(--tracking-snug);
    font-weight: var(--weight-strong);
    color: var(--text);
    margin-right: var(--space-1);
    font-variant-numeric: tabular-nums;
  }
  .home-run-bar {
    display: flex;
    gap: var(--space-1);
    height: 28px;
    border-radius: var(--radius-xs);
    overflow: hidden;
    margin: var(--space-4) 0 var(--space-4);
    background: var(--surface-2);
  }
  .home-runs .completed {
    background: var(--ok);
  }
  .home-runs .failed {
    background: var(--fail);
  }
  .home-runs .other {
    background: var(--faint);
  }
  .home-run-legend {
    display: flex;
    gap: var(--space-4);
    flex-wrap: wrap;
    font-size: var(--text-xs);
    color: var(--muted);
    margin-bottom: var(--space-3);
  }
  .home-run-legend span {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .home-run-legend i {
    width: 8px;
    height: 8px;
    border-radius: var(--radius-xs);
  }
  .home-no-runs {
    color: var(--muted);
    font-size: var(--text-s);
    padding: var(--space-5) 0;
    max-width: 46ch;
  }
  .home-empty {
    padding: var(--space-5) 0;
  }
  .home-empty > :global(svg) {
    color: var(--muted);
    margin-bottom: var(--space-3);
  }
  .home-empty p {
    font-size: var(--text-s);
    color: var(--muted);
    margin: var(--space-2) 0 var(--space-4);
    max-width: 48ch;
  }
  .home-empty a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 32px;
    font-size: var(--text-s);
  }
  .home-coverage {
    padding-top: var(--space-4);
    border-top: 1px solid var(--border);
    margin-top: var(--space-4);
    font-size: var(--text-s);
  }
  .home-coverage p {
    color: var(--muted);
    margin-top: var(--space-1);
  }
  .home-coverage button {
    margin-top: var(--space-2);
  }
  @media (width < 64rem) {
    .home-concerns li {
      grid-template-columns: 32px minmax(0, 1fr);
    }
    .home-concerns .home-detail-link {
      grid-column: 2;
      justify-self: start;
    }
    .home-columns {
      grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr);
      gap: var(--space-5);
    }
  }
  @media (width < 48rem) {
    .home-columns,
    .home-bottom {
      grid-template-columns: 1fr;
      gap: var(--space-6);
    }
    .home-attention {
      padding: var(--space-4);
    }
    .home-review {
      padding: var(--space-5) 0 0;
      border-left: 0;
      border-top: 1px solid var(--border);
    }
    .home-bottom {
      margin-top: var(--space-6);
    }
    .home-section-title {
      gap: var(--space-2);
    }
  }
</style>
