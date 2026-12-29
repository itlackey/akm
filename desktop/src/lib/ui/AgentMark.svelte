<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import Icon from "../Icon.svelte";
  import { agentLabel } from "../format";

  let {
    agent,
    name = agentLabel(agent),
    size = 16,
  }: {
    /** akm's id: claude, codex, opencode, opencode-sdk. */
    agent: string;
    /** In place of the agent's own name; "" where the name is already beside it. */
    name?: string;
    size?: number;
  } = $props();

  // One-colour marks from Simple Icons (CC0), in the text colour. An agent it has no mark for gets the terminal icon.
  const marks: Record<string, string> = {
    claude:
      "M21 10.5h3v3h-3v3h-1.5v3H18v-3h-1.5v3H15v-3H9v3H7.5v-3H6v3H4.5v-3H3v-3H0v-3h3v-6h18Zm-15 0h1.5v-3H6Zm10.5 0H18v-3h-1.5z",
    opencode: "M22 24H2V0h20zM17 4.8H7v14.4h10z",
  };
  const mark = $derived(marks[agent.split("-")[0] ?? ""]);
</script>

<span class="agent"
  >{#if mark}<svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"
      ><path d={mark} /></svg
    >{:else}<Icon name="terminal" {size} />{/if}{name}</span
>

<style>
  .agent {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }
  svg {
    flex: none;
  }
</style>
