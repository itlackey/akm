<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { api, apiPost, type GetResult, appHref } from "./client";
  import { navigate } from "./navigation";
  import ProjectForm from "./ProjectForm.svelte";
  import ProjectList from "./ProjectList.svelte";
  import ProjectOverview from "./ProjectOverview.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { projectRows, type ProjectRow, type projectChange } from "./projects-model";
  import { refreshBundles, workspace } from "./state/workspace.svelte";
  import { showToast } from "./state/toasts.svelte";

  let { name = "", sub = "", query }: { name?: string; sub?: string; query: URLSearchParams } = $props();

  let config = $state<GetResult<"/config"> | null>(null);
  let loadError = $state<unknown>(null),
    loading = $state(true),
    busy = $state(false),
    failure = $state<unknown>(null),
    root = $state<HTMLElement>();

  const rows = $derived(projectRows(config?.config.projects, config?.localProjects ?? []));
  const row = $derived<ProjectRow | undefined>(rows.find((r) => r.name === name));
  const adding = $derived(!name && query.has("add"));
  const bundleInfo = $derived(workspace.bundles.map((b) => ({ name: b.name, writeBlocker: b.writeBlocker })));
  const view = $derived(adding ? "add" : !name ? "list" : !row ? "missing" : sub || "overview");
  const enc = encodeURIComponent;
  const all = { label: "Projects", href: appHref("/projects") };
  const own = $derived({ label: name, href: appHref(`/projects/${enc(name)}`) });
  // The title and the way back do not wait for the config, so they keep their place when it arrives.
  const heading = $derived({
    title: adding ? "Add a project" : !name ? "Projects" : sub ? `Edit ${name}` : name,
    crumbs: adding ? [all] : !name ? [] : sub ? [all, own] : [all],
  });

  async function load() {
    loading = true;
    loadError = null;
    try {
      config = await api("/config");
    } catch (cause) {
      loadError = cause;
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void load();
    void refreshBundles(true).catch(() => {});
  });
  // Moving between list, overview and form puts keyboard focus on the new heading, or on the filters a link asked for.
  $effect(() => {
    void view;
    void name;
    const filters = location.hash === "#filters";
    if (!loading)
      void tick().then(() =>
        root?.querySelector<HTMLElement>(filters ? "#filters input" : "h1")?.focus({ preventScroll: !filters }),
      );
  });

  async function write(body: ReturnType<typeof projectChange>) {
    busy = true;
    failure = null;
    try {
      const result = await apiPost("/config/projects", body);
      await load();
      return result.saved !== false ? "saved" : "unchanged";
    } catch (cause) {
      failure = cause;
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
              ? `Project “${saved}” added`
              : old && old !== saved
                ? `Project “${old}” renamed to “${saved}”`
                : `Project “${saved}” saved`,
          },
    );
    await navigate(`/projects/${enc(saved)}`, true);
    return true;
  }
  /** Throws when akm refuses, so that the dialog that asked shows why. */
  async function remove() {
    if (!row) return;
    const removed = row.name;
    await apiPost("/config/projects", { unset: [removed] });
    await load();
    showToast({ title: `Project “${removed}” removed` });
    await navigate("/projects", true);
  }
  // A page of a project that was renamed in this session opens the new name instead.
  $effect(() => {
    const renamed = name && !loading && !row ? workspace.renamedProjects[name] : "";
    if (renamed) void navigate(`/projects/${enc(renamed)}`, true);
  });
</script>

<div class="projects" bind:this={root}>
  {#if loading && !config}
    <PageHeader {...heading} />
    <Loading label="Loading projects…" />
  {:else if loadError && !config}
    <PageHeader {...heading} />
    <ErrorBlock title="Projects could not load" error={loadError} retry={load} />
  {:else if view === "list"}
    <ProjectList projects={rows} warnings={config?.projectWarnings ?? []} />
  {:else if view === "add"}
    <PageHeader {...heading} />
    <ProjectForm
      original={null}
      bundles={bundleInfo}
      existing={rows.map((r) => r.name)}
      defaultTarget={workspace.defaultWriteTarget}
      {busy}
      {failure}
      cancelHref="/projects"
      save={(body, saved) => save(body, saved)}
      remove={async () => {}}
    />
  {:else if view === "missing"}
    <PageHeader title="Project not found" crumbs={[all]} />
    <Empty text={`There is no project named “${name}”. It may have been renamed or removed.`} />
  {:else if row && view === "edit"}
    <PageHeader {...heading} />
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
  {:else if row}
    <ProjectOverview {row} />
  {/if}
</div>

<style>
  .projects {
    max-inline-size: var(--reading-max);
  }
</style>
