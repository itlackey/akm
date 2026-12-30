<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Health: what needs care, each with what to do about it, then every other check, by what became of it.
  import { onDestroy, tick } from "svelte";
  import type { ActivityHealth } from "./activity-types";
  import Attention from "./Attention.svelte";
  import { attentionTitle, healthGroups, healthProblems } from "./health-model";
  import { checkLabel, healthCheckAnchor } from "./health-words";
  import type { RunRow } from "./run-model";
  import { lastRun, readHealth } from "./state/health.svelte";
  import { readRuns } from "./state/runs.svelte";
  import Icon from "./Icon.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import Time from "./ui/Time.svelte";

  let { query, onload }: { query: URLSearchParams; onload: () => void } = $props();
  let health = $state.raw<ActivityHealth | null>(null),
    runs = $state.raw<RunRow[] | null>(null),
    error = $state<unknown>(null),
    probing = $state(false),
    probeError = $state<unknown>(null),
    said = $state(""),
    ran = $state(lastRun()?.at ?? ""),
    generation = 0;
  const problems = $derived(health ? healthProblems(health, runs) : []);
  const groups = $derived(health ? healthGroups(health) : []);

  export async function load() {
    const mine = ++generation;
    error = null;
    try {
      const [nextHealth, nextRuns] = await Promise.all([
        readHealth(),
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
      const next = await readHealth(true);
      if (mine !== generation) return;
      health = next;
      ran = new Date().toISOString();
      onload();
      await tick();
      said = `Checks finished: ${attentionTitle(problems.length).toLowerCase()}.`;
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

  // A link to one check moves to it, once per arrival: a refresh leaves the page where it is.
  let revealed = "";
  $effect(() => {
    const name = query.get("check") ?? "";
    if (!health || revealed === name) return;
    revealed = name;
    void tick().then(() => {
      const target = document.getElementById(healthCheckAnchor(name));
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    });
  });
</script>

<div>
  {#if error}<ErrorBlock title="Health could not load" {error} retry={load} />{:else if !health}<Loading
      label="Loading health…"
      rows={14}
    />{:else}
    {#if !runs}<Notice tone="warn" title="Some of this page could not load">
        <p>Missing: runs.</p>
      </Notice>{/if}
    <div class="columns">
      <Attention {problems} onchange={load} />
      <section aria-labelledby="checks-title" aria-busy={probing}>
        <div class="section-head">
          <h2 id="checks-title">Other checks</h2>
          {#if ran}<span class="muted small">Last run <Time value={ran} /></span>{/if}
          <button
            class="btn-secondary"
            onclick={probe}
            title="Also tests your connections over the network"
            aria-disabled={probing || undefined}>{probing ? "Running…" : "Run all checks"}</button
          >
        </div>
        <p class="sr-only" role="status">{said}</p>
        {#if probeError}<ErrorBlock title="The checks could not run" error={probeError} />{/if}
        {#each groups as group (group.label)}<div class="group">
            <h3>{group.label}</h3>
            {#if group.note}<p class="muted small">{group.note}</p>{/if}
            <ul class="plain">
              {#each group.checks as check (check.name)}<li id={healthCheckAnchor(check.name)} tabindex="-1">
                  <span class={["mark", { passed: group.passed, blocked: group.blocked }]}
                    ><Icon name={group.passed ? "check" : group.blocked ? "warning" : "minus"} /></span
                  >
                  <span
                    >{checkLabel(check.name)}{#if group.blocked}<span class="row-more">{check.message}</span>{/if}</span
                  >
                </li>{/each}
            </ul>
          </div>{/each}
      </section>
    </div>
  {/if}
</div>

<style>
  .columns {
    display: grid;
    gap: var(--space-6) var(--space-7);
  }
  .columns > :global(section) {
    min-inline-size: 0;
    margin: 0;
  }
  @container page (width >= 90rem) {
    .columns {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .group {
    padding-block: var(--space-3);
    border-block-start: 1px solid var(--border);
    & h3 {
      margin: 0;
      font-size: var(--text-s);
    }
    & p {
      margin: 0;
    }
  }
  .group ul {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 14rem), 1fr));
    column-gap: var(--space-5);
    margin-block-start: var(--space-1);
  }
  .group li {
    display: flex;
    gap: var(--space-2);
    padding-block: var(--space-1);
    scroll-margin-block: calc(var(--top-inset) + var(--space-4)) calc(var(--bottom-inset) + var(--space-4));
  }
  .mark {
    color: var(--muted);
  }
  .mark.passed {
    color: var(--ok);
  }
  .mark.blocked {
    color: var(--warn);
  }
</style>
