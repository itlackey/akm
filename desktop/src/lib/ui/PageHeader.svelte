<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import Crumbs from "./Crumbs.svelte";
  import Tabs, { type Tab } from "./Tabs.svelte";

  let {
    title,
    level = 1,
    id,
    crumbs = [],
    tabs,
    tabsLabel = `${title} views`,
    current,
    actions,
    children,
    heading = $bindable(),
  }: {
    title: string;
    /** 1 is the page's title. 2 is for an item opened in a pane beside a list, under the section's own title. */
    level?: 1 | 2;
    id?: string;
    /** The way back, nearest last. Hrefs already passed through `appHref`. */
    crumbs?: { label: string; href: string }[];
    tabs?: Tab[];
    tabsLabel?: string;
    /** The name of the open tab. */
    current?: string | undefined;
    /** At most one filled button, then quiet ones. */
    actions?: Snippet;
    /** Facts about the thing titled, in one muted line. */
    children?: Snippet;
    heading?: HTMLElement | undefined;
  } = $props();
</script>

<header class="page-header">
  {#if crumbs.length}<Crumbs {crumbs} />{/if}
  <div class="title">
    <svelte:element this={level === 1 ? "h1" : "h2"} bind:this={heading} {id} tabindex="-1">{title}</svelte:element>
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
  </div>
  {#if children}<div class="facts">{@render children()}</div>{/if}
  {#if tabs}<Tabs {tabs} {current} label={tabsLabel} />{/if}
</header>

<style>
  .page-header {
    min-inline-size: 0;
    margin-block-end: var(--space-5);
  }
  .title {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2) var(--space-4);
  }
  h1,
  h2 {
    /* As high as a button beside it, so the title keeps its place in a view without one. */
    display: flex;
    flex: 0 1 auto;
    align-items: center;
    min-inline-size: 0;
    min-block-size: var(--control-height);
    margin: 0;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  /* A quiet button shows no box, so at the end of the line its words stand on the margin, and not the box. */
  .actions > :global(.btn-quiet:not(:has(~ :is(button, .btn, div)))) {
    margin-inline-end: calc(-1 * var(--space-4));
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-4);
    margin-block-start: var(--space-1);
    color: var(--muted);
  }
  .facts > :global(:is(a, button)) {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    /* The smallest target WCAG 2.2 allows. */
    min-block-size: var(--space-5);
  }
</style>
