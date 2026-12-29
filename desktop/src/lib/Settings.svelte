<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { appHref } from "./client";
  import Connections from "./Connections.svelte";
  import Icon from "./Icon.svelte";
  import SettingsBundles from "./SettingsBundles.svelte";
  import SettingsConfiguration from "./SettingsConfiguration.svelte";
  import Software from "./Software.svelte";
  import { sectionHead } from "./page-title";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import type { SettingsBundleResponse, SettingsConfig } from "./settings-presenter";
  import { known, reread } from "./state/answers";
  import { refreshBundles, workspace } from "./state/workspace.svelte";

  let { route = "bundles", query = new URLSearchParams() }: { route?: string; query?: URLSearchParams } = $props();

  let config = $state<SettingsConfig | null>(null),
    listing = $state<SettingsBundleResponse | null>(null),
    configured = $state(false),
    noConnection = $state(false),
    error = $state<unknown>(null),
    generation = 0;
  const section = $derived(sectionHead("settings", `/settings/${route}`));
  const head = $derived({
    ...section,
    tabs: section.tabs?.map((tab) => ({
      ...tab,
      mark: tab.name === "Configuration" && workspace.guard.configuration ? "unsaved changes" : undefined,
    })),
  });

  async function load() {
    const mine = ++generation;
    error = null;
    try {
      const [nextConfig, nextListing] = await Promise.all([known("/config"), known("/bundles")]);
      if (mine !== generation) return;
      config = nextConfig;
      listing = nextListing;
    } catch (cause) {
      if (mine === generation) error = cause;
    }
  }
  reread(load);
  /** After a change here: the lists the rest of the app shows, then this page. */
  async function reload() {
    await refreshBundles();
    await load();
  }
  // Each section opens on what akm has now: another section, an agent or a terminal may have changed it.
  $effect(() => {
    if (route === "bundles" || route === "config") untrack(() => void load());
  });
  // Once opened, Configuration stays while another section is open, so what was typed in it is still there.
  $effect.pre(() => {
    if (route === "config") configured = true;
  });
  onDestroy(() => {
    generation++;
  });
</script>

<PageHeader {...head}>
  {#snippet actions()}
    {#if query.has("add") || query.has("edit")}<!-- The form has its own button. -->{:else if route === "bundles" && listing?.bundles.length}<a
        class="btn"
        href={appHref("/settings/bundles?add")}><Icon name="plus" /> <span class="sr-only-phone">Add bundle</span></a
      >{:else if route === "connections" && !noConnection}<a class="btn" href={appHref("/settings/connections?add")}
        ><Icon name="plus" /> <span class="sr-only-phone">Add connection</span></a
      >{/if}
  {/snippet}
</PageHeader>
<div>
  {#if route === "software"}<Software />{:else if route === "connections"}<Connections
      {query}
      bind:none={noConnection}
    />{:else}
    {#if error}<ErrorBlock title="Settings could not load" {error} retry={load} />{/if}
    {#if !config || !listing}{#if !error}<Loading label="Loading settings…" rows={8} />{/if}
    {:else if route === "bundles"}<SettingsBundles {listing} {query} {reload} />{/if}
  {/if}
  {#if config && listing && configured}<div hidden={route !== "config"}>
      <SettingsConfiguration {config} {listing} {query} {reload} />
    </div>{/if}
</div>
