<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { exactDate, shortDate } from "../format";

  let {
    value,
    missing = "Not recorded",
  }: {
    /** An ISO time, as akm records it. */
    value: string | null | undefined;
    /** What to say without a usable one. */
    missing?: string;
  } = $props();

  const exact = $derived(exactDate(value));
</script>

{#if exact}<time datetime={value} title={exact}>{shortDate(value)}</time>{:else}{missing}{/if}

<style>
  time {
    white-space: nowrap;
  }
</style>
