<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    text,
    children,
  }: {
    /** One sentence: what is not there, or why. */
    text: string;
    /** The one action that fills it. */
    children?: Snippet;
  } = $props();
</script>

<div class="empty">
  <p>{text}</p>
  {@render children?.()}
</div>

<style>
  .empty {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-4);
    /* As high as the action beside it, so its words stand where the first line of the content would. */
    min-block-size: var(--control-height);
    margin-block-end: var(--space-4);
    color: var(--muted);
  }
  p {
    margin: 0;
  }
</style>
