<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script module lang="ts">
  /** Where each list was scrolled to: opening another item can make the page anew. */
  const tops = new Map<string, number>();
</script>

<script lang="ts">
  // One item of a list, open, with the list beside it. Where the page is too narrow for both, the item has it all.
  import type { Snippet } from "svelte";

  let {
    label,
    items,
    wide = false,
    under = true,
    roomy = false,
    children,
  }: {
    /** The list's name, for a screen reader. */
    label: string;
    items: { href: string; title: string; note?: string; current: boolean; /** Said of a dot. */ mark?: string }[];
    /** The item uses all the room it gets, so the list comes only on a large screen. Without it the item is one column. */
    wide?: boolean;
    /** The section's bar stands above. */
    under?: boolean;
    /** A table, or a form whose headings have a column of their own: the item has that column more. */
    roomy?: boolean;
    children: Snippet;
  } = $props();

  const keepPlace = (list: HTMLElement) => {
    list.scrollTop = tops.get(label) ?? 0;
    list.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  };
</script>

<div class={["beside", { wide, under, roomy, listed: items.length }]}>
  {#if items.length}<nav aria-label={label}>
      <ul class="plain" {@attach keepPlace} onscroll={(event) => tops.set(label, event.currentTarget.scrollTop)}>
        {#each items as item (item.href)}<li>
            <a href={item.href} aria-current={item.current ? "page" : undefined}
              >{item.title}{#if item.mark}<span class="dot" aria-hidden="true"></span><span class="sr-only"
                  >{item.mark}</span
                >{/if}{#if item.note}<span class="note">{item.note}</span>{/if}</a
            >
          </li>{/each}
      </ul>
    </nav>{/if}
  <div class="open">{@render children()}</div>
</div>

<style>
  .open {
    min-inline-size: 0;
  }
  .beside:not(.wide) > .open {
    inline-size: 100%;
    max-inline-size: var(--form-max);
  }
  .beside.roomy:not(.wide) > .open {
    max-inline-size: calc(var(--form-max) + 14rem);
  }
  /* The pane goes from the bar to the bottom of the window, at the edge of the page. */
  .beside {
    --above: 0px;
    column-gap: var(--space-6);
  }
  .under {
    --above: var(--tabs-h);
  }
  nav {
    display: none;
    border-inline-end: 1px solid var(--border);
  }
  ul {
    position: sticky;
    inset-block-start: 0;
    box-sizing: border-box;
    max-block-size: 100dvh;
    padding: var(--space-3);
    overflow-y: auto;
  }
  @container page (width >= 60rem) {
    .beside.listed:not(.wide) {
      display: grid;
      grid-template-columns: 16rem minmax(0, 1fr);
      margin-block: calc(-1 * var(--space-5)) calc(-1 * var(--space-7));
      margin-inline-start: calc(-1 * var(--page-inset));
      min-block-size: calc(100dvh - var(--above));
      & > nav {
        display: block;
      }
      & > .open {
        padding-block: var(--space-5) var(--space-7);
        /* The list it leads back to stands beside it. */
        & :global(.crumbs) {
          display: none;
        }
      }
    }
  }
  @container page (width >= 100rem) {
    .beside.listed.wide {
      display: grid;
      grid-template-columns: 20rem minmax(0, 1fr);
      margin-block: calc(-1 * var(--space-5)) calc(-1 * var(--space-7));
      margin-inline-start: calc(-1 * var(--page-inset));
      min-block-size: calc(100dvh - var(--above));
      & > nav {
        display: block;
      }
      & > .open {
        padding-block: var(--space-5) var(--space-7);
      }
    }
  }
  a {
    display: block;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-small);
    color: var(--text);
    font-weight: var(--weight-medium);
    overflow-wrap: anywhere;
    text-decoration: none;
    &:hover {
      background: var(--surface-2);
    }
    &[aria-current="page"] {
      background: var(--accent-bg);
    }
  }
  .note {
    display: block;
    color: var(--muted);
    font-size: var(--text-xs);
    font-weight: normal;
  }
  .dot {
    display: inline-block;
    inline-size: var(--space-2);
    block-size: var(--space-2);
    margin-inline-start: var(--space-2);
    border-radius: 50%;
    background: var(--accent);
  }
</style>
