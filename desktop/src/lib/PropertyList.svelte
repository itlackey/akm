<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<!-- The items of a list property: each is a chip that can be changed or taken out, and a field adds the next one. -->
<script lang="ts">
  import { tick } from "svelte";
  import Icon from "./Icon.svelte";
  import { refTitle } from "./property-names";
  let {
    id,
    name,
    items,
    refs = false,
    describedby,
    onchange,
  }: {
    /** Of the field that adds an item, for the property's label. */
    id: string;
    name: string;
    items: string[];
    /** The items are refs of assets, shown by name. */
    refs?: boolean;
    describedby?: string | undefined;
    onchange: (items: string[]) => void;
  } = $props();
  let list = $state<HTMLElement>(),
    adding = $state(""),
    /** The item whose words are being changed. */
    changing = $state(-1);
  const field = () => list?.querySelector<HTMLInputElement>(".add");

  /** What was typed becomes an item; a comma separates several. */
  function add() {
    const typed = adding
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item && !items.includes(item));
    adding = "";
    if (typed.length) onchange([...items, ...typed]);
  }
  function addKey(event: KeyboardEvent) {
    if ((event.key === "Enter" || event.key === ",") && adding.trim()) {
      event.preventDefault();
      add();
    } else if (event.key === "Backspace" && !adding && items.length) {
      event.preventDefault();
      onchange(items.slice(0, -1));
    }
  }
  function remove(at: number) {
    onchange(items.toSpliced(at, 1));
    field()?.focus();
  }
  async function change(at: number) {
    changing = at;
    await tick();
    list?.querySelector<HTMLInputElement>(".change")?.select();
  }
  function changed(at: number, value: string) {
    if (changing !== at) return;
    changing = -1;
    const next = value.trim();
    if (next !== items[at]) onchange(next ? items.with(at, next) : items.toSpliced(at, 1));
  }
  function changeKey(event: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    if (event.key === "Escape") changing = -1;
    else if (event.key === "Enter") changed(changing, event.currentTarget.value);
    else return;
    event.preventDefault();
    field()?.focus();
  }
</script>

<ul class="plain" bind:this={list} aria-label="{name} in use">
  {#each items as item, at (at)}<li class={["chip", { open: changing === at }]}>
      {#if changing === at}<input
          class="change"
          aria-label="Change {item}"
          value={item}
          autocomplete="off"
          onkeydown={changeKey}
          onblur={(event) => changed(at, event.currentTarget.value)}
        />{:else}<button type="button" class="words" title={item} aria-label="Change {item}" onclick={() => change(at)}>
          {refs ? refTitle(item) : item}
        </button><button type="button" class="out" aria-label="Remove {item}" title="Remove" onclick={() => remove(at)}>
          <Icon name="close" size={12} />
        </button>{/if}
    </li>{/each}
  <li class="next">
    <input
      class="add"
      {id}
      autocomplete="off"
      placeholder="Add…"
      aria-describedby={describedby}
      bind:value={adding}
      onkeydown={addKey}
      onblur={add}
    />
  </li>
</ul>

<style>
  /* It looks and lights up as one field, with the chips inside. */
  ul {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    min-inline-size: 0;
    min-block-size: var(--control-height-small);
    padding: 2px;
    border: 1px solid var(--field-border, var(--border-strong));
    border-radius: var(--radius-small);
    background: var(--surface);
    &:focus-within {
      border-color: var(--link);
      box-shadow: var(--focus-halo);
    }
  }
  .chip {
    display: flex;
    max-inline-size: 100%;
    min-inline-size: 0;
    border-radius: var(--radius-xs);
    background: var(--surface-2);
    &.open {
      flex: 1 0 100%;
    }
  }
  button {
    min-block-size: 0;
    padding: 2px var(--space-2);
    border: 0;
    background: none;
    color: var(--text);
    font-weight: normal;
    line-height: var(--leading);
  }
  .words {
    display: block;
    min-inline-size: 0;
    padding-inline-end: 0;
    overflow-wrap: anywhere;
    text-align: start;
  }
  .out {
    flex: none;
    padding-inline: var(--space-2);
    color: var(--muted);
    &:hover {
      color: var(--text);
    }
  }
  .next {
    flex: 1 1 6rem;
  }
  input {
    inline-size: 100%;
    min-block-size: 0;
    padding: 2px var(--space-2);
    border: 0;
    background: none;
    line-height: var(--leading);
    &:focus-visible {
      box-shadow: none;
    }
  }
  /* As high as a finger needs. */
  @media (width < 48rem) {
    button,
    input {
      min-block-size: 2.25rem;
    }
  }
</style>
