<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Source history: the commits of one bundle's Git repository.
  import { onDestroy, tick, untrack } from "svelte";
  import { appHref, type GetResult } from "./client";
  import { plural } from "./format";
  import { navigate } from "./navigation";
  import { known, reread } from "./state/answers";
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
  /** The commits whose files are open: the address has them, so a reload and Back find them open. */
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
      const next = await known("/changes", { limit: String(LIMIT), ...(asked ? { bundle: asked } : {}) });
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
  reread(load);
  onDestroy(() => {
    generation++;
  });
  function show(change: { bundle?: string; q?: string }) {
    const params = new URLSearchParams(
      Object.entries({ bundle: asked, q: typed.trim(), ...change }).filter(([, value]) => value),
    );
    void navigate(`/activity/history${params.size ? `?${params}` : ""}`);
  }
  /** Opening a commit is no step of its own, so the address changes in place. */
  function keep(sha: string, open: boolean) {
    if (open === opened.includes(sha)) return;
    const params = new URLSearchParams(query);
    params.delete("commit");
    for (const one of open ? [...opened, sha] : opened.filter((other) => other !== sha)) params.append("commit", one);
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
          <div class="commit-head">
            <h3>{commit.subject}</h3>
            <Time value={commit.time} />
          </div>
          <p class="row-more">by {commit.author} <code title={commit.sha}>{commit.shortSha}</code></p>
          {#if commit.pathCount}<details
              open={opened.includes(commit.sha)}
              ontoggle={(event) => keep(commit.sha, event.currentTarget.open)}
            >
              <summary>{plural(commit.pathCount, "file")}</summary>
              <ul class="plain">
                {#each commit.paths as path (path)}<li class="mono wrap">{path}</li>{/each}
              </ul>
              {#if commit.pathCount > commit.paths.length}<p class="muted">
                  And {plural(commit.pathCount - commit.paths.length, "more file", "more files")}.
                </p>{/if}
            </details>{/if}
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
  .words input {
    inline-size: 16rem;
  }
  .commit-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-1) var(--space-3);
  }
  .commit-head :global(time) {
    color: var(--muted);
  }
  /* One line for each commit: what, who, which files, when. The files open in their own column. */
  @container page (width >= 60rem) {
    .row-list li:has(> .commit-head) {
      display: grid;
      grid-template-columns: minmax(0, 5fr) minmax(0, 3fr) minmax(0, 4fr) 8rem;
      align-items: baseline;
      gap: var(--space-4);
    }
    .commit-head {
      display: contents;
    }
    .commit-head :global(time) {
      grid-area: 1 / 4;
      text-align: end;
    }
    .row-more {
      grid-area: 1 / 2;
      margin: 0;
    }
    details {
      grid-area: 1 / 3;
      margin: 0;
    }
  }
  details li {
    font-size: var(--text-s);
  }
  @media (width < 48rem) {
    .words {
      flex: 1 1 6rem;
    }
    .words input {
      min-inline-size: 0;
      inline-size: 100%;
    }
  }
</style>
