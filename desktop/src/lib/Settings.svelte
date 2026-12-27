<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { api, appHref } from "./client";
  import Connections from "./Connections.svelte";
  import SettingsBundles from "./SettingsBundles.svelte";
  import SettingsConfiguration from "./SettingsConfiguration.svelte";
  import Software from "./Software.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import type { SettingsBundleResponse, SettingsConfig } from "./settings-presenter";
  import { refreshBundles, workspace } from "./state/workspace.svelte";

  let { route = "bundles", query = new URLSearchParams() }: { route?: string; query?: URLSearchParams } = $props();

  const views = [
    { route: "bundles", name: "Bundles" },
    { route: "connections", name: "Connections" },
    { route: "config", name: "Configuration" },
    { route: "software", name: "Software" },
  ];
  let config = $state<SettingsConfig | null>(null),
    listing = $state<SettingsBundleResponse | null>(null),
    configured = $state(false),
    error = $state<unknown>(null),
    generation = 0;

  async function load() {
    const mine = ++generation;
    error = null;
    try {
      const [nextConfig, nextListing] = await Promise.all([api("/config"), api("/bundles")]);
      if (mine !== generation) return;
      config = nextConfig;
      listing = nextListing;
    } catch (cause) {
      if (mine === generation) error = cause;
    }
  }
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

<PageHeader
  title="Settings"
  tabs={views.map((view) => ({
    name: view.name,
    href: appHref(`/settings/${view.route}`),
    mark: view.route === "config" && workspace.guard.configuration ? "unsaved changes" : undefined,
  }))}
  current={views.find((view) => view.route === route)?.name}
/>
<div class="section">
  {#if route === "software"}<Software />{:else if route === "connections"}<Connections {query} />{:else}
    {#if error}<ErrorBlock title="Settings could not load" {error} retry={load} />{/if}
    {#if !config || !listing}{#if !error}<Loading label="Loading settings…" rows={8} />{/if}
    {:else if route === "bundles"}<SettingsBundles {listing} {query} {reload} />{/if}
  {/if}
  {#if config && listing && configured}<div hidden={route !== "config"}>
      <SettingsConfiguration {config} {listing} {query} {reload} />
    </div>{/if}
</div>

<style>
  /* One width for the four sections. */
  .section {
    max-inline-size: var(--reading-max);
  }
</style>
