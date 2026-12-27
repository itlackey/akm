<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  let {
    label = "Loading…",
    rows = 4,
  }: {
    /** Said to a screen reader: "Loading runs…". */
    label?: string;
    /** About how many rows the content will take, so what follows does not jump. */
    rows?: number;
  } = $props();
</script>

<!-- The space is taken at once; the outline is drawn only for a wait that is long enough to notice. -->
<div class="loading" role="status">
  <span class="sr-only">{label}</span>
  {#each { length: rows }, row (row)}<span class="row" aria-hidden="true"></span>{/each}
</div>

<style>
  .loading {
    display: grid;
    gap: var(--space-3);
    max-inline-size: var(--reading-max);
    padding-block-end: var(--space-2);
  }
  .row {
    block-size: var(--space-5);
    border-radius: var(--radius-xs);
    background: var(--surface-2);
    opacity: 0;
    animation: appear 200ms 300ms forwards;
  }
  .row:nth-of-type(3n + 1) {
    inline-size: 85%;
  }
  .row:nth-of-type(4n) {
    inline-size: 60%;
  }
  @keyframes appear {
    to {
      opacity: 1;
    }
  }
</style>
