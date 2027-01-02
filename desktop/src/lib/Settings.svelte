<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy } from "svelte";
  import type { Setting } from "./all-settings-model";
  import type { Answer } from "./answers.svelte";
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
  import type { RuleChoices } from "./projects-model";
  import type { SettingsBundleResponse, SettingsConfig } from "./settings-presenter";
  import type { Health } from "./state/health.svelte";
  import type { SoftwareSnapshot } from "./state/software.svelte";
  import { refreshBundles, workspace } from "./state/workspace.svelte";

  let {
    route,
    query,
    bundles,
    config,
    health,
    software,
    settings,
    rules,
  }: {
    route: string;
    query: URLSearchParams;
    /** The shell's bundle list. The other answers are there in the section that shows them. */
    bundles: Answer<SettingsBundleResponse>;
    config?: Answer<SettingsConfig>;
    health?: Health;
    software?: Answer<SoftwareSnapshot>;
    settings?: Answer<Setting[]>;
    rules?: Answer<RuleChoices>;
  } = $props();

  const listing = $derived(bundles.current);
  const noConnection = $derived(config?.current && !config.current.connections.length);
  /** Once opened, Configuration stays while another section is open, so what was typed in it is still there. */
  let configuration = $state.raw<Answer<SettingsConfig>>();
  $effect.pre(() => {
    if (route === "config") configuration = config;
  });
  const section = $derived(sectionHead("settings", `/settings/${route}`));
  const head = $derived({
    ...section,
    tabs: section.tabs?.map((tab) => ({
      ...tab,
      mark: tab.name === "Configuration" && workspace.guard.configuration ? "unsaved changes" : undefined,
    })),
  });

  /** After a change here: the lists the rest of the app shows, and what this page shows of it. */
  async function reload() {
    await Promise.all([refreshBundles(), config?.refresh()]);
  }
  /** Configuration was saved, and this is what it is now. The bundle list says where new content goes and how search works. */
  async function saved(now: SettingsConfig) {
    configuration?.take(now);
    await refreshBundles();
  }
</script>

<PageHeader {...head}>
  {#snippet actions()}
    {#if query.has("add") || query.has("edit")}<!-- The form has its own button. -->{:else if route === "bundles" && listing?.bundles.length}<a
        class="btn"
        href={appHref("/settings/bundles?add")}
      >
        <Icon name="plus" /> <span class="sr-only-phone">Add bundle</span>
      </a>{:else if route === "connections" && !noConnection}<a class="btn" href={appHref("/settings/connections?add")}>
        <Icon name="plus" /> <span class="sr-only-phone">Add connection</span>
      </a>{/if}
  {/snippet}
</PageHeader>
<div>
  {#if software}<Software answer={software} />{:else if health && config}<Connections
      {query}
      {config}
      {health}
    />{:else}
    {const needed = $derived(config ? [config, bundles] : [bundles])}
    {const failed = $derived(needed.find((answer) => answer.error))}
    {#if failed}<ErrorBlock title="Settings could not load" error={failed.error} retry={reload} />
    {:else if needed.some((answer) => !answer.current)}<Loading label="Loading settings…" rows={8} />{/if}
    {#if route === "bundles" && listing}<SettingsBundles {listing} {query} {reload} />{/if}
  {/if}
  {#if configuration?.current && bundles.current}<div hidden={route !== "config"}>
      <SettingsConfiguration
        config={configuration.current}
        listing={bundles.current}
        {query}
        {settings}
        {rules}
        {reload}
        {saved}
      />
    </div>{/if}
</div>
