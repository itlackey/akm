<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { filterLine, rulesLine, type ProjectRow } from "./projects-model";

  let { projects, warnings, configPath }: { projects: ProjectRow[]; warnings: string[]; configPath: string } = $props();
  const first = (row: ProjectRow) => row.entry.paths?.[0];
  const more = (row: ProjectRow) => (row.entry.paths?.length ?? 0) - 1;
  const reads = (row: ProjectRow) =>
    row.entry.from === undefined ? "Reads all enabled bundles" : `Reads ${[row.entry.from].flat().join(", ")}`;
</script>

<PageHeader title="Projects">
  {#snippet actions()}{#if projects.length}{@render add()}{/if}{/snippet}
</PageHeader>
{#snippet add()}<a class="btn" href={appHref("/projects?add")}><Icon name="plus" /> Add project</a>{/snippet}
{#if warnings.length}<Notice tone="warn" title="Some projects in config.json could not be read">
    <ul>
      {#each warnings as warning}<li>{warning}</li>{/each}
    </ul>
    <p>Saving a project here fixes its entry.</p>
  </Notice>{/if}
{#if !projects.length}<Empty text="No projects yet. A project tells akm what to read and write in a folder you work in."
    >{@render add()}</Empty
  >{:else}<p class="muted small">Saved in <span class="mono wrap">{configPath}</span></p>
  <div class="project-grid">
    {#each projects as project (project.name)}
      <article class="card project-card">
        <header class="card-head">
          <h2><a href={appHref(`/projects/${encodeURIComponent(project.name)}`)}>{project.name}</a></h2>
          {#if project.inherited}<span class="badge">Inherited</span>{/if}
        </header>
        <p class="mono wrap small">
          {#if first(project)}{first(project)}{#if more(project) > 0}{" "}<span class="muted sans"
                >+{more(project)} more</span
              >{/if}{:else}<span class="muted sans">No folders. Used only with --project.</span>{/if}
        </p>
        <p class="small">{reads(project)}</p>
        <p class="small">
          {project.entry.write?.bundle ? `Saves to ${project.entry.write.bundle}` : "Saves to the default bundle"}
        </p>
        <p class="muted small">{filterLine(project.entry)}</p>
        <p class="muted small">{rulesLine(project.entry)}</p>
      </article>
    {/each}
  </div>{/if}

<style>
  .project-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
    gap: var(--space-4);
    margin-block: var(--space-4);
  }
  .project-card {
    position: relative;
    display: grid;
    gap: var(--space-2);
    align-content: start;
    background: var(--surface);
    padding: var(--space-4);
    border: 1px solid var(--border);
  }
  .project-card p {
    margin: 0;
  }
  .project-card:hover {
    background: var(--surface-2);
  }
  .project-card:has(a:focus-visible) {
    outline: var(--focus-ring);
    outline-offset: var(--focus-offset);
  }
  .card-head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .card-head h2 {
    flex: 1;
    margin: 0;
    font-size: var(--text-l);
    overflow-wrap: anywhere;
  }
  /* One tab stop per card: the heading link covers the whole card. */
  .card-head a {
    color: var(--text);
    text-decoration: none;
  }
  .card-head a::after {
    content: "";
    position: absolute;
    inset: 0;
  }
  .card-head a:focus-visible {
    outline: none;
  }
  .sans {
    font-family: var(--font);
  }
</style>
