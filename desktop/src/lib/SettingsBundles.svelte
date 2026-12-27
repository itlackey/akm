<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick, untrack } from "svelte";
  import { apiPost, appHref } from "./client";
  import { number, plural } from "./format";
  import Icon from "./Icon.svelte";
  import { navigate } from "./navigation";
  import SettingsBundle from "./SettingsBundle.svelte";
  import SettingsBundleAdd from "./SettingsBundleAdd.svelte";
  import type { SettingsBundle as BundleRow, SettingsBundleResponse } from "./settings-presenter";
  import { showToast } from "./state/toasts.svelte";
  import { bundleRenamed, workspace } from "./state/workspace.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { rowLinks } from "./ui/row-links";
  import Time from "./ui/Time.svelte";

  let {
    listing,
    query,
    reload,
  }: { listing: SettingsBundleResponse; query: URLSearchParams; reload: () => Promise<void> } = $props();
  const LIST = "/settings/bundles";
  const all = [{ label: "Bundles", href: appHref(LIST) }];
  let root = $state<HTMLElement>(),
    renaming = $state(false),
    /** What the last rename could not change, shown on the page of the renamed bundle. */
    leftover = $state<{ from: string; to: string; files: string[]; schedules: boolean } | null>(null),
    indexing = $state(false),
    indexError = $state<unknown>(null);

  const adding = $derived(query.has("add"));
  const name = $derived(query.get("manage") ?? "");
  const bundle = $derived(listing.bundles.find((entry) => entry.name === name));
  const index = $derived(listing.index);
  /** Why search has nothing to read, or cannot read it; empty while the index is fine. */
  const indexProblem = $derived(
    index.unavailable || index.unreadable || (index.lastBuiltAt ? "" : "The library has not been indexed yet."),
  );
  const semantic = $derived(index.semanticSearch);

  // The list, a bundle and the form are three views of one page: moving between them puts the keyboard on the new heading.
  let shown = untrack(() => `${adding}/${name}`);
  $effect(() => {
    const next = `${adding}/${name}`;
    if (next === shown) return;
    shown = next;
    void tick().then(() => root?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true }));
  });

  const toCommit = (row: BundleRow) =>
    !row.git
      ? "Not in Git"
      : row.git.error || row.git.uncommitted == null
        ? "No data"
        : row.git.uncommitted === 0
          ? "Nothing"
          : plural(row.git.uncommitted, "file");
  const manageHref = (bundle: string) => `${LIST}?manage=${encodeURIComponent(bundle)}`;
  async function rename(from: string, to: string) {
    const result = await apiPost("/bundles/rename", { bundle: from, name: to });
    leftover = {
      from: result.oldId,
      to: result.newId,
      files: result.contentRefs ?? [],
      schedules: result.taskSync?.ok === false,
    };
    bundleRenamed(result.oldId, result.newId);
    renaming = true;
    try {
      await reload();
      await navigate(manageHref(result.newId), true);
    } finally {
      renaming = false;
    }
    showToast({ title: `Bundle “${result.oldId}” renamed to “${result.newId}”` });
  }
  async function buildIndex() {
    indexing = true;
    indexError = null;
    try {
      const built = await apiPost("/bundles/index", {});
      await reload();
      showToast({ title: `${plural(built.totalEntries, "asset")} indexed` });
    } catch (cause) {
      indexError = cause;
    } finally {
      indexing = false;
    }
  }
</script>

<div bind:this={root}>
  {#if adding}
    <PageHeader level={2} title="Add a bundle" crumbs={all} />
    <SettingsBundleAdd source={query.get("source") ?? ""} {listing} {reload} />
  {:else if bundle}
    {#if leftover?.to === name && (leftover.files.length || leftover.schedules)}<Notice
        tone="warn"
        title="Some things still use the name {leftover.from}"
      >
        {#if leftover.schedules}<p>
            The schedules were not updated. Run <code>akm doctor scheduler sync</code> in a terminal.
          </p>{/if}
        {#if leftover.files.length}<p>Change it yourself in {plural(leftover.files.length, "file")}:</p>
          <ul>
            {#each leftover.files as file}<li class="mono">{file}</li>{/each}
          </ul>{/if}
      </Notice>{/if}
    {#key bundle.name}<SettingsBundle
        {bundle}
        crumbs={all}
        {reload}
        rename={(to: string) => rename(bundle.name, to)}
      />{/key}
  {:else if name && !renaming}
    <PageHeader level={2} title="Bundle not found" crumbs={all} />
    <Empty text={`There is no bundle named “${name}”. It may have been removed or renamed.`} />
  {:else if !name}
    {#snippet add()}<a class="btn" href={appHref(`${LIST}?add`)}><Icon name="plus" /> Add bundle</a>{/snippet}
    <PageHeader level={2} id="configured-bundles" title="Bundles">
      {#snippet actions()}{#if listing.bundles.length}{@render add()}{/if}{/snippet}
      {#if listing.writeTarget.name}<span
          >New content is saved in {listing.writeTarget.name}.
          <a href={appHref("/settings/config")}>Change</a></span
        >{/if}
    </PageHeader>
    {#if workspace.unconfigured}
      <Empty text="There is no library yet."><a class="btn" href={appHref("/setup")}>Set up your library</a></Empty>
    {:else if !listing.bundles.length}
      <Empty text="No bundles yet.">{@render add()}</Empty>
    {:else}
      <div class="table-wrap">
        <table {@attach rowLinks}>
          <caption>Bundles</caption>
          <thead><tr><th>Bundle</th><th class="num">Assets</th><th class="num">To commit</th></tr></thead>
          <tbody>
            {#each listing.bundles as row (row.name)}<tr>
                <th scope="row">
                  <span class="name">
                    <a href={appHref(manageHref(row.name))}>{row.name}</a>
                    {#if row.default}<span class="badge">Default</span>{/if}
                    {#if !row.enabled}<span class="badge" data-tone="warn">Turned off</span>{/if}
                    {#if !row.exists}<span class="badge" data-tone="fail">Folder missing</span>
                    {:else if !row.writable}<span class="badge">Read only</span>{/if}
                    {#if row.git?.error}<span class="badge" data-tone="fail">Git error</span>{/if}
                  </span>
                </th>
                <td class="num">{number(row.itemCount)}</td>
                <td class="num" class:muted={!row.git?.uncommitted}>{toCommit(row)}</td>
              </tr>{/each}
          </tbody>
        </table>
      </div>
    {/if}
    {#if listing.workingStash}
      <Notice title="Folder outside your bundles">
        <p>akm also reads <span class="mono">{listing.workingStash.path}</span>, which is not a bundle.</p>
        <div class="btn-row">
          <a
            class="btn btn-secondary"
            href={appHref(`${LIST}?add&source=${encodeURIComponent(listing.workingStash.path)}`)}>Add it as a bundle</a
          >
        </div>
      </Notice>
    {/if}
    {#if indexError}<ErrorBlock title="The library could not be indexed" error={indexError} retry={buildIndex} />{/if}
    {#if listing.bundles.length && indexProblem && !indexError}
      <Notice tone="warn" title="Search is not working">
        <p>{indexProblem}</p>
        <div class="btn-row">
          <button class="btn-secondary" aria-disabled={indexing} onclick={() => !indexing && buildIndex()}
            >{indexing ? "Indexing…" : "Index the library"}</button
          >
        </div>
      </Notice>
    {:else if listing.bundles.length && !indexProblem}
      <p class="index muted">
        <span>{plural(index.entryCount, "asset")} indexed <Time value={index.lastBuiltAt} />.</span>
        {#if semantic?.mode === "off"}<span
            >Semantic search is off.
            <a href={appHref("/settings/config?section=search-settings")}>Turn it on</a></span
          >{:else if semantic && ["blocked", "unavailable", "unknown"].includes(semantic.status)}<span
            >Semantic search is not working. <a href={appHref("/activity/overview")}>See why in Health</a></span
          >{/if}
      </p>
    {/if}
  {/if}
</div>

<style>
  .name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-2);
    overflow-wrap: anywhere;
  }
  .index {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-4);
    margin-block: var(--space-4) 0;
  }
</style>
