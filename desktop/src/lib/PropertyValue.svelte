<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { propertySummary } from "./property-names";
  import PropertyValue from "./PropertyValue.svelte";
  let { value }: { value: unknown } = $props();
  const scalar = (item: unknown) => item === null || typeof item !== "object";
  const text = (item: unknown) => (item === null || item === undefined ? "empty" : String(item));
  /** akm's record of who did something, and when: `{by, at}`, alone or the only one of a list. */
  const signed = $derived.by(() => {
    const item = Array.isArray(value) && value.length === 1 ? value[0] : value;
    return !scalar(item) && typeof item.by === "string" && Object.keys(item).every((key) => ["by", "at"].includes(key));
  });
</script>

{#if signed}{propertySummary(value)}
{:else if Array.isArray(value)}
  {#if value.every(scalar)}{value.map(text).join(", ")}{:else}<ol class="property-list">
      {#each value as item}<li><PropertyValue value={item} /></li>{/each}
    </ol>{/if}
{:else if value && typeof value === "object"}
  <dl class="property-map">
    {#each Object.entries(value) as [name, item]}<dt>{name}</dt>
      <dd><PropertyValue value={item} /></dd>{/each}
  </dl>
{:else}{text(value)}{/if}

<style>
  .property-list {
    margin: 0;
    padding-left: var(--space-4);
  }
  .property-map {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 2px var(--space-3);
    margin: 0;
  }
  .property-map dd {
    margin: 0;
  }
  .property-map dt {
    color: var(--muted);
  }
</style>
