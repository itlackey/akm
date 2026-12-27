<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { api, title } from "./client";
  import Icon from "./Icon.svelte";
  import AgentMark from "./ui/AgentMark.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import { checkPrompt, searchCount, type AgentCard } from "./setup-model";
  import { localSearchResults, type SearchHit } from "./library-model";

  let { connected }: { connected: AgentCard[] } = $props();
  const TIPS_AFTER_MS = 120_000;
  let query = $state("deploy"),
    hits = $state<SearchHit[] | null>(null),
    searchError = $state(""),
    searching = $state(false),
    copied = $state(""),
    baseline = $state<number | null>(null),
    latest = $state<number | null>(null),
    seenAt = $state(""),
    tips = $state(false);

  const observed = $derived(baseline !== null && latest !== null && latest > baseline);

  async function search() {
    searching = true;
    searchError = "";
    try {
      hits = localSearchResults(await api("/search", { q: query, limit: "5" })).hits;
    } catch (cause) {
      searchError = (cause as Error).message;
    } finally {
      searching = false;
    }
  }
  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = id;
    } catch {
      copied = "";
    }
  }
  /** Searches so far today. The baseline is the first reading, so a search made before this page opened is not counted. */
  async function poll() {
    try {
      const retrieval = await api("/retrieval", { since: "1d" });
      latest = searchCount(retrieval.available ? retrieval : null);
      baseline ??= latest;
      if (observed && !seenAt) seenAt = new Date().toLocaleTimeString();
    } catch {
      /* The next poll tries again; nothing is claimed in the meantime. */
    }
  }
  onMount(() => {
    // A sample query from what the library holds, so the first search is likely to find something.
    void api("/search", { q: "", limit: "1" })
      .then((first) => {
        const hit = first.hits?.[0];
        if (hit) query = title(hit).split(/\s+/).slice(0, 2).join(" ");
      })
      .catch(() => undefined);
    void poll();
    const timer = setInterval(() => void poll(), 3000);
    const late = setTimeout(() => (tips = true), TIPS_AFTER_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(late);
    };
  });
</script>

<section class="setup-step" id="setup-try" aria-labelledby="setup-try-title">
  <div class="step-head">
    <h2 id="setup-try-title">3. Try it</h2>
  </div>
  <form
    class="search"
    onsubmit={(event) => {
      event.preventDefault();
      void search();
    }}
  >
    <label class="field-label" for="setup-query">Search your library</label>
    <div class="field-control">
      <input id="setup-query" type="search" bind:value={query} autocomplete="off" />
      <button disabled={searching || !query.trim()}><Icon name="search" />Search</button>
    </div>
  </form>
  {#if searchError}<ErrorBlock title="The search did not run" error={searchError} />{/if}
  {#if hits}
    {#if hits.length}
      <ul class="hits" aria-label="Search results">
        {#each hits as hit}<li>
            <strong>{title(hit)}</strong> <span class="muted small mono">{hit.ref}</span>
          </li>{/each}
      </ul>
    {:else}<Empty text={`Nothing matches “${query}”. Try another word, or add the starter bundle in step 1.`} />{/if}
  {/if}

  {#if connected.length}
    <h3>Ask your agent</h3>
    <p>Paste this into a new session. When the search reaches akm, it shows here.</p>
    {#each connected as card (card.id)}
      <div class="prompt">
        <AgentMark agent={card.id} name={card.name} />
        <code>{checkPrompt(card.id, query)}</code>
        <button class="btn-secondary" onclick={() => copy(card.id, checkPrompt(card.id, query))}
          ><Icon name="copy" />{copied === card.id ? "Copied" : "Copy"}</button
        >
      </div>
    {/each}
    {#if observed}
      <p class="notice notice-ok" role="status">
        A search reached akm at {seenAt}.
      </p>
    {:else if tips}
      <div class="notice notice-warn" role="status">
        <p>No search has reached akm yet. Try these:</p>
        <ul>
          <li>Restart the agent, or open a new session, so it loads the plugin.</li>
          <li>In Codex, run <code>/hooks</code> and trust the two akm hooks.</li>
          <li>For Claude Code and Codex, make sure Bun is installed.</li>
        </ul>
      </div>
    {:else}<p class="muted small" role="status">Waiting for a search from an agent…</p>{/if}
  {:else}
    <p class="muted">Connect an agent in step 2 to check that it reaches your library.</p>
  {/if}
</section>

<style>
  .hits {
    margin: var(--space-4) 0;
    padding-inline-start: var(--space-4);
    display: grid;
    gap: var(--space-2);
  }
  .prompt {
    display: grid;
    grid-template-columns: 110px minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-3);
    margin: var(--space-3) 0;
  }
  .prompt code {
    overflow-wrap: anywhere;
  }
  @media (width < 48rem) {
    .prompt {
      grid-template-columns: 1fr;
    }
  }
</style>
