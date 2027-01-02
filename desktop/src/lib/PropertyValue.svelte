<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { plural } from "./format";
  import { propertyName, propertySummary, refTitle, sessions } from "./property-names";
  import PropertyValue from "./PropertyValue.svelte";
  let {
    value,
    href,
  }: {
    value: unknown;
    /** The value is a ref, or a list of them: where each opens. */
    href?: ((ref: string) => string) | undefined;
  } = $props();
  const scalar = (item: unknown) => item === null || typeof item !== "object";
  const text = (item: unknown) =>
    item === null || item === undefined || item === ""
      ? "Empty"
      : typeof item === "boolean"
        ? item
          ? "Yes"
          : "No"
        : String(item);
  /** akm's record of who did something, and when: `{by, at}`, alone or the only one of a list. */
  const signed = $derived.by(() => {
    const item = Array.isArray(value) && value.length === 1 ? value[0] : value;
    return !scalar(item) && typeof item.by === "string" && Object.keys(item).every((key) => ["by", "at"].includes(key));
  });
  /** Words, as tags are, stand side by side; anything longer has a line of its own. */
  const words = $derived(
    Array.isArray(value) && value.every((item) => scalar(item) && /^[^/:]{0,24}$/.test(text(item))),
  );
</script>

{#snippet one(item: unknown)}{#if href && typeof item === "string"}<a href={href(item)} title={item}>
      {refTitle(item)}
    </a>{:else}{text(item)}{/if}{/snippet}

{#if signed}{propertySummary(value)}
{:else if sessions(value)}<span title={(value as string[]).join("\n")}>{plural(sessions(value), "agent session")}</span>
{:else if Array.isArray(value)}
  {#if !value.length}Empty
  {:else if value.every(scalar)}<ul class={["plain", words && !href ? "words" : "lines"]}>
      {#each value as item}<li title={text(item)}>{@render one(item)}</li>{/each}
    </ul>{:else}<ol class="items">
      {#each value as item}<li><PropertyValue value={item} /></li>{/each}
    </ol>{/if}
{:else if value && typeof value === "object"}
  <dl>
    {#each Object.entries(value) as [name, item]}<dt>{propertyName(name)}</dt>
      <dd><PropertyValue value={item} /></dd>{/each}
  </dl>
{:else}{@render one(value)}{/if}

<style>
  .words {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    & li {
      padding: 2px var(--space-2);
      border-radius: var(--radius-xs);
      background: var(--surface-2);
    }
  }
  .lines li {
    overflow-wrap: anywhere;
    & + li {
      margin-block-start: var(--space-1);
    }
  }
  .items {
    margin: 0;
    padding-inline-start: var(--space-4);
  }
  dl {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 2px var(--space-3);
    margin: 0;
  }
  dt {
    color: var(--muted);
  }
  dd {
    min-inline-size: 0;
    margin: 0;
  }
</style>
