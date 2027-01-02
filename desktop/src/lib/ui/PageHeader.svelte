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
    titleHidden = false,
    id,
    crumbs = [],
    compact = false,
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
    /** The open tab above says the title already: a screen reader still has the heading, and the facts take its place. */
    titleHidden?: boolean;
    id?: string;
    /** The way back, nearest last. Hrefs already passed through `appHref`. */
    crumbs?: { label: string; href: string }[];
    /** The way back, the title and the facts on one line: for a page whose text says its own title, as the editor's does. */
    compact?: boolean;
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
  /** A section's own page has one bar at its top: its tabs, or without any its title, with the buttons at the end. */
  const section = $derived(level === 1 && !crumbs.length && !children && !titleHidden);
</script>

{#snippet facts()}{#if children}<div class="facts">{@render children()}</div>{/if}{/snippet}

<header class={["page-header", { section, compact }]}>
  {#if crumbs.length}<Crumbs {crumbs} />{/if}
  {#if section && tabs}<Tabs {tabs} {current} label={tabsLabel} />{/if}
  <div class="title">
    <svelte:element
      this={level === 1 ? "h1" : "h2"}
      class={{ "sr-only": titleHidden || (section && tabs) }}
      bind:this={heading}
      {id}
      tabindex="-1"
    >
      {title}
    </svelte:element>
    {#if titleHidden}{@render facts()}{/if}
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
  </div>
  {#if !titleHidden}{@render facts()}{/if}
  {#if tabs && !section}<Tabs {tabs} {current} label={tabsLabel} />{/if}
</header>

<style>
  .page-header {
    min-inline-size: 0;
    margin-block-end: var(--space-5);
  }
  /* From edge to edge of the page, tabs and buttons on one line. */
  .section {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0 var(--space-4);
    min-block-size: var(--tabs-h);
    margin-block-start: calc(-1 * var(--space-5));
    margin-inline: calc(-1 * var(--page-inset));
    padding-inline: var(--page-inset);
    border-block-end: 1px solid var(--border);
    & > :global(.tabs) {
      min-inline-size: 0;
      border: 0;
      margin-block-end: -1px;
    }
    & > :global(.tabs a) {
      min-block-size: var(--tabs-h);
    }
    & > .title {
      --control-height: var(--control-height-small);
    }
    & > .title:first-child {
      flex-grow: 1;
    }
    & h1 {
      font-size: var(--text-m);
    }
    /* What only a screen reader has still starts where the page does. */
    & h1:global(.sr-only) {
      inset-inline-start: var(--page-inset);
    }
  }
  /* On a phone too: the tabs scroll sideways beside the buttons. */
  @media (width < 48rem) {
    .section:has(> :global(.tabs)) {
      flex-wrap: nowrap;
      & > :global(.tabs) {
        flex: 1;
      }
      & > .title {
        flex: none;
      }
    }
  }
  /* A title that only a screen reader has takes no room. */
  .page-header:has(> .title:only-child > .sr-only:only-child) {
    margin-block-end: 0;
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
  .sr-only ~ .actions {
    margin-inline-start: auto;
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
  .title > .facts {
    margin: 0;
  }
  .compact {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 var(--space-4);
    margin-block-end: var(--space-2);
    & > :global(*) {
      margin: 0;
    }
    & :is(h1, h2) {
      min-block-size: 0;
      font-size: var(--text-s);
      letter-spacing: normal;
      line-height: var(--leading);
    }
  }
  .facts > :global(:is(a, button)) {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    /* The smallest target WCAG 2.2 allows. */
    min-block-size: var(--space-5);
  }
</style>
