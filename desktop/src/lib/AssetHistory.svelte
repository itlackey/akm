<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { untrack } from "svelte";
  import Diff from "./Diff.svelte";
  import { libraryRead } from "./library-model";
  import type { History } from "./types";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";
  let {
    ref,
    revision,
    href,
  }: {
    ref: string;
    /** The version whose change is open. */
    revision: string;
    /** Opens a version; "" closes it. */
    href: (revision: string) => string;
  } = $props();
  let history = $state<History | null>(null),
    opened = $state(""),
    shown = $state(50),
    error = $state<unknown>(null);
  let controller: AbortController | undefined;
  $effect(() => {
    void ref;
    void revision;
    untrack(() => void load());
    return () => controller?.abort();
  });
  async function load() {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const wanted = revision;
    error = null;
    try {
      const read = await libraryRead("/asset/history", { ref, revision: wanted, limit: "200" }, signal);
      if (signal.aborted) return;
      history = read;
      opened = wanted;
    } catch (cause) {
      if (!signal.aborted) error = cause;
    }
  }
</script>

{#if error || history?.error}<ErrorBlock
    title="The history could not load"
    error={error || history?.error}
    retry={load}
  />
{:else if !history}<Loading label="Loading the history…" />
{:else if !history.available}<Empty text="This bundle is not in Git, so past versions are not kept." />
{:else if !history.commits.length}<Empty text="This file has not been committed yet." />
{:else}<ul class="row-list versions">
    {#each history.commits.slice(0, shown) as commit (commit.sha)}
      <li>
        <a href={href(commit.sha === revision ? "" : commit.sha)} aria-expanded={commit.sha === revision}
          ><span class="subject">{commit.subject}</span><span class="who"
            ><Time value={commit.time} /> by {commit.author}</span
          ><span class="mono">{commit.sha.slice(0, 8)}</span></a
        >
        {#if commit.sha === revision}{#if opened === commit.sha && history.diff}<div class="change">
              <Diff
                before={history.diff.before}
                after={history.diff.after}
                beforeLabel="Before"
                afterLabel="After"
                unified={history.diff.unified ?? ""}
                truncated={history.diff.truncated ?? false}
              />
            </div>{:else}<Loading label="Loading the change…" rows={2} />{/if}{/if}
      </li>{/each}
  </ul>
  {#if history.commits.length > 50}<ShowMore bind:shown total={history.commits.length} one="version" />{/if}{/if}

<style>
  /* The row is the link, so the padding is the link's. */
  .versions > li {
    padding-block: 0;
  }
  a {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--space-4);
    padding-block: var(--space-2);
    &:hover {
      text-decoration: none;
      background: var(--surface-2);
      box-shadow:
        calc(-1 * var(--space-3)) 0 var(--surface-2),
        var(--space-3) 0 var(--surface-2);
    }
  }
  .subject {
    flex: 1 1 20rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  .who,
  .mono {
    color: var(--muted);
    font-weight: normal;
  }
  .change {
    padding: var(--space-2) 0 var(--space-4);
  }
</style>
