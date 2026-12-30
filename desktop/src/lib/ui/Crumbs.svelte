<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import Icon from "../Icon.svelte";

  let {
    crumbs,
  }: {
    /** The way back, nearest last. Hrefs already passed through `appHref`. The page itself is not in it: its title is below. */
    crumbs: { label: string; href: string }[];
  } = $props();
</script>

<nav class="crumbs" aria-label="Breadcrumb">
  <Icon name="arrow-left" />{#each crumbs as crumb (crumb.href)}<a href={crumb.href}>{crumb.label}</a>{/each}
</nav>

<style>
  .crumbs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    margin-block-end: var(--space-2);
    color: var(--muted);
  }
  a {
    align-content: center;
    min-block-size: var(--target-min);
    color: var(--muted);
    overflow-wrap: anywhere;
    text-decoration: none;
  }
  a:hover {
    color: var(--text);
    text-decoration: underline;
  }
  a + a::before {
    content: "/";
    display: inline-block;
    margin-inline-end: var(--space-2);
    color: var(--faint);
  }
</style>
