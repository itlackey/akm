<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import { appHref } from "./client";
  import Icon from "./Icon.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { rowLinks } from "./ui/row-links";
  import { known, reread } from "./state/answers";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  import { number, plural } from "./format";
  import {
    assetCounts,
    projectAssetsHref,
    scopeLines,
    type Overview,
    type OverviewBundle,
    type ProjectRow,
  } from "./projects-model";

  let {
    row,
    form,
    remove,
  }: {
    row: ProjectRow;
    /** The project's fields, with what each bundle holds at the end of its line. */
    form: Snippet<[Snippet<[string]>]>;
    /** Throws when the removal failed. */
    remove: () => Promise<void>;
  } = $props();
  let removing = $state(false);
  const entry = $derived(row.entry);

  let overview = $state<Overview | null>(null),
    error = $state<unknown>(null);
  async function load() {
    error = null;
    try {
      overview = await known("/projects/overview", { project: row.name });
    } catch (cause) {
      error = cause;
    }
  }
  void load();
  reread(load);

  const filters = $derived(scopeLines(entry.filters));
  /** The bundles akm reads: one that is not added or turned off is skipped. */
  const read = $derived((overview?.bundles ?? []).filter((bundle) => bundle.configured && bundle.enabled));
  const counts = $derived(assetCounts(read));
  /** The filters leave nothing to find, so there is nothing to browse and the filters are what to change. */
  const shutOut = $derived(!!filters.length && !!counts?.total && !counts.eligible);
  const saves = $derived(overview?.writeBundle);
  const assets = ({ total, eligible }: OverviewBundle) =>
    filters.length && !shutOut
      ? `${number(eligible!.count)} of ${plural(total!.count, "asset")}`
      : plural(total!.count, "asset");
  /** The first filter has the focus, also when Advanced was closed over it. */
  function toFilters(event: MouseEvent) {
    event.preventDefault();
    const field = document.querySelector<HTMLElement>("#filters input");
    field?.closest("details")?.setAttribute("open", "");
    field?.focus();
  }
</script>

<PageHeader level={2} title={row.name} id="project-title" crumbs={[{ label: "Projects", href: appHref("/projects") }]}>
  {#snippet actions()}
    {#if overview && counts?.eligible !== 0}<a class="btn btn-secondary" href={appHref(projectAssetsHref(row.name))}
        >Browse assets</a
      >{/if}
    <button
      type="button"
      class="btn-quiet btn-delete"
      aria-disabled={!!row.inherited}
      aria-describedby={row.inherited ? "project-remove-reason" : undefined}
      onclick={() => !row.inherited && (removing = true)}><Icon name="trash" />Remove project…</button
    >
  {/snippet}
  {#if row.inherited}<span id="project-remove-reason"
      >From a config file this one extends, which is where it can be removed</span
    >{/if}
</PageHeader>

<!-- What does not work stands above the fields, so the page waits for the counts and nothing moves when they arrive. -->
{#if !overview && !error}<Loading label="Loading the project…" rows={6} />{:else}
  {#if shutOut}<Notice tone="warn" title="No assets match the filters">
      <p>
        {filters.length === 1 ? `The filter “${filters[0]}” leaves` : "The filters leave"} out all {plural(
          counts!.total,
          "asset",
        )}.
        <a href="#filters" onclick={toFilters}>Change the {filters.length === 1 ? "filter" : "filters"}</a>
      </p>
    </Notice>{/if}
  {#if saves?.name && saves.writeBlocker !== null}<Notice tone="warn" title="Nothing new can be saved for this project">
      <p>The bundle {saves.name} does not accept changes. Choose another one under “Save new content in”.</p>
      <TechnicalDetails text={saves.writeBlocker} />
    </Notice>{/if}
  {#if error}<ErrorBlock title="The bundles of this project could not load" {error} retry={load} />{/if}
  {@render form(about)}
{/if}

{#snippet about(name: string)}
  {@const bundle = overview?.bundles.find((one) => one.name === name)}
  {#if bundle}<span class="about"
      >{#if !bundle.configured}<span class="badge" data-tone="warn">Not added</span>
        <a href={appHref("/settings/bundles?add")}>Add {name}</a>
      {:else if !bundle.enabled}<span class="badge" data-tone="warn">Turned off</span>
        <a href={appHref(`/settings/bundles?manage=${encodeURIComponent(name)}`)}>Turn on {name}</a>
      {:else if !bundle.total || !bundle.eligible}<span class="muted">Not counted</span>
      {:else if !bundle.eligible.count}<span class="muted">{assets(bundle)}</span>
      {:else}<a href={appHref(projectAssetsHref(row.name, name))}>{assets(bundle)}</a>{/if}</span
    >{/if}
{/snippet}

<ConfirmDialog
  bind:open={removing}
  title={`Remove project “${row.name}”?`}
  confirm="Remove project"
  cancel="Keep project"
  danger
  onconfirm={remove}
>
  <p>Its bundles and assets stay as they are.</p>
</ConfirmDialog>

<style>
  .about {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: end;
    gap: var(--space-1) var(--space-2);
    white-space: nowrap;
  }
</style>
