<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "../Icon.svelte";
  import PageHeader from "./PageHeader.svelte";
  import type { Tab } from "./Tabs.svelte";

  let {
    title,
    type,
    bundle,
    description,
    level = 1,
    id,
    crumbs = [],
    compact = false,
    edit,
    actions: more,
    children,
    tabs,
    tabsLabel,
    current,
    heading = $bindable(),
  }: {
    title: string;
    /** akm's type of the asset, or "file" for one that is not an asset. Written with the bundle: "Knowledge in personal". */
    type?: string | null | undefined;
    bundle?: string | null | undefined;
    /** The asset's own description, as a sentence under the title. */
    description?: string | null | undefined;
    /** 1 on a page of its own, 2 in the Files pane. */
    level?: 1 | 2;
    id?: string | undefined;
    /** The way back. Hrefs already passed through `appHref`. */
    crumbs?: { label: string; href: string }[];
    /** On one line, as in the editor. */
    compact?: boolean;
    /** The Edit button. Where akm refuses it, it stays in place, disabled, and `reason` is shown. Left out: no button. */
    edit?: { href: string; allowed: boolean; reason?: string | null } | undefined;
    /** Buttons after Edit. In the editor, all of them: Save and Cancel. */
    actions?: Snippet;
    /** Further facts beside the type and the bundle, each in its own element. */
    children?: Snippet;
    tabs?: Tab[] | undefined;
    tabsLabel?: string | undefined;
    /** The name of the open tab. */
    current?: string | undefined;
    heading?: HTMLElement | undefined;
  } = $props();

  const reasonId = $props.id();
  const kind = $derived(type ? type[0].toUpperCase() + type.slice(1) : "");
</script>

<PageHeader {title} {level} {id} {crumbs} {compact} {tabs} {tabsLabel} {current} bind:heading>
  {#snippet actions()}
    {#if edit?.allowed}<a class="btn btn-secondary" href={edit.href}><Icon name="edit" />Edit</a>
    {:else if edit}<button
        type="button"
        class="btn-secondary"
        aria-disabled="true"
        aria-describedby={edit.reason ? reasonId : undefined}
      >
        <Icon name="edit" />Edit
      </button>{/if}
    {@render more?.()}
  {/snippet}
  {#if kind || bundle}<span>{kind && bundle ? `${kind} in ${bundle}` : kind || bundle}</span>{/if}
  {@render children?.()}
  {#if edit?.reason}<span id={reasonId}>{edit.reason}</span>{/if}
  {#if description}<p>{description}</p>{/if}
</PageHeader>

<style>
  /* On its own line under the other facts, and in the text colour: it is the asset's own words. */
  p {
    flex: 0 0 100%;
    margin-block: var(--space-2) var(--space-3);
    padding-inline-end: max(0px, 100% - var(--text-max));
    color: var(--text);
    overflow-wrap: anywhere;
  }
</style>
