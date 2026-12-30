<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // What stands where an answer has nothing to show yet: the reason, with Try again, or the place it will take.
  import type { Shown } from "../answers.svelte";
  import ErrorBlock from "./ErrorBlock.svelte";
  import Loading from "./Loading.svelte";

  let {
    answer,
    title,
    label,
    rows = 4,
  }: {
    answer: Shown;
    /** What did not work: "Runs could not load". */
    title: string;
    /** Said to a screen reader meanwhile: "Loading runs…". */
    label: string;
    /** About how many rows the content will take, so what follows does not jump. */
    rows?: number;
  } = $props();
</script>

{#if answer.error}<ErrorBlock {title} error={answer.error} retry={() => answer.refresh()} />{:else}<Loading
    {label}
    {rows}
  />{/if}
