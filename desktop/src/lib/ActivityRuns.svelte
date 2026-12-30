<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // One list of everything akm ran: scheduled tasks, workflows and improve. It opens a run on its own page.
  import { onDestroy, tick, untrack } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import { type Window, WINDOWS, runsHref } from "./activity-address";
  import { appHref, appPath } from "./client";
  import { duration, plural } from "./format";
  import { navigate } from "./navigation";
  import Outcome from "./Outcome.svelte";
  import { KIND_LABEL, OUTCOME_LABEL, type Outcome as Result } from "./run-model";
  import { readRuns, runList } from "./state/runs.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import { rowLinks } from "./ui/row-links";
  import { scrollEdges } from "./ui/scroll-edges";
  import Segmented from "./ui/Segmented.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";

  let { query, onload }: { query: URLSearchParams; onload: () => void } = $props();
  const STEP = 50;
  const period = $derived<Window>((query.get("window") ?? "") in WINDOWS ? (query.get("window") as Window) : "7d");
  const kind = $derived((query.get("kind") ?? "") in KIND_LABEL ? (query.get("kind") ?? "") : "");
  const result = $derived((query.get("result") ?? "") in OUTCOME_LABEL ? (query.get("result") as Result) : "");
  const q = $derived(query.get("q") ?? "");

  let typed = $state(untrack(() => q)),
    timer: ReturnType<typeof setTimeout> | undefined,
    loading = $state(false),
    error = $state<unknown>(null),
    generation = 0,
    table = $state<HTMLTableElement>();
  // What the address says wins over the field when something else changed it: Back, or a link with a filter.
  let sent = untrack(() => q);
  $effect(() => {
    if (q !== sent) typed = sent = q;
  });

  const named = $derived(
    runList.rows.filter(
      (run) =>
        (!kind || run.kind === kind) && (!typed.trim() || run.name.toLowerCase().includes(typed.trim().toLowerCase())),
    ),
  );
  const rows = $derived(result ? named.filter((run) => run.outcome === result) : named);
  /** Every result that occurs, with its count; Completed and Failed always, so that zero failures can be seen. */
  const results = $derived.by(() => {
    const count = (outcome: Result) => named.filter((run) => run.outcome === outcome).length;
    const of = (label: string, n: number) => (ready ? `${label} ${n.toLocaleString()}` : label);
    return [
      { value: "" as Result | "", label: of("All", named.length) },
      ...(["failed", "waiting", "running", "unknown", "completed"] as const)
        .filter((outcome) => ["failed", "completed"].includes(outcome) || outcome === result || count(outcome) > 0)
        .map((outcome) => ({ value: outcome, label: of(OUTCOME_LABEL[outcome], count(outcome)) })),
    ];
  });
  const ready = $derived(runList.window === period);
  const filtered = $derived(Boolean(kind || result || typed.trim()));

  export async function load() {
    const mine = ++generation;
    loading = true;
    error = null;
    const since = period;
    try {
      const { rows, cut } = await readRuns(since);
      if (mine !== generation) return;
      Object.assign(runList, { rows, cut, window: since });
      onload();
    } catch (cause) {
      if (mine === generation) error = cause;
    } finally {
      if (mine === generation) loading = false;
    }
  }
  $effect(() => {
    void period;
    untrack(() => void load());
  });
  $effect(() => {
    runList.href = runsHref({ window: period, kind, result, q });
    runList.listed = rows;
  });
  onDestroy(() => {
    generation++;
    clearTimeout(timer);
  });

  /** A filter goes into the address, and the list starts at its top again. */
  function show(change: { window?: string; kind?: string; result?: string; q?: string }, replace = false) {
    clearTimeout(timer);
    runList.shown = STEP;
    sent = change.q ?? typed.trim();
    void navigate(runsHref({ window: period, kind, result, q: sent, ...change }), replace);
  }
  function type() {
    clearTimeout(timer);
    timer = setTimeout(() => show({ q: typed.trim() }, true), 300);
  }

  // Back from a run: the row it was opened from has the focus again, and is on screen.
  afterNavigate(async ({ from }) => {
    if (!runList.opened || !from || !appPath(from.url.pathname).startsWith("/activity/run")) return;
    const href = appHref(runList.opened);
    runList.opened = "";
    await tick();
    const link = [...(table?.querySelectorAll("a") ?? [])].find((one) => one.getAttribute("href") === href);
    link?.focus({ preventScroll: true });
    link?.scrollIntoView({ block: "nearest" });
  });
</script>

<div class="toolbar">
  <div class="results" {@attach scrollEdges}>
    <Segmented
      label="Result"
      options={results}
      value={result}
      onchange={(value: Result | "") => show({ result: value })}
    />
  </div>
  <label class="name"
    ><span class="sr-only">Filter by name</span><input
      type="search"
      placeholder="Filter by name"
      bind:value={typed}
      oninput={type}
      onkeydown={(event) => event.key === "Enter" && show({ q: typed.trim() })}
    /></label
  >
  <label
    ><span class="sr-only">Kind</span><select
      value={kind}
      onchange={(event) => show({ kind: event.currentTarget.value })}
      ><option value="">Every kind</option>{#each Object.entries(KIND_LABEL) as [value, label] (value)}<option {value}
          >{label}</option
        >{/each}</select
    ></label
  >
  <label
    ><span class="sr-only">Period</span><select
      value={period}
      onchange={(event) => show({ window: event.currentTarget.value })}
      >{#each Object.entries(WINDOWS) as [value, label] (value)}<option {value}>Last {label}</option>{/each}</select
    ></label
  >
</div>

{#if error}<ErrorBlock title="Runs could not load" {error} retry={load} />{:else if !runList.window}<Loading
    label="Loading runs…"
    rows={16}
  />{:else}
  <div class="list" class:stale={!ready} aria-busy={loading}>
    {#if rows.length}<div class="table-wrap">
        <table bind:this={table} {@attach rowLinks}>
          <caption>Runs, newest first</caption>
          <thead
            ><tr
              ><th scope="col">Run</th><th scope="col" class="wide">Details</th><th scope="col" class="kind">Kind</th
              ><th scope="col">Result</th><th scope="col" class="started">Started</th><th scope="col" class="num took"
                >Took</th
              ></tr
            ></thead
          >
          <tbody
            >{#each rows.slice(0, runList.shown) as run (run.key)}<tr
                ><th scope="row"
                  ><a href={appHref(run.href)} title={run.name} onclick={() => (runList.opened = run.href)}
                    >{run.name}</a
                  >{#if run.more}<span class="row-more more" title={run.more}>{run.more}</span>{/if}</th
                ><td class="wide muted" title={run.more}>{run.more}</td><td class="kind">{KIND_LABEL[run.kind]}</td><td
                  ><Outcome outcome={run.outcome} /><span class="when"><Time value={run.startedAt} /></span></td
                ><td class="started"><Time value={run.startedAt} /></td><td class="num took"
                  >{run.durationMs === null ? "" : duration(run.durationMs)}</td
                ></tr
              >{/each}</tbody
          >
        </table>
      </div>
      <ShowMore bind:shown={runList.shown} total={rows.length} step={STEP} one="run" />
      {#if runList.cut}<p class="muted small">Only the newest {plural(20_000, "task run")} are listed.</p>{/if}
    {:else if ready}<Empty
        text={`${
          typed.trim()
            ? `No run is called “${typed.trim()}”`
            : result === "failed"
              ? "No run failed"
              : filtered
                ? "No run matches these filters"
                : "Nothing ran"
        } in the last ${WINDOWS[period]}.`}
        >{#if filtered}<button
            type="button"
            class="btn-secondary"
            onclick={() => {
              typed = "";
              show({ kind: "", result: "", q: "" });
            }}>Show all runs</button
          >{:else if period !== "90d"}<button
            type="button"
            class="btn-secondary"
            onclick={() => show({ window: "90d" })}>Show the last 90 days</button
          >{/if}</Empty
      >{/if}
  </div>
{/if}

<style>
  .toolbar {
    margin-block-end: var(--space-4);
  }
  /* The results scroll sideways where a phone is too narrow for all of them. */
  .results {
    /* Room for the focus ring, which a row that scrolls cuts off. */
    padding: var(--space-1);
    margin: calc(-1 * var(--space-1));
    max-inline-size: calc(100% + 2 * var(--space-1));
    margin-inline-end: auto;
  }
  @container page (width < 60rem) {
    .results {
      flex: 1 1 100%;
    }
    .name {
      flex: 1;
    }
  }
  .name input {
    inline-size: 100%;
    min-inline-size: 11rem;
  }
  .list {
    /* The columns follow the room the list has, which larger text takes from it as a narrow window does. */
    container-type: inline-size;
    transition: opacity 120ms;
  }
  .stale {
    opacity: 0.5;
  }
  /* The run has the room that the short columns leave. */
  th:first-child {
    inline-size: 100%;
  }
  td {
    white-space: nowrap;
  }
  th {
    overflow-wrap: anywhere;
  }
  .more {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
  .when,
  .wide {
    display: none;
  }
  /* One line for each run. */
  @container (width >= 60rem) {
    table {
      table-layout: fixed;
    }
    th:first-child {
      inline-size: 28%;
    }
    tbody th {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .more {
      display: none;
    }
    .wide {
      display: table-cell;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .kind,
    .took {
      inline-size: 5.5rem;
    }
    .started {
      inline-size: 8.5rem;
    }
    th:nth-child(4) {
      inline-size: 7rem;
    }
  }
  @container (width < 40rem) {
    /* Two columns: the run, and how it ended with when. */
    .kind,
    .started,
    .took {
      display: none;
    }
    .when {
      display: block;
      color: var(--muted);
      font-size: var(--text-s);
    }
  }
  @media (width < 48rem) {
    .name {
      flex: 1 1 100%;
    }
  }
</style>
