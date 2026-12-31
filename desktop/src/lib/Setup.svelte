<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { Answer } from "./answers.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Unread from "./ui/Unread.svelte";
  import SetupAgents from "./SetupAgents.svelte";
  import SetupLibrary from "./SetupLibrary.svelte";
  import SetupTryIt from "./SetupTryIt.svelte";
  import { agentCards, type Detected } from "./setup-model";
  import { workspace } from "./state/workspace.svelte";
  import { followSoftware, type SoftwareSnapshot } from "./state/software.svelte";

  let { detected: found, software }: { detected: Answer<Detected>; software: Answer<SoftwareSnapshot> } = $props();
  const detected = $derived(found.current);
  /** The id of the open step: at first the one this computer still needs. Finishing a step opens the next. */
  let open = $state(untrack(() => (workspace.unconfigured ? "setup-library" : "setup-agents")));

  const cards = $derived(software.current && detected ? agentCards(software.current.host, detected) : []);
  const connected = $derived(cards.filter((card) => card.state === "connected"));

  /** On to the next step, with the keyboard focus. */
  async function next(step: string) {
    open = step;
    await tick();
    document.querySelector<HTMLElement>(`#${step}-title button`)?.focus();
  }
  followSoftware();
</script>

<PageHeader title="Set up akm" />
<div class="setup">
  {#if detected && found.error}<ErrorBlock
      title="Setup could not look at this computer"
      error={found.error}
      retry={() => found.refresh()}
    />{/if}
  {#if !detected}<Unread
      answer={found}
      title="Setup could not look at this computer"
      label="Looking at this computer…"
      rows={8}
    />{:else}
    <SetupLibrary stashDir={detected.stashDir} bind:open ondone={() => next("setup-agents")} />
    <SetupAgents
      {cards}
      {detected}
      {software}
      bind:open
      onconfigured={(next: Detected) => (found.current = next)}
      ondone={() => next("setup-try")}
    />
    <SetupTryIt {connected} bind:open />
  {/if}
</div>

<style>
  .setup {
    max-inline-size: var(--form-max);
  }
</style>
