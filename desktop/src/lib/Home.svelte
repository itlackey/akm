<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { api, apiState, appHref, title } from "./client";
  import BackupsPrune from "./BackupsPrune.svelte";
  import Icon from "./Icon.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";
  import { rowLinks } from "./ui/row-links";
  import { plural } from "./format";
  import { homeConcerns, homeCoverage, pruneSummary } from "./home-model";
  import { conceptLocation } from "./review-model";
  import { workspace } from "./state/workspace.svelte";
  import type { ActivityOverview } from "./activity-types";
  import type { ProposalQueue } from "./types";

  /** As many of each as fit one window together. */
  const CHANGES = 5;
  const CONCERNS = 6;

  let data = $state<ActivityOverview | null>(null);
  let queue = $state<ProposalQueue | null>(null);
  let loading = $state(false);
  let refreshedAt = $state("");
  let error = $state<unknown>(null);
  let pruned = $state("");
  let shown = $state(CONCERNS);
  let generation = 0;
  let checkButton = $state<HTMLButtonElement>();

  const concerns = $derived(homeConcerns(data));
  const missing = $derived([...(queue ? [] : ["suggested changes"]), ...(error ? [] : homeCoverage(data))]);
  /** Checks that wait for someone to run them, apart from those that are off or have nothing to look at yet. */
  const notRun = $derived(
    [...(data?.health?.hardChecks ?? []), ...(data?.health?.advisories ?? [])].filter(
      (check) => check.reason === "not-probed",
    ).length,
  );
  async function load() {
    const mine = ++generation;
    loading = true;
    error = null;
    const [overview, waiting] = await Promise.allSettled([
      api("/overview", { metricsSince: "7d" }),
      apiState("/proposals", { status: "pending", limit: String(CHANGES) }),
    ]);
    if (mine !== generation) return;
    data = overview.status === "fulfilled" ? overview.value : null;
    if (overview.status === "rejected") error = overview.reason;
    queue = waiting.status === "fulfilled" ? waiting.value : null;
    workspace.pendingCount = queue?.fullCount ?? null;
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
        title="Reads akm's records again. Health also tests your connections."
        ><Icon name="refresh" />{loading ? "Checking…" : "Check health"}</button
      >
    {/snippet}
    <!-- A live region: the start and the end of a refresh are heard, not only repainted. -->
    <span role="status"
      >{#if loading}Checking…{:else if refreshedAt}Checked <Time value={refreshedAt} />{/if}</span
    >
  </PageHeader>

  <!-- Once loaded, the page stays on screen while it refreshes, so the page does not blank and focus is kept. -->
  {#if !refreshedAt}<Loading label="Loading…" rows={8} />{:else}
    {#if queue?.fullCount}
      <section aria-labelledby="home-review-title">
        <div class="home-section-title">
          <h2 id="home-review-title">{plural(queue.fullCount, "suggested change")} to review</h2>
          <a class="btn" href={appHref("/review")}>Review changes</a>
        </div>
        <ul class="home-changes" {@attach rowLinks}>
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
    <section class="home-attention" aria-labelledby={concerns.length ? "home-attention-title" : undefined}>
      {#if concerns.length}
        <div class="home-section-title">
          <h2 id="home-attention-title">Needs attention</h2>
          <span class="home-count num"
            >{concerns.length}<span class="sr-only"
              >{" "}{concerns.length === 1 ? "item needs" : "items need"} attention</span
            ></span
          >
        </div>
      {/if}
      {#if error}<ErrorBlock title="akm's health could not load" {error} {retry} />{/if}
      {#if missing.length}<Notice tone="warn" title="Some of this page could not load">
          <p>Missing: {missing.join(", ")}.</p>
          {#if !error}<button class="btn-secondary" aria-disabled={loading} onclick={retry}>Try again</button>{/if}
        </Notice>{/if}
      {#if pruned}<p class="home-pruned muted small" role="status">Deleted {pruned}.</p>{/if}
      {#if concerns.length}
        <ul class="home-concerns" {@attach rowLinks}>
          {#each concerns.slice(0, shown) as item (item.key)}<li>
              <span role="img" class={item.tone} aria-label={item.tone === "fail" ? "Failure" : "Warning"}
                ><Icon name={item.tone === "fail" ? "alert" : "warning"} size={20} /></span
              >
              <div>
                <h3>{item.title}</h3>
                {#if item.detail}<p>{item.detail}</p>{/if}
                {#if item.key === "data-dir-usage"}<BackupsPrune
                    onDone={(result) => {
                      pruned = pruneSummary(result);
                      void load();
                    }}
                  />{/if}
              </div>
              <a href={appHref(item.href)} aria-label={`${item.action}: ${item.title}`}
                ><span class="home-action">{item.action}</span><Icon name="chevron-right" /></a
              >
            </li>{/each}
        </ul>
        {#if concerns.length > CONCERNS}<ShowMore bind:shown total={concerns.length} step={CONCERNS} one="item" />{/if}
      {:else if !error && !missing.length}
        <p class="home-clear">
          Nothing needs attention.
          {#if notRun}<span class="muted"
              >{plural(notRun, "check has", "checks have")} not run yet.
              <a href={appHref("/activity/health")}>Run all checks</a></span
            >{/if}
        </p>
      {/if}
    </section>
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
  .home-count {
    color: var(--muted);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    border-block-start: 1px solid var(--border);
  }
  li {
    border-block-end: 1px solid var(--border);
  }
  .home-changes li {
    display: grid;
    grid-template-columns: minmax(0, 3fr) minmax(0, 2fr) 8rem;
    align-items: center;
    gap: var(--space-1) var(--space-4);
    min-block-size: 44px;
    padding-block: var(--space-2);
  }
  .home-changes a {
    font-size: var(--text-m);
    font-weight: var(--weight-medium);
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .home-changes a::first-letter {
    text-transform: uppercase;
  }
  .home-where,
  .home-changes :global(time) {
    color: var(--muted);
    font-size: var(--text-s);
    overflow-wrap: anywhere;
  }
  .home-changes :global(time) {
    text-align: end;
  }
  .home-concerns li {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto;
    gap: var(--space-3);
    align-items: start;
    padding-block: var(--space-3);
  }
  .home-concerns h3 {
    font-size: var(--text-m);
    font-weight: var(--weight-medium);
    line-height: var(--leading);
  }
  .home-concerns p {
    color: var(--muted);
    font-size: var(--text-s);
    overflow-wrap: anywhere;
  }
  .home-concerns [role="img"] {
    display: flex;
    margin-block-start: 2px;
  }
  .fail {
    color: var(--fail);
  }
  .warn {
    color: var(--warn);
  }
  .home-concerns li > a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    text-decoration: none;
  }
  .home-pruned {
    margin-block-end: var(--space-3);
  }
  @media (max-width: 48rem) {
    .home-changes li {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .home-changes a {
      grid-column: 1 / -1;
    }
    /* The row opens it, so the arrow is enough. */
    .home-action {
      display: none;
    }
    .home-concerns li > a {
      align-self: center;
      justify-content: center;
      min-block-size: 44px;
      min-inline-size: 44px;
      margin: -8px -12px -8px 0;
    }
  }
</style>
