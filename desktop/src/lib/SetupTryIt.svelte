<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import { api, appHref, title } from "./client";
  import { plural } from "./format";
  import Icon from "./Icon.svelte";
  import SetupStep from "./SetupStep.svelte";
  import AgentMark from "./ui/AgentMark.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import { rowLinks } from "./ui/row-links";
  import { checkPrompt, searchCount, type AgentCard } from "./setup-model";
  import { localSearchResults, type SearchHit } from "./library-model";
  import { openAsset } from "./navigation";
  import { workspace } from "./state/workspace.svelte";

  let { connected, open = $bindable() }: { connected: AgentCard[]; open: string } = $props();
  const TIPS_AFTER_MS = 120_000;
  // The text of a field the person is in wins over the sample, which can arrive after they went there.
  let typed = $state<string>(),
    sampleQuery = $state(""),
    hits = $state<SearchHit[] | null>(null),
    /** What the search found, in words. */
    said = $state(""),
    searchError = $state(""),
    searching = $state(false),
    /** A search from here had results. */
    found = $state(false),
    copied = $state(""),
    baseline = $state<number | null>(null),
    latest = $state<number | null>(null),
    seenAt = $state(""),
    tips = $state(false),
    field = $state<HTMLInputElement>();

  const query = $derived(typed ?? (sampleQuery || "deploy"));
  const library = $derived(!workspace.unconfigured);
  const isOpen = $derived(open === "setup-try");
  const observed = $derived(baseline !== null && latest !== null && latest > baseline);

  async function search() {
    if (searching) return;
    searching = true;
    searchError = "";
    const asked = query;
    try {
      const result = localSearchResults(await api("/search", { q: asked, limit: "5" }));
      hits = result.hits;
      found ||= hits.length > 0;
      const total = Math.max(result.total ?? 0, hits.length);
      const more = total > hits.length ? ` These are the first ${hits.length}.` : "";
      said = hits.length
        ? `Found ${plural(total, "asset")} for “${asked}”.${more}`
        : `Nothing matches “${asked}”. Try another word, or add the starter bundle in step 1.`;
    } catch (cause) {
      hits = null;
      said = "";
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
  /** A sample query from what the library holds, so the first search is likely to find something. */
  async function sample() {
    if (sampleQuery) return;
    const first = await api("/search", { q: "", limit: "1" }).catch(() => null);
    const hit = first?.hits?.[0];
    if (hit) sampleQuery = title(hit).split(/\s+/).slice(0, 2).join(" ");
  }
  // Only while the step is open: nothing is asked of a library that is not there, or for a check nobody is making.
  $effect(() => {
    if (!isOpen || !library) return;
    untrack(() => void sample());
    void poll();
    const timer = setInterval(() => void poll(), 3000);
    const late = setTimeout(() => (tips = true), TIPS_AFTER_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(late);
    };
  });
</script>

<SetupStep
  id="setup-try"
  number={3}
  title="Check that it works"
  status={observed ? "Your agent reached akm" : found ? "Search works" : ""}
  done={observed || found}
  bind:open
>
  {#if !library}<p class="muted">Create your library first.</p>{:else}
    <form
      class="field"
      onsubmit={(event) => {
        event.preventDefault();
        if (query.trim()) void search();
        else field?.focus();
      }}
    >
      <label class="field-label" for="setup-query">Search your library</label>
      <div class="field-control">
        <input
          id="setup-query"
          type="search"
          bind:this={field}
          bind:value={() => query, (value) => (typed = value)}
          onfocus={() => (typed ??= query)}
          autocomplete="off"
        />
        <!-- Not `disabled`: the button keeps the focus while it works. -->
        <button aria-disabled={searching}><Icon name="search" />Search</button>
      </div>
    </form>
    {#if searchError}<ErrorBlock title="The search did not run" error={searchError} />{/if}
    <!-- The region is always there, so what the search found is announced. -->
    <div role="status">
      {#if said}<p class="muted said">{said}</p>{/if}
    </div>
    {#if hits?.length}
      <ul class="hits row-list" aria-label="Search results" {@attach rowLinks}>
        {#each hits as hit}<li>
            <a href={openAsset(hit.ref)}>{title(hit)}</a>
            <span class="row-more">{hit.ref}</span>
          </li>{/each}
      </ul>{/if}

    <h3>Ask your agent</h3>
    {#if connected.length}
      <p>Paste this into a new session. When the search reaches akm, it shows here.</p>
      <ul class="row-list prompts">
        {#each connected as card (card.id)}
          {@const prompt = checkPrompt(card.id, query)}
          <li>
            <AgentMark agent={card.id} name={card.name} />
            <code>{prompt}</code>
            <button
              class="btn-secondary"
              aria-label="{copied === card.id ? 'Copied' : 'Copy'} the prompt for {card.name}"
              onclick={() => copy(card.id, prompt)}
            >
              <Icon name={copied === card.id ? "check" : "copy"} />{copied === card.id ? "Copied" : "Copy"}
            </button>
          </li>
        {/each}
      </ul>
      {#if observed}
        <p class="notice notice-ok" role="status">A search reached akm at {seenAt}.</p>
      {:else if tips}
        <div class="notice notice-warn" role="status">
          <p>No search has reached akm yet. Try these:</p>
          <ul>
            <li>Restart the agent, or open a new session, so it loads the plugin.</li>
            <li>In Codex, run <code>/hooks</code> and trust the two akm hooks.</li>
            <li>For Claude Code and Codex, make sure Bun is installed.</li>
          </ul>
        </div>
      {:else}<p class="muted waiting" role="status">
          <span class="spinner" aria-hidden="true"></span>Waiting for a search from an agent…
        </p>{/if}
    {:else}
      <p class="muted">Connect an agent in step 2 to check that it reaches your library.</p>
    {/if}
    <div class="btn-row at-end end">
      <a class="btn btn-secondary" href={appHref("/library/search")}>Open your library</a>
    </div>
  {/if}
</SetupStep>

<style>
  .said {
    margin-block: var(--space-3) 0;
  }
  .hits {
    margin-block: var(--space-3) 0;
    & li {
      display: grid;
      overflow-wrap: anywhere;
    }
  }
  h3 {
    margin-block: var(--space-6) var(--space-2);
  }
  .prompts {
    margin-block: var(--space-3) var(--space-4);
    & li {
      display: grid;
      grid-template-columns: 8rem minmax(0, 1fr) auto;
      gap: var(--space-2) var(--space-3);
      align-items: center;
    }
    & code {
      overflow-wrap: anywhere;
    }
  }
  .waiting {
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }
  .end {
    margin-block-start: var(--space-5);
  }
  @media (width < 48rem) {
    .prompts li {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .prompts code {
      grid-column: 1 / -1;
      grid-row: 2;
    }
  }
</style>
