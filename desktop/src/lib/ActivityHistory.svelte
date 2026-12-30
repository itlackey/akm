<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Source history: the commits of one bundle's Git repository.
  import { onDestroy, tick, untrack } from "svelte";
  import { api, appHref, type GetResult } from "./client";
  import { plural } from "./format";
  import { navigate } from "./navigation";
  import { workspace } from "./state/workspace.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";

  let { query, onload }: { query: URLSearchParams; onload: () => void } = $props();
  const STEP = 50;
  /** The most commits akm gives at once. */
  const LIMIT = 200;
  const asked = $derived(query.get("bundle") ?? "");
  const q = $derived(query.get("q") ?? "");
  /** The files of a commit that are listed before the rest is counted. */
  const FILES = 3;
  /** The commits whose files are all listed: the address has them, so a reload and Back find them so. */
  const opened = $derived(query.getAll("commit"));
  let changes = $state.raw<GetResult<"/changes"> | null>(null),
    error = $state<unknown>(null),
    typed = $state(""),
    shown = $state(STEP),
    list = $state<HTMLOListElement>(),
    generation = 0;
  $effect(() => {
    typed = q;
    shown = STEP;
  });
  const words = $derived(q.trim().toLowerCase());
  const commits = $derived(
    (changes?.commits ?? []).filter((commit) =>
      [commit.subject, commit.author, commit.sha, ...commit.paths].some((value) => value.toLowerCase().includes(words)),
    ),
  );

  export async function load() {
    const mine = ++generation;
    error = null;
    try {
      const next = await api("/changes", { limit: String(LIMIT), ...(asked ? { bundle: asked } : {}) });
      if (mine !== generation) return;
      const first = !changes;
      changes = next;
      onload();
      const at = commits.findIndex((commit) => opened.includes(commit.sha));
      if (!first || at < 0) return;
      shown = Math.max(shown, at + 1);
      await tick();
      list?.children[at]?.scrollIntoView({ block: "nearest" });
    } catch (cause) {
      if (mine === generation) error = cause;
    }
  }
  $effect(() => {
    void asked;
    untrack(() => {
      changes = null;
      void load();
    });
  });
  onDestroy(() => {
    generation++;
  });
  function show(change: { bundle?: string; q?: string }) {
    const params = new URLSearchParams(
      Object.entries({ bundle: asked, q: typed.trim(), ...change }).filter(([, value]) => value),
    );
    void navigate(`/activity/history${params.size ? `?${params}` : ""}`);
  }
  /** Listing all the files of a commit is no step of its own, so the address changes in place. */
  function listAll(sha: string) {
    const params = new URLSearchParams(query);
    params.append("commit", sha);
    void navigate(`/activity/history${params.size ? `?${params}` : ""}`, true);
  }
</script>

<div>
  <h2 class="sr-only">{changes ? `History of ${changes.bundle}` : asked ? `History of ${asked}` : "History"}</h2>
  <form
    class="toolbar"
    role="search"
    aria-label="Search the history"
    onsubmit={(event) => {
      event.preventDefault();
      show({});
    }}
  >
    {#if workspace.bundles.length > 1}<label
        ><span class="sr-only">Bundle</span><select
          value={asked || (changes?.bundle ?? "")}
          onchange={(event) => show({ bundle: event.currentTarget.value })}
          >{#each workspace.bundles as bundle (bundle.name)}<option>{bundle.name}</option>{/each}</select
        ></label
      >{/if}
    {#if changes?.git !== false}<label class="words"
        ><span class="sr-only">Subject, author or file</span><input
          type="search"
          placeholder="Subject, author or file"
          bind:value={typed}
        /></label
      ><button class="btn-secondary">Search</button>{/if}
  </form>
  {#if error}<ErrorBlock title="The history could not load" {error} retry={load} />{:else if !changes}<Loading
      label="Loading the history…"
      rows={12}
    />{:else if !changes.git}<Empty
      text="This bundle is not in Git, so past versions are not kept."
    />{:else if changes.error}<ErrorBlock
      title="The history could not load"
      error={changes.error}
      retry={load}
    />{:else if !commits.length}<Empty
      text={changes.commits.length ? `No commit matches “${q}”.` : "There are no commits yet."}
      >{#if q}<button type="button" class="btn-secondary" onclick={() => show({ q: "" })}>Show all commits</button
        >{/if}</Empty
    >{:else}
    <ol class="row-list" bind:this={list}>
      {#each commits.slice(0, shown) as commit (commit.sha)}<li>
          <div>
            <h3>{commit.subject}</h3>
            <p class="row-more">by {commit.author} <code title={commit.sha}>{commit.shortSha}</code></p>
          </div>
          {#if commit.pathCount}{@const all = opened.includes(commit.sha)}
            <div class="files">
              <ul class="plain" aria-label={plural(commit.pathCount, "file")}>
                {#each all ? commit.paths : commit.paths.slice(0, FILES) as path (path)}<li class="mono" title={path}>
                    {path}
                  </li>{/each}
              </ul>
              {#if !all && commit.paths.length > FILES}<button
                  type="button"
                  class="btn-link"
                  aria-label={`and ${commit.pathCount - FILES} more files of ${commit.subject}`}
                  onclick={() => listAll(commit.sha)}>and {commit.pathCount - FILES} more</button
                >{:else if commit.pathCount > commit.paths.length}<p class="muted">
                  and {commit.pathCount - commit.paths.length} more
                </p>{/if}
            </div>{/if}
          <Time value={commit.time} />
        </li>{/each}
    </ol>
    <ShowMore bind:shown total={commits.length} step={STEP} one="commit" />
    {#if changes.commits.length === LIMIT}<p class="muted">
        This is the newest {LIMIT} commits.
        <a href={appHref(`/library/files?${new URLSearchParams({ bundle: changes.bundle })}`)}
          >Open the files of {changes.bundle}</a
        > to see the history of one file.
      </p>{/if}
  {/if}
</div>

<style>
  .toolbar {
    margin-block-end: var(--space-3);
  }
  .toolbar :is(label, select) {
    max-inline-size: 100%;
  }
  .words input {
    inline-size: 16rem;
  }
  .row-list > li {
    display: grid;
    gap: var(--space-1) var(--space-6);
  }
  .row-list > li > * {
    min-inline-size: 0;
  }
  .row-list > li > :global(time) {
    color: var(--muted);
  }
  .files li {
    overflow: hidden;
    color: var(--muted);
    font-size: var(--text-s);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .files p {
    margin: 0;
  }
  .files button {
    min-block-size: var(--target-min);
  }
  /* What was done and by whom, the files, and when. */
  @container page (width >= 48rem) {
    .row-list > li {
      grid-template-columns: minmax(0, 6fr) minmax(0, 5fr) 6.5rem;
      padding-block: var(--space-3);
    }
    .row-list > li > :global(time) {
      grid-column: 3;
      grid-row: 1;
      text-align: end;
    }
  }
  @media (width < 48rem) {
    .files button {
      min-block-size: var(--control-height);
    }
    .words {
      flex: 1 1 6rem;
    }
    .words input {
      min-inline-size: 0;
      inline-size: 100%;
    }
  }
</style>
