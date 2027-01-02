<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref, title, toggleSelection } from "./client";
  import { number, plural } from "./format";
  import {
    conceptLocation,
    outcomeClasses,
    outcomeLine,
    proposalHref,
    record,
    text,
    type Decision,
    type ReviewQueue,
  } from "./review-model";
  import Time from "./ui/Time.svelte";

  // The queue, or the recent decisions: what can be opened, and in the queue what is picked to be decided together.
  let {
    queue,
    openId,
    query,
    busy,
    selected = $bindable(),
    ondecide,
  }: {
    queue: ReviewQueue;
    openId: string;
    query: URLSearchParams;
    busy: boolean;
    selected: string[];
    ondecide: (action: Decision) => void;
  } = $props();

  let list = $state<HTMLElement>();
  const recent = $derived(queue.status === "recent");
  const all = $derived(queue.proposals.map((p) => p.id));
  const count = $derived(recent ? plural(queue.totalCount, "decision") : `${number(queue.totalCount)} waiting`);
  // A chart in Activity links here with a week and an outcome, which no control above the list shows.
  const drill = $derived(
    [outcomeClasses[query.get("class") ?? ""], query.get("week") ? `in the week of ${weekOf(query.get("week")!)}` : ""]
      .filter(Boolean)
      .join(" "),
  );
  function weekOf(monday: string) {
    return new Date(`${monday}T00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  // The list follows the open change: after a decision or a key, its row is brought into view.
  $effect(() => {
    const row = list?.querySelector<HTMLElement>(`[data-id="${CSS.escape(openId)}"]`)?.closest("li");
    if (!list || !row || list.scrollHeight <= list.clientHeight) return;
    const above = row.offsetTop - list.scrollTop - (list.firstElementChild as HTMLElement).offsetHeight;
    const below = row.offsetTop + row.offsetHeight - list.scrollTop - list.clientHeight;
    if (above < 0) list.scrollTop += above;
    else if (below > 0) list.scrollTop += below;
  });
</script>

<section class="review-list" aria-label={recent ? "Recent decisions" : "Suggested changes"} bind:this={list}>
  <div class="list-head">
    {#if recent}<span class="count">{count}</span>{:else}<label class="count">
        <input
          type="checkbox"
          aria-label={selected.length ? `${selected.length} selected` : `Select all ${count}`}
          checked={selected.length > 0 && selected.length === all.length}
          indeterminate={selected.length > 0 && selected.length < all.length}
          disabled={busy}
          onchange={(event) => (selected = event.currentTarget.checked ? all : [])}
        />{selected.length ? `${selected.length} selected` : count}
      </label>{/if}
    {#if selected.length}<span class="batch">
        <button type="button" class="btn-delete" aria-disabled={busy} onclick={() => ondecide("reject")}>
          Reject
        </button><button type="button" aria-disabled={busy} onclick={() => ondecide("accept")}>Accept</button>
      </span>{/if}
  </div>
  {#if drill}<p class="drill">{drill}</p>{/if}
  <ul class="row-list" data-sveltekit-reset="false">
    {#each queue.proposals as p (p.id)}<li class={["review-row", { active: openId === p.id }]}>
        {#if !recent}<input
            type="checkbox"
            aria-label={`Select ${title(p)}`}
            checked={selected.includes(p.id)}
            disabled={busy}
            onchange={() => (selected = toggleSelection(selected, p.id, 200))}
          />{/if}<a
          class="review-item"
          data-id={p.id}
          title={p.ref}
          aria-current={openId === p.id ? "true" : undefined}
          href={appHref(proposalHref(p.id, query))}
        >
          <strong>{title(p)}</strong><span class="row-more about">
            {recent
              ? p.isRetire && p.status === "accepted"
                ? "Archived"
                : outcomeLine(p.status, text(record(p.review).reason, ""))
              : p.isRetire
                ? "Archives the asset"
                : conceptLocation(p.ref, p.type)}
          </span><span class="when">
            <Time value={recent ? text(record(p.review).decidedAt ?? p.updatedAt, "") : p.waitingSince} />
          </span>
        </a>
      </li>{/each}
  </ul>
  {#if queue.totalCount > queue.proposals.length}<p class="rest">
      {recent
        ? `The latest ${number(queue.proposals.length)} of ${plural(queue.totalCount, "decision")}.`
        : `The first ${number(queue.proposals.length)} of ${number(queue.totalCount)}. The rest follow as you decide.`}
    </p>{/if}
</section>

<style>
  /* The list scrolls, so it keeps room beside its rows for the fill that passes their text. */
  .review-list {
    position: relative;
    min-inline-size: 0;
    margin-inline: calc(-1 * var(--space-3));
    padding-inline: var(--space-3);
  }
  /* Beside the change the list's scrollbar stands at the line between them. */
  @media (width >= 64rem) {
    .review-list {
      margin-inline-end: 0;
    }
  }
  .list-head {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    min-block-size: calc(var(--control-height-small) + 2 * var(--space-2));
    margin-inline: calc(-1 * var(--space-3));
    padding-inline: var(--space-3);
    background: var(--bg);
    color: var(--muted);
  }
  .count {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-block-size: var(--target-min);
  }
  input {
    margin-inline-start: 0;
  }
  .batch {
    --control-height: var(--control-height-small);
    display: flex;
    gap: var(--space-2);
  }
  .drill,
  .rest {
    margin: 0;
    padding-block: var(--space-1) var(--space-3);
    color: var(--muted);
  }
  .rest {
    padding-block: var(--space-3);
  }
  .review-row {
    display: flex;
    align-items: start;
    gap: var(--space-3);
    padding-block: 0;
  }
  .review-row:is(:hover, .active) {
    background: var(--surface-2);
    box-shadow:
      calc(-1 * var(--space-3)) 0 var(--surface-2),
      var(--space-3) 0 var(--surface-2);
  }
  .review-row.active {
    background: var(--accent-bg);
    box-shadow:
      calc(-1 * var(--space-3)) 0 var(--accent-bg),
      var(--space-3) 0 var(--accent-bg);
  }
  .review-row > input {
    margin-block-start: calc(var(--space-2) + 2px);
  }
  .review-item {
    display: grid;
    flex: 1;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0 var(--space-3);
    align-items: baseline;
    min-inline-size: 0;
    padding-block: var(--space-2);
  }
  .review-item:hover {
    text-decoration: none;
    & strong {
      text-decoration: underline;
    }
  }
  .review-item:focus-visible {
    outline-offset: -2px;
  }
  .review-item strong {
    grid-column: 1 / -1;
    font-weight: var(--weight-medium);
    overflow-wrap: anywhere;
  }
  .when {
    color: var(--muted);
    font-size: var(--text-xs);
    font-weight: normal;
  }
  .about {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
