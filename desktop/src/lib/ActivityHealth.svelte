<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Health: what needs care, each with what to do about it, then every other check, by what became of it.
  import { tick } from "svelte";
  import type { ReadonlyURLSearchParams } from "$app/state";
  import type { ActivityHealth } from "./activity-types";
  import type { Answer } from "./answers.svelte";
  import Attention from "./Attention.svelte";
  import { attentionTitle, healthGroups, healthProblems } from "./health-model";
  import { checkLabel, healthCheckAnchor } from "./health-words";
  import { checkAgain } from "./state/health.svelte";
  import type { Runs } from "./state/runs.svelte";
  import Icon from "./Icon.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import Time from "./ui/Time.svelte";

  let { health, runs, query }: { health: Answer<ActivityHealth>; runs: Runs; query: ReadonlyURLSearchParams } =
    $props();
  const report = $derived(health.current);
  const problems = $derived(report ? healthProblems(report, runs.rows) : []);
  const groups = $derived(report ? healthGroups(report) : []);
  let asked = $state(false),
    checkError = $state<unknown>(null),
    said = $state("");

  async function check() {
    if (asked) return;
    asked = true;
    checkError = null;
    said = "Running all checks…";
    try {
      await checkAgain();
      said = health.error ? "" : `Checks finished: ${attentionTitle(problems.length).toLowerCase()}.`;
    } catch (cause) {
      said = "";
      checkError = cause;
    } finally {
      asked = false;
    }
  }

  // A link to one check moves to it, once per arrival: a refresh leaves the page where it is.
  let revealed = "";
  $effect(() => {
    const name = query.get("check") ?? "";
    if (!report || revealed === name) return;
    revealed = name;
    void tick().then(() => {
      const target = document.getElementById(healthCheckAnchor(name));
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    });
  });
</script>

<div>
  {#if !report}
    {#if health.error}<ErrorBlock
        title="The checks could not run"
        error={health.error}
        retry={() => health.refresh()}
      />{:else}<h2>Checking your library…</h2>
      <Loading label="Checking your library…" rows={14} />{/if}
  {:else}
    {#if !runs.rows}<Notice tone="warn" title="Some of this page could not load">
        <p>Missing: runs.</p>
      </Notice>{/if}
    <div class="columns">
      <Attention {problems} onchange={() => health.refresh()} />
      <section aria-labelledby="checks-title" aria-busy={asked}>
        <div class="section-head">
          <h2 id="checks-title">Other checks</h2>
          <span class="muted small"
            >{#if asked}Checking…{:else}Checked <Time value={report.checkedAt} />{/if}</span
          >
          <button class="btn-secondary" onclick={check} aria-disabled={asked || undefined}>Check again</button>
        </div>
        <p class="sr-only" role="status">{said}</p>
        {#if checkError ?? health.error}<ErrorBlock
            title="The checks could not run"
            error={checkError ?? health.error}
          />{/if}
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
