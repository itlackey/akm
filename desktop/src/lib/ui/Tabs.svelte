<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts" module>
  export interface Tab {
    name: string;
    /** Already passed through `appHref`. */
    href: string;
    /** A number worth seeing before opening the tab. */
    count?: number | null;
    /** Something in the tab waits, in words for a screen reader: "unsaved changes". Drawn as a dot. */
    mark?: string | undefined;
    /** Asks for the tab's answer when the tab is pointed at or focused: for one that takes longer than a page waits. */
    ahead?: () => void;
  }
</script>

<script lang="ts">
  import { number } from "../format";
  import { scrollEdges } from "./scroll-edges";

  let {
    label,
    tabs,
    current,
  }: {
    /** What the views belong to, for a screen reader: "Library views". */
    label: string;
    tabs: Tab[];
    /** The name of the open tab. */
    current: string | undefined;
  } = $props();

  let nav: HTMLElement;
  // One line at every width: the row scrolls sideways when it does not fit, with the open tab in view.
  $effect(() => {
    void current;
    const open = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (open) nav.scrollLeft = open.offsetLeft - (nav.clientWidth - open.offsetWidth) / 2;
  });
</script>

<nav class="tabs" aria-label={label} bind:this={nav} data-sveltekit-reset="false" {@attach scrollEdges}>
  {#each tabs as tab (tab.name)}<a
      href={tab.href}
      aria-current={tab.name === current ? "page" : undefined}
      onpointerenter={tab.ahead}
      onfocus={tab.ahead}
    >
      {tab.name}{#if tab.count}<span class="count num">{number(tab.count)}</span>{/if}{#if tab.mark}<span
          class="dot"
          aria-hidden="true"
        ></span><span class="sr-only">{tab.mark}</span>{/if}
    </a>{/each}
</nav>

<style>
  .tabs {
    position: relative;
    display: flex;
    gap: var(--space-5);
    border-block-end: 1px solid var(--border);
    @media (width < 48rem) {
      gap: var(--space-4);
    }
  }
  a {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: var(--space-2);
    min-block-size: var(--control-height);
    color: var(--text);
    font-weight: var(--weight-medium);
    text-decoration: none;
    white-space: nowrap;
  }
  /* The words look the same in every tab: the line under them says which is open. */
  a:hover {
    box-shadow: inset 0 -2px 0 var(--border-strong);
  }
  a[aria-current="page"] {
    box-shadow: inset 0 -2px 0 var(--accent);
  }
  /* The row scrolls, so a ring outside it would be cut. */
  a:focus-visible {
    outline-offset: -2px;
  }
  .dot {
    inline-size: 0.5rem;
    block-size: 0.5rem;
    border-radius: 50%;
    background: var(--accent);
  }
  .count {
    color: var(--muted);
    font-size: var(--text-xs);
  }
  @media (forced-colors: active) {
    a[aria-current="page"] {
      border-block-end: 2px solid Highlight;
    }
  }
</style>
