<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { plural } from "./format";
  import { proposalHref } from "./review-model";

  let {
    filtered,
    remaining,
    reviewed,
    heading = $bindable(),
  }: {
    /** A source, age, week or outcome filter is active. */
    filtered: boolean;
    /** Waiting changes outside the filters (all of them when none is active). */
    remaining: number;
    reviewed: number;
    heading?: HTMLHeadingElement;
  } = $props();
  const recent = proposalHref("", new URLSearchParams({ status: "recent" }));
  const all = proposalHref("", new URLSearchParams({ status: "pending" }));
</script>

<div class="finished" data-finished>
  {#if filtered && remaining > 0}
    <h2 bind:this={heading} tabindex="-1">Nothing left here</h2>
    <p>{plural(remaining, "suggested change")} waiting outside these filters.</p>
    <div class="btn-row">
      <a class="btn" href={appHref(all)}>Show all waiting</a><a class="btn btn-secondary" href={appHref(recent)}
        >View recent decisions</a
      >
    </div>
  {:else}
    <h2 bind:this={heading} tabindex="-1">All caught up</h2>
    <p>
      Nothing is waiting for review.{#if !filtered && reviewed > 0}{" "}You reviewed {plural(reviewed, "change")} just now.{/if}
    </p>
    <div class="btn-row">
      {#if filtered}<a class="btn btn-secondary" href={appHref(all)}>Clear filters</a>{/if}<a
        class="btn btn-secondary"
        href={appHref(recent)}>View recent decisions</a
      >
    </div>
  {/if}
</div>

<style>
  .finished {
    padding-block: var(--space-5);
  }
</style>
