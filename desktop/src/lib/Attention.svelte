<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // What needs attention, as Home and Health both show it: what is wrong, what to know, and the one place to go.
  import type { Snippet } from "svelte";
  import BackupsPrune from "./BackupsPrune.svelte";
  import { appHref } from "./client";
  import { attentionTitle, type Problem } from "./health-model";
  import { healthCheckAnchor, pruneSummary } from "./health-words";
  import Icon from "./Icon.svelte";
  import { rowLinks } from "./ui/row-links";
  import ShowMore from "./ui/ShowMore.svelte";

  let {
    problems,
    limit = Number.POSITIVE_INFINITY,
    onchange,
    actions,
  }: {
    problems: Problem[];
    /** As many as are shown at once; without it, all. */
    limit?: number;
    /** Something here was put right, so the checks are read again. */
    onchange: () => void;
    /** Buttons at the end of the heading's line. */
    actions?: Snippet;
  } = $props();
  // svelte-ignore state_referenced_locally (The first number shown; the button adds to it.)
  let shown = $state(limit),
    pruned = $state("");

  /** An address can name any check, and one check can have several problems: the first of them has its place. */
  const anchors = $derived.by(() => {
    const seen = new Set<string>();
    return new Map(
      problems.map((problem) => {
        const mine = problem.checks.filter((check) => !seen.has(check));
        for (const check of mine) seen.add(check);
        return [problem.key, mine.map(healthCheckAnchor)];
      }),
    );
  });
</script>

<section class="attention" aria-labelledby="attention-title">
  <div class="section-head">
    <h2 id="attention-title">{attentionTitle(problems.length)}</h2>
    {@render actions?.()}
  </div>
  {#if pruned}<p class="muted" role="status">Deleted {pruned}.</p>{/if}
  {#if problems.length}<ul class="row-list" {@attach rowLinks}>
      {#each problems.slice(0, shown) as problem (problem.key)}{@const [first, ...more] =
          anchors.get(problem.key) ?? []}
        <li id={first} tabindex="-1">
          <span
            class="mark"
            data-tone={problem.tone}
            role="img"
            aria-label={problem.tone === "fail" ? "Failure" : "Warning"}
          >
            <Icon name={problem.tone === "fail" ? "alert" : "warning"} size={20} />
          </span>
          <div>
            {#each more as id (id)}<span {id} tabindex="-1"></span>{/each}
            <h3>{problem.title}</h3>
            {#if problem.detail}<p class="row-more">{problem.detail}</p>{/if}
            {#if problem.checks.includes("data-dir-usage")}<BackupsPrune
                onDone={(result) => {
                  pruned = pruneSummary(result);
                  onchange();
                }}
              />{/if}
          </div>
          {#if problem.href}<a href={appHref(problem.href)} aria-label={`${problem.action}: ${problem.title}`}>
              {problem.action}<Icon name="chevron-right" />
            </a>{/if}
        </li>{/each}
    </ul>
    {#if problems.length > limit}<ShowMore bind:shown total={problems.length} step={limit} one="item" />{/if}{/if}
</section>

<style>
  li {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) auto;
    gap: var(--space-1) var(--space-3);
    scroll-margin-block: calc(var(--top-inset) + var(--space-4)) calc(var(--bottom-inset) + var(--space-4));
  }
  .mark {
    display: flex;
    color: var(--warn);
  }
  .mark[data-tone="fail"] {
    color: var(--fail);
  }
  a {
    display: inline-flex;
    align-items: center;
    align-self: start;
    gap: var(--space-1);
    color: var(--link);
  }
  @media (width < 48rem) {
    /* The link stands under the words it belongs to. The whole row answers a touch. */
    a {
      grid-column: 2;
      min-block-size: var(--control-height-small);
    }
  }
</style>
