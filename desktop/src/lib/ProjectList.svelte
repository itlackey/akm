<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { plural } from "./format";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import Notice from "./ui/Notice.svelte";
  import { rowLinks } from "./ui/row-links";
  import { projectReads, type ProjectRow } from "./projects-model";

  let {
    projects,
    warnings,
    defaultTarget,
  }: {
    projects: ProjectRow[];
    warnings: string[];
    /** Where a project saves that names no bundle. */ defaultTarget: string;
  } = $props();
</script>

{#snippet folder(path: string | undefined, more: number)}{#if path}<span class="mono">
      {path}
    </span>{#if more}{` and ${plural(more, "more folder")}`}{/if}{:else}No folder{/if}{/snippet}
{#if warnings.length}<Notice tone="warn" title="Some projects in config.json could not be read">
    <ul>
      {#each warnings as warning}<li>{warning}</li>{/each}
    </ul>
    <p>Saving a project here fixes its entry.</p>
  </Notice>{/if}
{#if !projects.length}<Empty
    text="No projects yet. A project tells akm what to read and write in a folder you work in."
  >
    <a class="btn" href={appHref("/projects?add")}><Icon name="plus" /> Add project</a>
  </Empty>{:else}<div class="table-wrap">
    <table class="one-line" {@attach rowLinks}>
      <caption>Projects</caption>
      <thead>
        <tr>
          <th scope="col">Project</th><th scope="col" class="folder">Folder</th><th scope="col">Reads</th><th
            scope="col"
            class="saves"
          >
            Saves to
          </th>
        </tr>
      </thead>
      <tbody>
        {#each projects as { name, entry, inherited } (name)}
          {const [first, ...more] = $derived(entry.paths ?? [])}
          <tr>
            <th scope="row">
              <span class="badges">
                <a href={appHref(`/projects/${encodeURIComponent(name)}`)}>{name}</a>
                {#if inherited}<span class="badge">Inherited</span>{/if}
              </span>
              <span class="row-more under">{@render folder(first, more.length)}</span>
            </th>
            <td class="muted folder">{@render folder(first, more.length)}</td>
            <td class="muted">{projectReads(entry)}</td>
            <td class="muted saves">{entry.write?.bundle ?? defaultTarget}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>{/if}

<style>
  table {
    table-layout: fixed;
  }
  .folder,
  .saves {
    display: none;
  }
  .under {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @container page (width >= 60rem) {
    .under {
      display: none;
    }
    .folder,
    .saves {
      display: table-cell;
    }
    tr > :first-child {
      inline-size: 28%;
    }
    .saves {
      inline-size: 18%;
    }
  }
</style>
