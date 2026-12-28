<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { api, appHref } from "./client";
  import Icon from "./Icon.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import MoreMenu from "./ui/MoreMenu.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { rowLinks } from "./ui/row-links";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  import { number, plural } from "./format";
  import {
    assetCounts,
    projectAssetsHref,
    scopeLines,
    type Overview,
    type OverviewBundle,
    type RuleChoices,
    type ProjectRow,
  } from "./projects-model";

  let {
    row,
    remove,
  }: {
    row: ProjectRow;
    /** Throws when the removal failed. */
    remove: () => Promise<void>;
  } = $props();
  let removing = $state(false);
  const entry = $derived(row.entry);
  const editHref = $derived(appHref(`/projects/${encodeURIComponent(row.name)}/edit`));

  let overview = $state<Overview | null>(null),
    error = $state<unknown>(null),
    rules = $state<RuleChoices | null>(null);
  async function load() {
    error = null;
    try {
      overview = await api("/projects/overview", { project: row.name });
    } catch (cause) {
      error = cause;
    }
  }
  onMount(() => {
    void load();
    if (entry.rules?.length)
      api("/rules/choices", { project: row.name })
        .then((found) => (rules = found))
        .catch(() => {});
  });

  const filters = $derived(scopeLines(entry.filters));
  const prefer = $derived(scopeLines(entry.prefer));
  /** The bundles akm reads: one that is not added or turned off is skipped. */
  const read = $derived((overview?.bundles ?? []).filter((bundle) => bundle.configured && bundle.enabled));
  const counts = $derived(assetCounts(read));
  /** The filters leave nothing to find, so there is nothing to browse and the filters are what to change. */
  const shutOut = $derived(!!filters.length && !!counts?.total && !counts.eligible);
  const saves = $derived(overview?.writeBundle);
  /** What akm writes into the assets saved for this project. */
  const added = $derived(
    Object.entries({
      user: entry.write?.user,
      agent: entry.write?.agent,
      channel: entry.write?.channel,
      ...entry.write?.metadata,
    }).filter(([, value]) => value !== undefined && value !== ""),
  );
  const assets = ({ total, eligible }: OverviewBundle) =>
    !total || !eligible
      ? number(null)
      : filters.length && !shutOut
        ? `${number(eligible.count)} of ${number(total.count)}`
        : number(total.count);
</script>

<PageHeader level={2} title={row.name} id="project-title" crumbs={[{ label: "Projects", href: appHref("/projects") }]}>
  {#snippet actions()}
    {#if overview && counts?.eligible !== 0}<a class="btn" href={appHref(projectAssetsHref(row.name))}>Browse assets</a
      >{/if}
    <a class="btn btn-secondary" href={editHref}><Icon name="edit" />Edit</a>
    <MoreMenu label="Project actions">
      <button
        type="button"
        class="btn-delete"
        aria-disabled={!!row.inherited}
        aria-describedby={row.inherited ? "project-remove-reason" : undefined}
        onclick={() => !row.inherited && (removing = true)}>Remove project…</button
      >{#if row.inherited}<span class="menu-reason" id="project-remove-reason"
          >Remove it from the config file that has it.</span
        >{/if}
    </MoreMenu>
  {/snippet}
  {#if row.inherited}<span>From a config file this one extends</span>{/if}
</PageHeader>

<!-- The counts decide what stands at the top, so the page waits for them and nothing moves when they arrive. -->
{#if !overview && !error}<Loading label="Loading the project…" rows={6} />{:else}
  {#if shutOut}<Notice tone="warn" title="No assets match the filters">
      <p>
        {filters.length === 1 ? `The filter “${filters[0]}” leaves` : "The filters leave"} out all {plural(
          counts!.total,
          "asset",
        )} in the bundles below.
        <a href={`${editHref}#filters`}>Change the {filters.length === 1 ? "filter" : "filters"}</a>
      </p>
    </Notice>{/if}
  {#if saves?.name && saves.writeBlocker !== null}<Notice tone="warn" title="Nothing new can be saved for this project">
      <p>The bundle {saves.name} does not accept changes. <a href={editHref}>Choose another bundle</a></p>
      <TechnicalDetails text={saves.writeBlocker} />
    </Notice>{/if}

  <dl class="kv">
    <dt>{entry.paths && entry.paths.length > 1 ? "Folders" : "Folder"}</dt>
    <dd>
      {#each entry.paths ?? [] as path}<div class="mono">{path}</div>{:else}None. Choose this project with --project in
        a terminal.{/each}
    </dd>
    {#if filters.length}<dt>{filters.length > 1 ? "Filters" : "Filter"}</dt>
      <dd>
        {#each filters as line}<div>{line}</div>{/each}
      </dd>{/if}
    {#if prefer.length}<dt>First in search</dt>
      <dd>
        {#each prefer as line}<div>{line}</div>{/each}
      </dd>{/if}
    {#if entry.rules?.length}<dt>Rules</dt>
      <dd>
        <ol class="plain">
          {#each entry.rules as ref}
            {@const item = rules?.listed.find((rule) => rule.ref === ref)}
            <li>
              <span class="mono">{ref}</span>
              {#if item?.problem}<span class="badge" data-tone="fail">Not found</span>
                <span class="muted">{item.problem}</span>
              {:else if item && "description" in item && item.description}<span class="muted">{item.description}</span
                >{/if}
            </li>
          {/each}
        </ol>
      </dd>{/if}
    {#if saves}<dt>Saves to</dt>
      <dd>{saves.name ? `${saves.name}${saves.implicit ? " (default)" : ""}` : "No bundle accepts changes."}</dd>{/if}
    {#if added.length}<dt>Added to new assets</dt>
      <dd>
        {#each added as [key, value]}<div>{key}: {String(value)}</div>{/each}
      </dd>{/if}
  </dl>

  <section aria-label="Bundles">
    {#if error}<ErrorBlock title="The bundles of this project could not load" {error} retry={load} />
    {:else if !overview?.bundles.length}<Empty text="There is no bundle to read." />
    {:else}<div class="table-wrap">
        <table {@attach rowLinks}>
          <caption>Bundles this project reads</caption>
          <thead
            ><tr
              ><th scope="col">{overview.fromImplicit ? "All bundles" : "Bundles"}</th><th scope="col" class="num"
                >{filters.length && !shutOut ? "Assets that match" : "Assets"}</th
              ></tr
            ></thead
          >
          <tbody>
            {#each overview.bundles as bundle (bundle.name)}
              <tr>
                <th scope="row">
                  {#if !bundle.configured}{bundle.name} <span class="badge" data-tone="warn">Not added</span>
                  {:else if !bundle.enabled}{bundle.name} <span class="badge" data-tone="warn">Turned off</span>
                  {:else if bundle.eligible?.count === 0}{bundle.name}
                  {:else}<a href={appHref(projectAssetsHref(row.name, bundle.name))}>{bundle.name}</a>{/if}
                </th>
                <td class="num">
                  {#if !bundle.configured}<a href={appHref("/settings/bundles?add")}>Add {bundle.name}</a>
                  {:else if !bundle.enabled}<a
                      href={appHref(`/settings/bundles?manage=${encodeURIComponent(bundle.name)}&edit`)}
                      >Turn on {bundle.name}</a
                    >
                  {:else}{assets(bundle)}{/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if !counts && read.length}<p class="muted">
          A bundle without a count cannot be read, or is not indexed yet. <a href={appHref("/settings/bundles")}
            >Open Bundles</a
          >
        </p>{/if}{/if}
  </section>
{/if}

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
  section {
    margin-block-start: var(--space-6);
  }
  section > p {
    margin-block-start: var(--space-3);
  }
</style>
