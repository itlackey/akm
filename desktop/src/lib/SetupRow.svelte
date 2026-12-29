<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    id,
    name,
    note = "",
    describedby,
    children,
  }: {
    id: string;
    name: Snippet;
    /** One muted line under the name, such as a version. */
    note?: string;
    describedby?: string | undefined;
    children: Snippet;
  } = $props();
</script>

<!-- A named group: each control in it says what it acts on, and a hint is the description of its control. -->
<div class="row" role="group" aria-labelledby="{id}-name" aria-describedby={describedby}>
  <div>
    <h3 id="{id}-name">{@render name()}</h3>
    {#if note}<span class="muted small">{note}</span>{/if}
  </div>
  <div class="choices">{@render children()}</div>
</div>

<style>
  .row {
    display: grid;
    grid-template-columns: 12rem minmax(0, 1fr);
    gap: var(--space-2) var(--space-5);
    padding-block: var(--space-3);
    border-block-start: 1px solid var(--border);
  }
  h3 {
    margin: 0;
    font-size: var(--text-s);
    line-height: var(--target-min);
  }
  .choices {
    display: grid;
    gap: var(--space-2);
    min-inline-size: 0;
  }
  .choices > :global(*),
  .choices :global(.check-hint) {
    margin-block: 0;
  }
  @media (width < 48rem) {
    .row {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
