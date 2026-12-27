<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    text,
    label = "Technical details",
    children,
  }: {
    /** What akm or the system wrote, shown as it is. */
    text?: string;
    label?: string;
    /** In place of `text`, for facts that are more than one string: ids, paths, commands. */
    children?: Snippet;
  } = $props();
</script>

<details>
  <summary>{label}</summary>
  {#if children}{@render children()}{:else}<pre class="code">{text}</pre>{/if}
</details>

<style>
  .code {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
