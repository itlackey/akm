<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // The frame of Activity: its title, its tabs and Refresh. Each tab is a page with a `load` of its own.
  import { tick, type Snippet } from "svelte";
  import { page } from "$app/state";
  import type { Shown } from "../../../lib/answers.svelte";
  import { appPath } from "../../../lib/client";
  import Icon from "../../../lib/Icon.svelte";
  import { sectionHead } from "../../../lib/page-title";
  import PageHeader from "../../../lib/ui/PageHeader.svelte";

  let { children }: { children: Snippet } = $props();
  const head = $derived(sectionHead("activity", appPath(page.url.pathname)));
  const current = $derived(head.current ?? "");
  /** What the open tab shows: its `load` returns nothing else. */
  const answers = $derived(Object.values(page.data as Record<string, Shown>));
  const readAt = $derived(answers.reduce((last, { readAt }) => Math.max(last, readAt?.getTime() ?? 0), 0));
  let button = $state<HTMLButtonElement>(),
    refreshing = $state(false),
    said = $derived.by(() => (void current, ""));

  /** Reads the tab on screen again and leaves it there. Refresh is disabled meanwhile, which drops focus: it has it again after. */
  async function refresh() {
    refreshing = true;
    said = `Refreshing ${current.toLowerCase()}…`;
    await Promise.all(answers.map((answer) => answer.refresh()));
    refreshing = false;
    said = answers.some((answer) => answer.error) ? "" : `${current} refreshed.`;
    await tick();
    if (document.activeElement === document.body) button?.focus();
  }
</script>

<PageHeader {...head}>
  {#snippet actions()}
    {#if readAt}<span class="updated muted"
        >Updated {new Date(readAt).toLocaleTimeString(undefined, { timeStyle: "short" })}</span
      >{/if}<button class="btn-quiet" bind:this={button} onclick={refresh} disabled={refreshing}
      ><Icon name="refresh" /> <span class="sr-only-phone">Refresh</span></button
    ><span id="activity-status" role="status" class="sr-only">{said}</span>
  {/snippet}
</PageHeader>
{@render children()}

<style>
  @media (width < 48rem) {
    .updated {
      display: none;
    }
  }
</style>
