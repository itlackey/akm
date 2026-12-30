<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import { tick, untrack } from "svelte";
  import { apiPost, appHref } from "./client";
  import { number, plural } from "./format";
  import Icon from "./Icon.svelte";
  import { wayOn } from "./navigation";
  import RefreshIndex from "./RefreshIndex.svelte";
  import SettingsBundle from "./SettingsBundle.svelte";
  import SettingsBundleAdd from "./SettingsBundleAdd.svelte";
  import SettingsBundleEdit from "./SettingsBundleEdit.svelte";
  import {
    SEMANTIC_SEARCH,
    semanticState,
    type SettingsBundle as BundleRow,
    type SettingsBundleResponse,
  } from "./settings-presenter";
  import { gitOf } from "./state/library.svelte";
  import { showToast } from "./state/toasts.svelte";
  import { bundleRenamed, workspace } from "./state/workspace.svelte";
  import Beside from "./ui/Beside.svelte";
  import Empty from "./ui/Empty.svelte";
  import Notice from "./ui/Notice.svelte";
  import { formSource } from "./ui/form-source.svelte";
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
    /** The last rename, and what it could not change, shown on the page of the renamed bundle. */
    leftover = $state<{ from: string; to: string; files: string[]; schedules: boolean } | null>(null);

  const adding = $derived(query.has("add"));
  const name = $derived(query.get("manage") ?? "");
  const named = (one: string | undefined) => listing.bundles.find((entry) => entry.name === one);
  // A renamed bundle stays on screen while its address changes.
  const bundle = $derived(named(name) ?? named(leftover?.from === name ? leftover.to : undefined));
  /** Git takes several commands a bundle, so only the bundles on the page are asked about, and the page does not wait. */
  const gitNames = $derived(
    (adding ? [] : name ? [bundle] : listing.bundles)
      .flatMap((row) => (row?.inGit && row.enabled ? [row.name] : []))
      .join("\n"),
  );
  let git = $state.raw<Record<string, ReturnType<typeof gitOf>>>({});
  $effect.pre(() => {
    // Asked again whenever the page is read again, which makes `page.data` anew.
    void page.data;
    const names = gitNames.split("\n").filter(Boolean);
    git = untrack(() => Object.fromEntries(names.map((one) => [one, gitOf(one)])));
  });
  async function reloadAll() {
    await Promise.all([reload(), ...Object.values(git).map((answer) => answer?.refresh())]);
  }
  const source = formSource(() => bundle && [bundle.name, bundle.enabled, bundle.writableSetting]);
  const index = $derived(listing.index);
  /** Why search has nothing to read, or cannot read it; empty while the index is fine. */
  const indexProblem = $derived(
    index.unavailable || index.unreadable || (index.lastBuiltAt ? "" : "The library has not been indexed yet."),
  );
  const semantic = $derived(semanticState(index));

  // The list, a bundle and the form that adds one are views of one page: moving between them puts the keyboard on the new heading.
  let shown = untrack(() => `${adding}/${name}`);
  $effect(() => {
    const next = `${adding}/${name}`;
    if (next === shown) return;
    shown = next;
    void tick().then(() => root?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true }));
  });

  /** Commits that origin does not have yet, where akm may push them. */
  const toPush = (row: BundleRow) => (row.writable && git[row.name]?.current?.ahead) || 0;
  function toCommit(row: BundleRow) {
    if (!row.inGit) return "Not in Git";
    const answer = git[row.name];
    if (!answer || gitFailed(answer) || (answer.current && answer.current.uncommitted == null)) return "No data";
    if (!answer.current) return "";
    if (answer.current.uncommitted) return plural(answer.current.uncommitted, "file");
    return toPush(row) ? `${plural(toPush(row), "commit")} to push` : "Nothing";
  }
  const gitFailed = (answer: ReturnType<typeof gitOf>) => answer?.error ?? answer?.current?.error;
  const manageHref = (bundle: string) => `${LIST}?manage=${encodeURIComponent(bundle)}`;
  async function rename(from: string, to: string) {
    const goOn = wayOn();
    const result = await apiPost("/bundles/rename", { bundle: from, name: to });
    leftover = {
      from: result.oldId,
      to: result.newId,
      files: result.contentRefs ?? [],
      schedules: result.taskSync?.ok === false,
    };
    bundleRenamed(result.oldId, result.newId);
    showToast({ title: `Bundle “${result.oldId}” renamed to “${result.newId}”` });
    await reload();
    if (workspace.bundles.some((entry) => entry.name === result.newId)) await goOn(manageHref(result.newId));
  }
</script>

<div bind:this={root}>
  {#if !adding && !name}
    <PageHeader level={2} titleHidden id="configured-bundles" title="Bundles" />
    {#if workspace.unconfigured}
      <Empty text="There is no library yet."><a class="btn" href={appHref("/setup")}>Set up your library</a></Empty>
    {:else if !listing.bundles.length}
      <Empty text="No bundles yet."
        ><a class="btn" href={appHref(`${LIST}?add`)}><Icon name="plus" /> Add bundle</a></Empty
      >
    {:else}
      <div class="table-wrap">
        <table class="one-line" {@attach rowLinks}>
          <caption>Bundles</caption>
          <thead
            ><tr
              ><th scope="col">Bundle</th><th scope="col" class="wide">Folder</th><th scope="col" class="num">Assets</th
              ><th scope="col" class="num">To commit or push</th></tr
            ></thead
          >
          <tbody>
            {#each listing.bundles as row (row.name)}<tr>
                <th scope="row">
                  <span class="badges">
                    <a href={appHref(manageHref(row.name))}>{row.name}</a>
                    {#if row.default && row.name !== "default"}<span class="badge">Default</span>{/if}
                    {#if !row.enabled}<span class="badge" data-tone="warn">Turned off</span>{/if}
                    {#if !row.exists}<span class="badge" data-tone="fail">Folder missing</span>
                    {:else if !row.writable}<span class="badge">Read only</span>{/if}
                    {#if gitFailed(git[row.name])}<span class="badge" data-tone="fail">Git error</span>{/if}
                  </span>
                </th>
                <td class="muted mono wide">{row.path ?? "Not recorded"}</td>
                <td class="num">{number(row.itemCount)}</td>
                <td class={["num", { muted: !git[row.name]?.current?.uncommitted && !toPush(row) }]}>{toCommit(row)}</td
                >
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
    {#if listing.bundles.length && indexProblem}
      <Notice tone="warn" title="Search is not working">
        <p>{indexProblem}</p>
        <div class="btn-row"><RefreshIndex {reload} /></div>
      </Notice>
    {:else if listing.bundles.length}
      <div class="index muted">
        <div>
          {plural(index.entryCount, "asset")} indexed <Time value={index.lastBuiltAt} />. <RefreshIndex {reload} link />
        </div>
        {#if semantic !== "ready"}<span
            >{semantic === "off"
              ? "Semantic search is off."
              : semantic === "broken"
                ? "Semantic search is not working."
                : "Semantic search waits for a refresh."}
            <a href={appHref(`/settings/config?section=${SEMANTIC_SEARCH}`)}
              >{semantic === "off" ? "Turn it on" : "See why"}</a
            ></span
          >{/if}
        {#if listing.writeTarget.name}<span
            >New content is saved in {listing.writeTarget.name}. <a href={appHref("/settings/config")}>Change</a></span
          >{/if}
      </div>
    {/if}
  {:else}<Beside
      label="Bundles"
      items={listing.bundles.map((row) => ({
        href: appHref(manageHref(row.name)),
        title: row.name,
        note: row.itemCount == null ? undefined : plural(row.itemCount, "asset"),
        current: row === bundle,
      }))}
    >
      {#if adding}
        <PageHeader level={2} title="Add a bundle" crumbs={all} />
        <SettingsBundleAdd source={query.get("source") ?? ""} {listing} {reload} />
      {:else if bundle}
        {#if leftover?.to === bundle.name && (leftover.files.length || leftover.schedules)}<Notice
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
        {#key bundle.name}<SettingsBundle {bundle} git={git[bundle.name]} crumbs={all} reload={reloadAll}
            >{#key source.value}<SettingsBundleEdit
                {bundle}
                {reload}
                rename={(to: string) => rename(bundle.name, to)}
              />{/key}</SettingsBundle
          >{/key}
      {:else}
        <PageHeader level={2} title="Bundle not found" crumbs={all} />
        <Empty text={`There is no bundle named “${name}”. It may have been removed or renamed.`} />
      {/if}
    </Beside>
  {/if}
</div>

<style>
  .wide {
    display: none;
  }
  @container page (width >= 60rem) {
    table {
      table-layout: fixed;
    }
    .num {
      inline-size: 16%;
    }
    .wide {
      display: table-cell;
      inline-size: 36%;
    }
  }
  .index {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-4);
    margin-block: var(--space-4) 0;
  }
</style>
