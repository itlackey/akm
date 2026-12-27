<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // The frame of Activity: its title, its tabs and Refresh. Each tab is a component that reads its own data.
  import { tick } from "svelte";
  import ActivityHealth from "./ActivityHealth.svelte";
  import ActivityHistory from "./ActivityHistory.svelte";
  import ActivityInsights from "./ActivityInsights.svelte";
  import ActivityReplay from "./ActivityReplay.svelte";
  import ActivityRuns from "./ActivityRuns.svelte";
  import { appHref } from "./client";
  import Icon from "./Icon.svelte";
  import PageHeader from "./ui/PageHeader.svelte";

  let { view, query }: { view: string; query: URLSearchParams } = $props();
  const tabs = [
    { view: "health", name: "Health" },
    { view: "runs", name: "Runs" },
    { view: "insights", name: "Insights" },
    { view: "replay", name: "Replay" },
    { view: "history", name: "Source history" },
  ];
  const current = $derived(tabs.find((tab) => tab.view === view)?.name ?? "Health");
  const Tab = $derived(
    {
      health: ActivityHealth,
      runs: ActivityRuns,
      insights: ActivityInsights,
      replay: ActivityReplay,
      history: ActivityHistory,
    }[view],
  );
  let tab = $state<{ load: () => Promise<void> }>(),
    button = $state<HTMLButtonElement>(),
    refreshing = $state(false),
    updated = $state(""),
    said = $state("");
  $effect.pre(() => {
    void view;
    updated = said = "";
  });
  const loaded = () => {
    updated = new Date().toLocaleTimeString(undefined, { timeStyle: "short" });
  };

  /** Reads the tab on screen again and leaves it there. Refresh is disabled meanwhile, which drops focus: it has it again after. */
  async function refresh() {
    refreshing = true;
    said = `Refreshing ${current.toLowerCase()}…`;
    await tab?.load();
    refreshing = false;
    said = `${current} refreshed.`;
    await tick();
    if (document.activeElement === document.body) button?.focus();
  }
</script>

<PageHeader
  title="Activity"
  tabs={tabs.map((one) => ({ name: one.name, href: appHref(`/activity/${one.view}`) }))}
  {current}
>
  {#snippet actions()}
    {#if Tab}{#if updated}<span class="updated muted">Updated {updated}</span>{/if}<button
        class="btn-quiet"
        bind:this={button}
        onclick={refresh}
        disabled={refreshing}><Icon name="refresh" /> <span class="sr-only-phone">Refresh</span></button
      ><span id="activity-status" role="status" class="sr-only">{said}</span>{/if}
  {/snippet}
</PageHeader>
{#if Tab}{#key view}<Tab {query} onload={loaded} bind:this={tab} />{/key}{/if}

<style>
  @media (width < 48rem) {
    .updated {
      display: none;
    }
  }
</style>
