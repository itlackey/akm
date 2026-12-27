<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "./client";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import SetupAgents from "./SetupAgents.svelte";
  import SetupLibrary from "./SetupLibrary.svelte";
  import SetupTryIt from "./SetupTryIt.svelte";
  import { agentCards, type Detected } from "./setup-model";
  import { refreshBundles } from "./state/workspace.svelte";
  import { software, watchSoftware } from "./state/software.svelte";

  let detected = $state<Detected | null>(null);
  let error = $state<unknown>(null);

  const cards = $derived(software.data && detected ? agentCards(software.data.host, detected) : []);
  const connected = $derived(cards.filter((card) => card.state === "connected"));

  async function look() {
    error = null;
    try {
      [detected] = await Promise.all([api("/setup/detect"), refreshBundles()]);
    } catch (cause) {
      error = cause;
    }
  }
  onMount(() => {
    const stop = watchSoftware();
    void look();
    return stop;
  });
</script>

<div class="setup">
  <PageHeader title="Set up akm">Make your library, connect your agents and try a search.</PageHeader>
  {#if error}<ErrorBlock
      title="Setup could not look at this computer"
      {error}
      retry={look}
    />{:else if !detected}<Loading label="Looking at this computer…" rows={8} />{:else}
    <SetupLibrary stashDir={detected.stashDir} />
    <SetupAgents
      {cards}
      {detected}
      engine={software.data?.engine}
      onconfigured={(next: Detected) => (detected = next)}
    />
    <SetupTryIt {connected} />
  {/if}
</div>

<style>
  .setup {
    max-width: var(--reading-max);
  }
</style>
