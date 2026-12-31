<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Answer } from "./answers.svelte";
  import type { StateResult } from "./client";
  import Diff from "./Diff.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";
  import Unread from "./ui/Unread.svelte";
  let {
    answer,
    revision,
    href,
  }: {
    /** The versions, with the change of the open one. */
    answer: Answer<StateResult<"/asset/history">>;
    /** The version whose change is open. */
    revision: string;
    /** Opens a version; "" closes it. */
    href: (revision: string) => string;
  } = $props();
  // The versions stay while the change of another one is read.
  let last: StateResult<"/asset/history"> | undefined;
  const history = $derived((last = answer.current ?? (answer.error ? undefined : last)));
  const diff = $derived(answer.current?.diff);
  let shown = $state(50);
</script>

{#if history && (answer.error || history.error)}<ErrorBlock
    title="The history could not load"
    error={answer.error || history.error}
    retry={() => answer.refresh()}
  />{/if}
{#if !history}<Unread {answer} title="The history could not load" label="Loading the history…" rows={6} />
{:else if history.error && !history.commits.length}<!-- Said above. -->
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
        {#if commit.sha === revision && diff}<div class="change">
            <Diff
              before={diff.before}
              after={diff.after}
              beforeLabel="Before"
              afterLabel="After"
              unified={diff.unified ?? ""}
              truncated={diff.truncated ?? false}
            />
          </div>{/if}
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
