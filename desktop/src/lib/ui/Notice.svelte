<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    tone = "info",
    title,
    children,
  }: {
    /** `info` explains; `warn` needs care; `ok` is a result that stays on the page. A failure is an ErrorBlock, and a saved change is a toast. */
    tone?: "info" | "ok" | "warn";
    title?: string;
    children?: Snippet;
  } = $props();
</script>

<div class="notice" class:notice-ok={tone === "ok"} class:notice-warn={tone === "warn"}>
  {#if title}<p><strong>{title}</strong></p>{/if}
  {@render children?.()}
</div>
