<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Health: what needs care, each with what to do about it, then the other checks folded with their number.
  import { onDestroy, tick } from "svelte";
  import type { ActivityCheck, ActivityHealth } from "./activity-types";
  import { api, appHref } from "./client";
  import { plural } from "./format";
  import { healthGroups, healthProblems } from "./health-model";
  import { checkLabel, healthCheckAnchor } from "./home-model";
  import BackupsPrune from "./BackupsPrune.svelte";
  import Icon from "./Icon.svelte";
  import type { RunRow } from "./run-model";
  import { readRuns } from "./state/runs.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";

  let { query, onload }: { query: URLSearchParams; onload: () => void } = $props();
  let health = $state.raw<ActivityHealth | null>(null),
    runs = $state.raw<RunRow[] | null>(null),
    error = $state<unknown>(null),
    probing = $state(false),
    probeError = $state<unknown>(null),
    said = $state(""),
    generation = 0;
  const problems = $derived(health ? healthProblems(health, runs) : []);
  const headline = $derived(
    problems.length
      ? `${plural(problems.length, "thing")} ${problems.length === 1 ? "needs" : "need"} attention`
      : "Nothing needs attention",
  );
  const groups = $derived(health ? healthGroups(health) : []);

  export async function load() {
    const mine = ++generation;
    error = null;
    try {
      const [nextHealth, nextRuns] = await Promise.all([
        api("/health"),
        // Without the runs the checks still say what they found.
        readRuns("7d").then(
          (read) => read.rows,
          () => null,
        ),
      ]);
      if (mine !== generation) return;
      health = nextHealth;
      runs = nextRuns;
      onload();
    } catch (cause) {
      if (mine === generation) error = cause;
    }
  }
  void load();
  async function probe() {
    if (probing) return;
    const mine = generation;
    probing = true;
    probeError = null;
    said = "Running all checks…";
    try {
      const next = await api("/health", { probe: "1" });
      if (mine !== generation) return;
      health = next;
      onload();
      await tick();
      said = `Checks finished: ${headline.toLowerCase()}.`;
    } catch (cause) {
      said = "";
      if (mine === generation) probeError = cause;
    } finally {
      probing = false;
    }
  }
  onDestroy(() => {
    generation++;
  });

  // A link to one check opens its group and moves to it, once per arrival: a refresh leaves the page where it is.
  let revealed = "";
  $effect(() => {
    const name = query.get("check") ?? "";
    if (!health || revealed === name) return;
    revealed = name;
    void tick().then(() => {
      const target = document.getElementById(healthCheckAnchor(name));
      const group = target?.closest("details.group");
      if (group instanceof HTMLDetailsElement) group.open = true;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    });
  });
  const technical = (checks: ActivityCheck[]) =>
    checks
      .map((check) =>
        [`${check.name}: ${check.message}`, check.evidence && JSON.stringify(check.evidence, null, 2)]
          .filter(Boolean)
          .join("\n"),
      )
      .join("\n\n");
</script>

<div class="health">
  {#if error}<ErrorBlock title="Health could not load" {error} retry={load} />{:else if !health}<Loading
      label="Loading health…"
      rows={14}
    />{:else}
    <section aria-labelledby="attention-title">
      <h2 id="attention-title">{headline}</h2>
      {#if problems.length}<ul class="plain problems">
          {#each problems as problem (problem.checks[0]?.name)}<li
              id={problem.checks[0] && healthCheckAnchor(problem.checks[0].name)}
              tabindex="-1"
              data-tone={problem.tone}
            >
              <span class="mark"><Icon name={problem.tone === "fail" ? "alert" : "warning"} /></span>
              <div class="words">
                <!-- An address can name any of the checks this problem stands for. -->
                {#each problem.checks.slice(1) as check (check.name)}<span
                    id={healthCheckAnchor(check.name)}
                    tabindex="-1"
                  ></span>{/each}
                <h3>{problem.title}</h3>
                {#if problem.detail}<p class="muted">{problem.detail}</p>{/if}
              </div>
              {#if problem.href}<a class="go" href={appHref(problem.href)}>{problem.action}</a>{/if}
              {#if problem.checks.length}<div class="more">
                  {#if problem.checks.some((check) => check.name === "data-dir-usage")}<BackupsPrune />{/if}
                  <TechnicalDetails text={technical(problem.checks)} />
                </div>{/if}
            </li>{/each}
        </ul>{/if}
    </section>
    <section aria-labelledby="checks-title" aria-busy={probing}>
      <div class="head">
        <h2 id="checks-title">Other checks</h2>
        <button class="btn-secondary" onclick={probe} aria-describedby="probe-note" aria-disabled={probing || undefined}
          >{probing ? "Running…" : "Run all checks"}</button
        >
      </div>
      <p id="probe-note" class="muted">Run all checks also tests your connections over the network.</p>
      <p class="sr-only" role="status">{said}</p>
      {#if probeError}<ErrorBlock title="The checks could not run" error={probeError} />{/if}
      {#each groups as group (group.label)}<details class="group">
          <summary>{group.label}</summary>
          {#if group.note}<p class="muted">{group.note}</p>{/if}
          <ul class="plain">
            {#each group.checks as check (check.name)}<li id={healthCheckAnchor(check.name)} tabindex="-1">
                {checkLabel(check.name)}
              </li>{/each}
          </ul>
          <TechnicalDetails text={technical(group.checks)} />
        </details>{/each}
    </section>
  {/if}
</div>

<style>
  .health {
    max-inline-size: var(--reading-max);
  }
  section + section {
    margin-block-start: var(--space-7);
  }
  .problems li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: var(--space-1) var(--space-3);
    padding-block: var(--space-4);
    border-block-start: 1px solid var(--border);
    scroll-margin-block: calc(var(--top-inset) + var(--space-4)) calc(var(--bottom-inset) + var(--space-4));
  }
  .problems li:last-child {
    border-block-end: 1px solid var(--border);
  }
  .mark {
    color: var(--warn);
  }
  [data-tone="fail"] .mark {
    color: var(--fail);
  }
  .more {
    grid-column: 2 / -1;
  }
  .words p {
    margin: var(--space-1) 0 0;
  }
  .go {
    white-space: nowrap;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2) var(--space-4);
  }
  .head h2 {
    margin: 0;
  }
  .group {
    border-block-end: 1px solid var(--border);
  }
  .group > summary {
    min-block-size: var(--control-height);
  }
  .group ul {
    padding-block-end: var(--space-2);
  }
  .group li {
    padding-block: var(--space-1);
    scroll-margin-block: calc(var(--top-inset) + var(--space-4)) calc(var(--bottom-inset) + var(--space-4));
  }
  @media (width < 48rem) {
    .problems li {
      grid-template-columns: auto minmax(0, 1fr);
    }
    .go {
      grid-column: 2;
    }
  }
</style>
