<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
  import { plural } from "../format";

  let {
    shown = $bindable(),
    total,
    step = 50,
    one,
    many = `${one}s`,
  }: {
    /** How many the list draws now: `rows.slice(0, shown)`. */
    shown: number;
    total: number;
    step?: number;
    /** What is listed: "asset". */
    one: string;
    many?: string;
  } = $props();

  let count = $state<HTMLElement>();
  async function more() {
    shown = Math.min(total, shown + step);
    // With everything shown the button goes, so focus stays here and not at the top of the page.
    if (shown < total) return;
    await tick();
    count?.focus();
  }
</script>

{#if total > 0}<div class="more">
    <span bind:this={count} tabindex="-1" role="status"
      >{shown < total
        ? `Showing ${shown.toLocaleString()} of ${plural(total, one, many)}`
        : plural(total, one, many)}</span
    >{#if shown < total}<button type="button" class="btn-secondary" onclick={more}>Show more</button>{/if}
  </div>{/if}

<style>
  .more {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-4);
    padding-block: var(--space-3);
    color: var(--muted);
  }
  span:focus {
    outline: none;
  }
</style>
