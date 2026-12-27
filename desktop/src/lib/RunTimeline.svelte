<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // The steps of a run, in order: how each ended, how long it took, and where it was on the clock of the run. The bars
  // are a column of the table, so the drawing and its figures are one thing; a phone has the figures alone.
  import { duration } from "./format";
  import Outcome from "./Outcome.svelte";
  import type { Timeline } from "./run-timeline";
  import ShowMore from "./ui/ShowMore.svelte";

  let { timeline }: { timeline: Timeline } = $props();
  const STEP = 100;
  let shown = $state(STEP);
</script>

<div class="table-wrap">
  <table>
    <caption>Steps, in order</caption>
    <thead
      ><tr
        ><th scope="col">Step</th><th scope="col" class="result">Result</th><th scope="col" class="num took">Took</th
        >{#if timeline.spanMs !== null}<th scope="col" class="clock"
            ><span class="axis"><span>Start</span><span>{duration(timeline.spanMs)}</span></span></th
          >{/if}</tr
      ></thead
    >
    <tbody
      >{#each timeline.rows.slice(0, shown) as row (row.key)}<tr class:part={row.part}
          ><th scope="row"
            >{row.label}{#if row.note}<span class="note">{row.note}</span>{/if}</th
          ><td class="result"
            >{#if row.outcome}<Outcome outcome={row.outcome} />{:else}<span class="muted small">{row.word}</span
              >{/if}</td
          ><td class="num took">{row.durationMs === null ? "" : duration(row.durationMs)}</td
          >{#if timeline.spanMs !== null}<td class="clock" aria-hidden="true"
              ><span class="track"
                >{#each row.bars as bar, index (index)}<span
                    class="bar"
                    data-outcome={bar.outcome}
                    style:inset-inline-start={`${bar.from}%`}
                    style:inline-size={`${bar.length}%`}
                    title={bar.title}
                  ></span>{/each}</span
              ></td
            >{/if}</tr
        >{/each}</tbody
    >
  </table>
</div>
{#if timeline.rows.length > STEP}<ShowMore bind:shown total={timeline.rows.length} step={STEP} one="row" />{/if}

<style>
  table {
    table-layout: fixed;
  }
  .result {
    inline-size: 8rem;
  }
  .took {
    inline-size: 6.5rem;
    white-space: nowrap;
  }
  .clock {
    inline-size: 45%;
  }
  th[scope="row"] {
    overflow-wrap: anywhere;
  }
  .axis {
    display: flex;
    justify-content: space-between;
    font-size: var(--text-xs);
    font-weight: normal;
  }
  .note {
    display: block;
    color: var(--muted);
    font-size: var(--text-s);
    font-weight: normal;
  }
  .part th {
    padding-inline-start: var(--space-6);
    font-weight: normal;
  }
  .track {
    position: relative;
    display: block;
    block-size: var(--space-3);
  }
  .bar {
    position: absolute;
    inset-block: 0;
    min-inline-size: 3px;
    border-inline-end: 2px solid var(--bg);
    border-radius: var(--radius-xs);
    background: var(--ok);
  }
  .bar[data-outcome="failed"] {
    background: var(--fail);
  }
  .bar[data-outcome="running"] {
    background: var(--accent);
  }
  .bar[data-outcome="unknown"] {
    background: var(--faint);
  }
  @media (width < 64rem) {
    .clock {
      display: none;
    }
  }
  @media (width < 48rem) {
    .result {
      inline-size: 6.75rem;
    }
    .took {
      inline-size: 6.25rem;
    }
  }
</style>
