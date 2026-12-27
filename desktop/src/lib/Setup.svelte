<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { api } from "./client";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import SetupAgents from "./SetupAgents.svelte";
  import SetupLibrary from "./SetupLibrary.svelte";
  import SetupTryIt from "./SetupTryIt.svelte";
  import { agentCards, type Detected } from "./setup-model";
  import { refreshBundles, workspace } from "./state/workspace.svelte";
  import { software, watchSoftware } from "./state/software.svelte";

  let detected = $state<Detected | null>(null);
  let error = $state<unknown>(null);
  /** The id of the open step. Setup is derived, not remembered: it opens on the first step this computer still needs. */
  let open = $state("");

  const cards = $derived(software.data && detected ? agentCards(software.data.host, detected) : []);
  const connected = $derived(cards.filter((card) => card.state === "connected"));

  async function look() {
    error = null;
    try {
      const [found] = await Promise.all([api("/setup/detect"), refreshBundles()]);
      open ||= workspace.unconfigured ? "setup-library" : "setup-agents";
      detected = found;
    } catch (cause) {
      error = cause;
    }
  }
  /** On to the next step, with the keyboard focus. */
  async function next(step: string) {
    open = step;
    await tick();
    document.querySelector<HTMLElement>(`#${step}-title button`)?.focus();
  }
  onMount(() => {
    const stop = watchSoftware();
    void look();
    return stop;
  });
</script>

<div class="setup">
  <PageHeader title="Set up akm">You can run this again at any time.</PageHeader>
  {#if error}<ErrorBlock
      title="Setup could not look at this computer"
      {error}
      retry={look}
    />{:else if !detected}<Loading label="Looking at this computer…" rows={8} />{:else}
    <SetupLibrary stashDir={detected.stashDir} bind:open ondone={() => next("setup-agents")} />
    <SetupAgents
      {cards}
      {detected}
      engine={software.data?.engine}
      bind:open
      onconfigured={(next: Detected) => (detected = next)}
      ondone={() => next("setup-try")}
    />
    <SetupTryIt {connected} bind:open />
  {/if}
</div>

<style>
  .setup {
    max-inline-size: var(--reading-max);
  }
</style>
