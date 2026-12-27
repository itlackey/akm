<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import Attention from "./Attention.svelte";
  import { apiState, appHref, title } from "./client";
  import Icon from "./Icon.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";
  import { rowLinks } from "./ui/row-links";
  import { plural } from "./format";
  import { healthProblems, notRun } from "./health-model";
  import { conceptLocation } from "./review-model";
  import type { RunRow } from "./run-model";
  import { readHealth } from "./state/health.svelte";
  import { readRuns } from "./state/runs.svelte";
  import { workspace } from "./state/workspace.svelte";
  import type { ActivityHealth } from "./activity-types";
  import type { ProposalQueue } from "./types";

  /** As many of each as fit one window together. */
  const CHANGES = 5;
  const CONCERNS = 6;

  let health = $state.raw<ActivityHealth | null>(null);
  let runs = $state.raw<RunRow[] | null>(null);
  let queue = $state<ProposalQueue | null>(null);
  let loading = $state(false);
  let loaded = $state(false);
  /** When the checks were last read; "" when they could not be. */
  let checkedAt = $state("");
  let error = $state<unknown>(null);
  let generation = 0;
  let checkButton = $state<HTMLButtonElement>();

  const problems = $derived(healthProblems(health, runs));
  /** What of the page could not be read. While anything is here, Home does not say that all is well. */
  const missing = $derived([...(queue ? [] : ["suggested changes"]), ...(runs ? [] : ["runs"])]);
  const waiting = $derived(notRun(health));
  async function load() {
    const mine = ++generation;
    loading = true;
    error = null;
    const [checks, recent, changes] = await Promise.allSettled([
      readHealth(),
      readRuns("7d"),
      apiState("/proposals", { status: "pending", limit: String(CHANGES) }),
    ]);
    if (mine !== generation) return;
    health = checks.status === "fulfilled" ? checks.value : null;
    if (checks.status === "rejected") error = checks.reason;
    runs = recent.status === "fulfilled" ? recent.value.rows : null;
    queue = changes.status === "fulfilled" ? changes.value : null;
    workspace.pendingCount = queue?.fullCount ?? null;
    checkedAt = health ? new Date().toISOString() : "";
    loaded = true;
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
        title="Reads akm's records again. Health also tests your connections."
        ><Icon name="refresh" />{loading ? "Checking…" : "Check health"}</button
      >
    {/snippet}
    <!-- A live region: the start and the end of a refresh are heard, not only repainted. -->
    <span role="status"
      >{#if loading}Checking…{:else if checkedAt}Checked <Time value={checkedAt} />{/if}</span
    >
  </PageHeader>

  <!-- Once loaded, the page stays on screen while it refreshes, so the page does not blank and focus is kept. -->
  {#if !loaded}<Loading label="Loading…" rows={8} />{:else if !health && !runs && !queue}<ErrorBlock
      title="Home could not load"
      {error}
      {retry}
    />{:else}
    {#if queue?.fullCount}
      <section aria-labelledby="home-review-title">
        <div class="home-section-title">
          <h2 id="home-review-title">{plural(queue.fullCount, "suggested change")} to review</h2>
          <a class="btn" href={appHref("/review")}>Review changes</a>
        </div>
        <ul class="row-list home-changes" {@attach rowLinks}>
          {#each queue.proposals as change (change.id)}<li>
              <a href={appHref(`/review/${encodeURIComponent(change.id)}`)} title={change.ref}>{title(change)}</a>
              <span class="home-where"
                >{change.isRetire ? "Archives the asset" : conceptLocation(change.ref, change.type)}</span
              >
              <Time value={change.waitingSince} />
            </li>{/each}
        </ul>
      </section>
    {/if}
    {#if error}<ErrorBlock title={queue ? "akm's health could not load" : "Home could not load"} {error} {retry} />
    {:else if missing.length}<Notice tone="warn" title="Some of this page could not load">
        <p>Missing: {missing.join(", ")}.</p>
        <button class="btn-secondary" aria-disabled={loading} onclick={retry}>Try again</button>
      </Notice>{/if}
    {#if problems.length}<Attention {problems} limit={CONCERNS} onchange={load} />
    {:else if !error && !missing.length}
      <p class="home-clear">
        Nothing needs attention.
        {#if waiting}<span class="muted"
            >{plural(waiting, "check has", "checks have")} not run yet.
            <a href={appHref("/activity/health")}>Run all checks</a></span
          >{/if}
      </p>
    {/if}
  {/if}
</div>

<style>
  .home-page {
    max-inline-size: var(--reading-max);
  }
  .home-page :is(h2, h3, p) {
    margin: 0;
  }
  .home-page section {
    margin-block: 0 var(--space-6);
  }
  .home-section-title {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-block-size: var(--control-height);
    margin-block-end: var(--space-2);
  }
  .home-section-title .btn {
    flex: none;
    margin-inline-start: auto;
  }
  .home-changes li {
    display: grid;
    grid-template-columns: minmax(0, 3fr) minmax(0, 2fr) 8rem;
    align-items: center;
    gap: var(--space-1) var(--space-4);
  }
  .home-changes a {
    overflow-wrap: anywhere;
  }
  .home-changes a::first-letter {
    text-transform: uppercase;
  }
  .home-where,
  .home-changes :global(time) {
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .home-changes :global(time) {
    text-align: end;
  }
  @media (max-width: 48rem) {
    .home-changes li {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .home-changes a {
      grid-column: 1 / -1;
    }
  }
</style>
