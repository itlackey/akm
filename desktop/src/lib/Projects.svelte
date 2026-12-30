<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { explain } from "./messages";
  import { tick } from "svelte";
  import type { Answer } from "./answers.svelte";
  import { apiPost, type GetResult, appHref } from "./client";
  import { navigate, stillHere } from "./navigation";
  import Icon from "./Icon.svelte";
  import ProjectForm from "./ProjectForm.svelte";
  import ProjectList from "./ProjectList.svelte";
  import ProjectOverview from "./ProjectOverview.svelte";
  import Beside from "./ui/Beside.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import { formSource } from "./ui/form-source.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Unread from "./ui/Unread.svelte";
  import {
    projectRows,
    type Overview,
    type ProjectRow,
    type projectChange,
    type RuleChoices,
    withoutProject,
  } from "./projects-model";
  import { workspace } from "./state/workspace.svelte";
  import { showToast } from "./state/toasts.svelte";

  let {
    name,
    query,
    config,
    overview,
    rules,
  }: {
    name: string;
    query: URLSearchParams;
    config: Answer<GetResult<"/config">>;
    /** What the bundles of the open project hold. */
    overview?: Answer<Overview>;
    /** The rules the open form offers. */
    rules?: Answer<RuleChoices>;
  } = $props();

  let busy = $state(false),
    failure = $derived.by((): unknown => (void name, null)),
    root = $state<HTMLElement>();

  const known = $derived(config.current);
  const ready = $derived(known !== undefined);
  const rows = $derived(projectRows(known?.config.projects, known?.localProjects ?? []));
  const named = (one: string) => rows.find((r) => r.name === one);
  // A renamed project stays on screen while its address changes.
  const row = $derived<ProjectRow | undefined>(named(name) ?? named(workspace.renamedProjects[name] ?? ""));
  const source = formSource(() => row);
  const adding = $derived(!name && query.has("add"));
  const bundleInfo = $derived(workspace.bundles.map((b) => ({ name: b.name, writeBlocker: b.writeBlocker })));
  const view = $derived(adding ? "add" : !name ? "list" : row ? "project" : "missing");
  const enc = encodeURIComponent;
  const all = { label: "Projects", href: appHref("/projects") };
  const heading = $derived({
    level: 2 as const,
    title: adding ? "Add a project" : name,
    crumbs: [all],
  });

  // An address of a project that was renamed in this session leads to its new name.
  $effect(() => {
    if (row && row.name !== name) void navigate(`/projects/${enc(row.name)}`, true);
  });
  // Moving between the list and a project puts keyboard focus on the new heading.
  $effect(() => {
    void view;
    void name;
    if (ready)
      void tick().then(() =>
        root?.querySelector<HTMLElement>(view === "list" ? "h1" : "h2")?.focus({ preventScroll: true }),
      );
  });

  async function save(body: ReturnType<typeof projectChange>, saved: string) {
    const old = row?.name;
    const renamed = old && old !== saved;
    const [creating, here, answers] = [adding, stillHere(), [config, overview, rules]];
    let unchanged: boolean;
    busy = true;
    failure = null;
    try {
      unchanged = (await apiPost("/config/projects", body)).saved === false;
    } catch (cause) {
      if (here()) failure = cause;
      else showToast({ kind: "error", title: `Project “${saved}” not saved`, detail: explain(cause).message });
      return;
    } finally {
      busy = false;
    }
    showToast(
      unchanged
        ? { kind: "info", title: "No changes to save" }
        : {
            title: creating
              ? `Project “${saved}” added`
              : renamed
                ? `Project “${old}” renamed to “${saved}”`
                : `Project “${saved}” saved`,
          },
    );
    // Its page, and Back to the old name's pages, open the renamed project once akm lists it.
    if (renamed) workspace.renamedProjects[old] = saved;
    await Promise.all((renamed ? [answers[0]] : answers).map((answer) => answer?.refresh()));
    if (creating && here()) await navigate(`/projects/${enc(saved)}`, true);
    // The save bar goes once there is nothing to save, and the focus with it.
    await tick();
    if (document.activeElement === document.body)
      root?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }
  /** Throws when akm refuses, so that the dialog that asked shows why. */
  async function remove() {
    if (!row) return;
    const removed = row.name;
    const [here, answer] = [stillHere(), config];
    await apiPost("/config/projects", { unset: [removed] });
    if (here()) await navigate("/projects", true);
    // It leaves the list at once; akm's next answer confirms it.
    if (answer.current) answer.current = withoutProject(answer.current, removed);
    showToast({ title: `Project “${removed}” removed` });
    void answer.refresh();
  }
</script>

<div bind:this={root}>
  <PageHeader title="Projects">
    {#snippet actions()}{#if rows.length && !adding}<a class="btn" href={appHref("/projects?add")}
          ><Icon name="plus" /> <span class="sr-only-phone">Add project</span></a
        >{/if}{/snippet}
  </PageHeader>
  {#if known && config.error}<ErrorBlock
      title="Projects could not load"
      error={config.error}
      retry={() => config.refresh()}
    />{/if}
  {#if !known}
    <Unread answer={config} title="Projects could not load" label="Loading projects…" rows={4} />
  {:else if view === "list"}
    <ProjectList projects={rows} warnings={known.projectWarnings ?? []} defaultTarget={workspace.defaultWriteTarget} />
  {:else}
    <Beside
      label="Projects"
      roomy
      items={rows.map((r) => ({
        href: appHref(`/projects/${enc(r.name)}`),
        title: r.name,
        note: r.entry.paths?.[0],
        current: r === row,
      }))}
    >
      {#if view === "add"}
        <PageHeader {...heading} />
        <ProjectForm
          original={null}
          bundles={bundleInfo}
          existing={rows.map((r) => r.name)}
          defaultTarget={workspace.defaultWriteTarget}
          {rules}
          {busy}
          {failure}
          {save}
        />
      {:else if view === "missing" && !config.error}
        <PageHeader level={2} title="Project not found" crumbs={[all]} />
        <Empty text={`There is no project named “${name}”. It may have been renamed or removed.`} />
      {:else if row}
        {#key row.name}<ProjectOverview {row} {overview} {remove}>
            {#snippet form(about)}{#key source.value}{#if source.value}<ProjectForm
                    original={source.value}
                    bundles={bundleInfo}
                    existing={rows.map((r) => r.name)}
                    defaultTarget={workspace.defaultWriteTarget}
                    {rules}
                    {busy}
                    {failure}
                    {about}
                    {save}
                  />{/if}{/key}{/snippet}
          </ProjectOverview>{/key}
      {/if}
    </Beside>
  {/if}
</div>
