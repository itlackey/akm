<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";

  let {
    id,
    number,
    title,
    status = "",
    attention = false,
    done = false,
    busy = false,
    open = $bindable(),
    children,
  }: {
    /** The section's id. The button that opens it is `#<id>-title button`. */
    id: string;
    number: number;
    title: string;
    /** What is true of the step now, in a few words; empty while it is simply not done. */
    status?: string;
    /** `status` is something the person has to do before the step works. */
    attention?: boolean;
    done?: boolean;
    busy?: boolean;
    /** The id of the one step that is open. */
    open: string;
    children: Snippet;
  } = $props();

  const isOpen = $derived(open === id);
</script>

<section {id} class:open={isOpen} aria-labelledby="{id}-title" aria-busy={busy}>
  <span class="marker" class:done aria-hidden="true"
    >{#if done}<Icon name="check" />{:else}{number}{/if}</span
  >
  <div class="head">
    <h2 id="{id}-title">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls="{id}-body"
        aria-describedby={status ? `${id}-status` : undefined}
        onclick={() => (open = isOpen ? "" : id)}>{title}</button
      >
    </h2>
    {#if status}<span
        id="{id}-status"
        class={attention ? "badge" : "muted small"}
        data-tone={attention ? "warn" : undefined}>{status}</span
      >{/if}
    <span class="turn" aria-hidden="true"><Icon name="chevron-down" /></span>
  </div>
  <!-- Closed is hidden, so what was typed and ticked is still there when the step opens again. -->
  <div id="{id}-body" class="body" hidden={!isOpen}>{@render children()}</div>
</section>

<style>
  section {
    display: grid;
    grid-template-columns: 2rem minmax(0, 1fr);
    column-gap: var(--space-3);
    margin: 0;
    padding-block: var(--space-4);
    border-block-start: 1px solid var(--border);
  }
  section:first-of-type {
    border-block-start: 0;
    padding-block-start: 0;
  }
  section:last-of-type {
    border-block-end: 1px solid var(--border);
  }
  .marker {
    display: grid;
    align-self: center;
    place-items: center;
    inline-size: 2rem;
    block-size: 2rem;
    border: 1px solid var(--border-strong);
    border-radius: 50%;
    color: var(--muted);
    font-size: var(--text-s);
    font-weight: var(--weight-medium);
  }
  .open .marker {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .marker.done {
    border-color: var(--ok-bg);
    background: var(--ok-bg);
    color: var(--ok);
  }
  .head {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-3);
    min-block-size: 2rem;
    padding-inline-end: var(--space-5);
  }
  h2 {
    margin: 0;
  }
  /* The heading is the button, and the whole line answers. */
  h2 button {
    min-block-size: 0;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: start;
  }
  h2 button::after {
    position: absolute;
    inset: 0;
    content: "";
  }
  @media (hover: hover) {
    .head:hover h2 {
      color: var(--link);
    }
  }
  .turn {
    position: absolute;
    inset-inline-end: 0;
    display: inline-flex;
    color: var(--muted);
  }
  .open .turn {
    rotate: 180deg;
  }
  .body {
    grid-column: 2;
    padding-block: var(--space-3) var(--space-4);
  }
  .body[hidden] {
    display: none;
  }
  .body :global(p) {
    max-inline-size: 68ch;
  }
  .body :global(code) {
    overflow-wrap: anywhere;
  }
  @media (width < 48rem) {
    .head {
      min-block-size: var(--control-height);
    }
    .body {
      grid-column: 1 / -1;
      padding-block-start: var(--space-4);
    }
  }
</style>
