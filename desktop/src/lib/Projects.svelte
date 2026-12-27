<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { api, apiPost, type GetResult, type ApiError, appHref } from "./client";
  import { navigate } from "./navigation";
  import LibraryAsset from "./LibraryAsset.svelte";
  import ProjectAssets from "./ProjectAssets.svelte";
  import ProjectForm from "./ProjectForm.svelte";
  import ProjectList from "./ProjectList.svelte";
  import ProjectOverview from "./ProjectOverview.svelte";
  import Crumbs from "./ui/Crumbs.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { projectRows, type ProjectRow, type projectChange } from "./projects-model";
  import { refreshBundles, workspace } from "./state/workspace.svelte";
  import { showToast } from "./state/toasts.svelte";

  let { name = "", sub = "", query }: { name?: string; sub?: string; query: URLSearchParams } = $props();

  let config = $state<GetResult<"/config"> | null>(null);
  let loadError = $state(""),
    loading = $state(true),
    busy = $state(false),
    failure = $state(""),
    root = $state<HTMLElement>();

  const rows = $derived(projectRows(config?.config.projects, config?.localProjects ?? []));
  const row = $derived<ProjectRow | undefined>(rows.find((r) => r.name === name));
  const adding = $derived(!name && query.has("add"));
  const bundleInfo = $derived(workspace.bundles.map((b) => ({ name: b.name, writeBlocker: b.writeBlocker })));
  const view = $derived(adding ? "add" : !name ? "list" : !row ? "missing" : sub || "overview");
  const enc = encodeURIComponent;
  const all = { label: "Projects", href: appHref("/projects") };
  const own = $derived({ label: name, href: appHref(`/projects/${enc(name)}`) });

  async function load() {
    loading = true;
    loadError = "";
    try {
      config = await api("/config");
    } catch (cause) {
      loadError = (cause as Error).message;
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void load();
    void refreshBundles(true).catch(() => {});
  });
  // Moving between list, overview, assets and form puts keyboard focus on the new heading.
  $effect(() => {
    void view;
    void name;
    if (!loading) void tick().then(() => root?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true }));
  });

  async function write(body: ReturnType<typeof projectChange> | { unset: string[] }) {
    busy = true;
    failure = "";
    try {
      const result = await apiPost("/config/projects", body);
      await load();
      return result.saved !== false ? "saved" : "unchanged";
    } catch (cause) {
      failure = (cause as ApiError).message;
      return "failed";
    } finally {
      busy = false;
    }
  }
  async function save(body: ReturnType<typeof projectChange>, saved: string): Promise<boolean> {
    const old = row?.name;
    const outcome = await write(body);
    if (outcome === "failed") return false;
    // Back to the old name's pages lands on the renamed project, not on "Project not found".
    if (old && old !== saved) workspace.renamedProjects[old] = saved;
    showToast(
      outcome === "unchanged"
        ? { kind: "info", title: "No changes to save" }
        : {
            title: adding
              ? `Added project “${saved}”`
              : old && old !== saved
                ? `Renamed project “${old}” to “${saved}”`
                : `Saved project “${saved}”`,
          },
    );
    await navigate(`/projects/${enc(saved)}`, true);
    return true;
  }
  async function remove(): Promise<boolean> {
    if (!row) return true;
    const removed = row.name;
    if ((await write({ unset: [removed] })) === "failed") return false;
    showToast({ title: `Removed project “${removed}”`, detail: "Its bundles and assets are unchanged." });
    await navigate("/projects", true);
    return true;
  }
  // A page of a project that was renamed in this session opens the new name instead.
  $effect(() => {
    const renamed = name && !loading && !row ? workspace.renamedProjects[name] : "";
    if (renamed)
      void navigate(
        sub === "assets" || sub === "asset"
          ? `/projects/${enc(renamed)}/${sub}${query.size ? `?${query}` : ""}`
          : `/projects/${enc(renamed)}`,
        true,
      );
  });
  const returnTo = $derived(query.get("returnTo") || `/projects/${enc(name)}/assets`);
  const assetRef = $derived(query.get("ref") ?? "");
  // The way the reader was reached, so the crumbs are the same for every asset: the bundle only when the list was one.
  const assetBundle = $derived(new URLSearchParams(returnTo.split("?")[1] ?? "").get("bundle") ?? "");
</script>

<div class="projects" bind:this={root}>
  {#if loading && !config}
    <PageHeader title={name || "Projects"} />
    <Loading label="Loading projects…" />
  {:else if loadError && !config}
    <PageHeader title={name || "Projects"} />
    <ErrorBlock title="Projects could not load" error={loadError} retry={load} />
  {:else if view === "list"}
    <ProjectList projects={rows} warnings={config?.projectWarnings ?? []} configPath={config?.path ?? ""} />
  {:else if view === "add"}
    <PageHeader title="Add a project" crumbs={[all]} />
    <ProjectForm
      original={null}
      bundles={bundleInfo}
      existing={rows.map((r) => r.name)}
      defaultTarget={workspace.defaultWriteTarget}
      {busy}
      {failure}
      cancelHref="/projects"
      save={(body, saved) => save(body, saved)}
      remove={async () => true}
    />
  {:else if view === "missing"}
    <PageHeader title="Project not found" crumbs={[all]} />
    <Empty text={`There is no project named “${name}”. It may have been renamed or removed.`} />
  {:else if row && view === "edit"}
    <PageHeader title={`Edit ${row.name}`} crumbs={[all, own]} />
    {#key row.name}<ProjectForm
        original={row}
        bundles={bundleInfo}
        existing={rows.map((r) => r.name)}
        defaultTarget={workspace.defaultWriteTarget}
        {busy}
        {failure}
        cancelHref={`/projects/${enc(row.name)}`}
        save={(body, saved) => save(body, saved)}
        {remove}
      />{/key}
  {:else if row && view === "assets"}
    {#key row.name + "|" + query}<ProjectAssets {row} {query} />{/key}
  {:else if row && view === "asset"}
    <Crumbs crumbs={[all, own, { label: assetBundle || "Assets", href: appHref(returnTo) }]} />
    {#key assetRef}<LibraryAsset
        ref={assetRef}
        query={new URLSearchParams()}
        {returnTo}
        bundles={workspace.bundles}
        mode="search"
        hideBack
      />{/key}
  {:else if row}
    <ProjectOverview {row} bundles={workspace.bundles} />
  {/if}
</div>
