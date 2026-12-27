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
  import PageHeader from "./ui/PageHeader.svelte";
  import { rowLinks } from "./ui/row-links";
  import { projectFacts, type ProjectRow } from "./projects-model";

  let { projects, warnings }: { projects: ProjectRow[]; warnings: string[] } = $props();
</script>

{#snippet add()}<a class="btn" href={appHref("/projects?add")}><Icon name="plus" /> Add project</a>{/snippet}
<PageHeader title="Projects">
  {#snippet actions()}{#if projects.length}{@render add()}{/if}{/snippet}
</PageHeader>
{#if warnings.length}<Notice tone="warn" title="Some projects in config.json could not be read">
    <ul>
      {#each warnings as warning}<li>{warning}</li>{/each}
    </ul>
    <p>Saving a project here fixes its entry.</p>
  </Notice>{/if}
{#if !projects.length}<Empty text="No projects yet. A project tells akm what to read and write in a folder you work in."
    >{@render add()}</Empty
  >{:else}<div class="table-wrap">
    <table {@attach rowLinks}>
      <caption>Projects</caption>
      <thead><tr><th scope="col">Project</th><th scope="col">Own settings</th></tr></thead>
      <tbody>
        {#each projects as { name, entry, inherited } (name)}
          {@const [folder, ...more] = entry.paths ?? []}
          <tr>
            <th scope="row">
              <span class="badges"
                ><a href={appHref(`/projects/${encodeURIComponent(name)}`)}>{name}</a>
                {#if inherited}<span class="badge">Inherited</span>{/if}</span
              >
              <span class="folder small"
                >{#if folder}<span class="mono">{folder}</span
                  >{#if more.length}{` and ${plural(more.length, "more folder")}`}{/if}{:else}No folder{/if}</span
              >
            </th>
            <td class="muted">{projectFacts(entry)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>{/if}

<style>
  .folder {
    display: block;
    color: var(--muted);
    font-weight: normal;
    overflow-wrap: anywhere;
  }
  td {
    inline-size: 45%;
  }
</style>
