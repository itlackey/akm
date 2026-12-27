<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { duration, number } from "./format";
  import Icon from "./Icon.svelte";
  import Outcome from "./Outcome.svelte";
  import Time from "./ui/Time.svelte";
  import { improveOutcome } from "./run-model";
  import type { ActivityRun, ActivityRunUsage } from "./activity-types";

  let { run, onClose, panel = $bindable() }: { run: ActivityRun; onClose: () => void; panel?: HTMLElement } = $props();
  const processes = $derived(Object.entries(run.modelCalls.byProcess).sort((a, b) => b[1].calls - a[1].calls));
  const failing = $derived(processes.filter(([, row]) => row.failures > 0));
  const most = $derived(
    Math.max(1, ...(run.usage?.length ? run.usage : processes.map(([, row]) => row)).map((row) => row.calls)),
  );
  const outcome = $derived(improveOutcome(run));
  // Tokens are the provider's report: a call that reported none is unknown, not zero.
  function tokenText(row: ActivityRunUsage) {
    if (row.usageCalls === 0 || (row.usageCalls === null && !row.totalTokens)) return "No data";
    const partial =
      row.usageCalls !== null && row.usageCalls < row.calls ? ` (from ${row.usageCalls} of ${row.calls} calls)` : "";
    return `${number(row.totalTokens)}${partial}`;
  }
</script>

<section class="drill-panel" tabindex="-1" bind:this={panel} aria-label="Improve run details" aria-live="polite">
  <button class="btn-quiet return-action" onclick={onClose}><Icon name="arrow-left" /> Back to runs</button>
  <header class="run-head">
    <h2>Improve run</h2>
    <Outcome {outcome} />
  </header>
  <dl class="run-facts">
    <dt>Started</dt>
    <dd><Time value={run.startedAt} /></dd>
    <dt>Ended</dt>
    <dd><Time value={run.completedAt} /></dd>
    <dt>Took</dt>
    <dd>{duration(run.durationMs)}</dd>
    <dt>Strategy</dt>
    <dd>{run.strategy}</dd>
    <dt>Scope</dt>
    <dd>{run.scope?.mode ?? "Not recorded"} {run.scope?.value ?? ""}</dd>
    <dt>Run id</dt>
    <dd class="mono">{run.id}</dd>
  </dl>
  <h3>Model calls</h3>
  {#if run.usage?.length}<div class="table-wrap">
      <table>
        <caption>Model calls by process, agent or connection, and model</caption><thead
          ><tr
            ><th>Process</th><th>Agent or connection</th><th>Model</th><th class="num">Calls</th><th class="num"
              >Failures</th
            ><th class="num">Tokens</th><th>Share of calls</th></tr
          ></thead
        ><tbody
          >{#each run.usage as row}<tr
              ><th>{row.process}</th><td>{row.engine ?? "Not recorded"}</td><td>{row.model ?? "Not recorded"}</td><td
                class="num">{number(row.calls)}</td
              ><td class="num">{number(row.failures)}</td><td class="num">{tokenText(row)}</td><td
                ><span class="split" style={`--p:${row.calls / most}; --f:${row.calls ? row.failures / row.calls : 0}`}
                  ><span class="split-ok"></span><span class="split-fail"></span></span
                ></td
              ></tr
            >{/each}</tbody
        >
      </table>
    </div>{:else if processes.length}<div class="table-wrap">
      <table>
        <caption>Model calls by process</caption><thead
          ><tr><th>Process</th><th class="num">Calls</th><th class="num">Failures</th><th>Share of calls</th></tr
          ></thead
        ><tbody
          >{#each processes as [name, row]}<tr
              ><th>{name}</th><td class="num">{number(row.calls)}</td><td class="num">{number(row.failures)}</td><td
                ><span class="split" style={`--p:${row.calls / most}; --f:${row.calls ? row.failures / row.calls : 0}`}
                  ><span class="split-ok"></span><span class="split-fail"></span></span
                ></td
              ></tr
            >{/each}</tbody
        >
      </table>
    </div>{:else}<p class="muted">No model calls were recorded.</p>{/if}
  {#if run.noCalls?.length}<p class="muted small">
      Made no call: {run.noCalls.map((row) => `${row.process} (${row.reason})`).join("; ")}.
    </p>{/if}
  {#if run.terminated}<p class="notice notice-warn">
      Stopped before it finished ({run.terminated.reason}{#if run.terminated.at},{" "}<Time
          value={run.terminated.at}
        />{/if}).{run.terminated.errorMessage ? ` ${run.terminated.errorMessage}` : ""}
    </p>{/if}
  {#if outcome === "failed" && !failing.length}<p>
      No model call failed. The run may have been stopped before it finished.
    </p>{/if}
  <h3>Errors</h3>
  {#if run.errors?.count}<div class="table-wrap">
      <table>
        <caption>Errors in this run</caption><thead><tr><th>Asset</th><th>Action</th><th>Error</th></tr></thead><tbody
          >{#each run.errors.shown as row}<tr><th>{row.ref}</th><td>{row.mode}</td><td>{row.error}</td></tr
            >{/each}</tbody
        >
      </table>
    </div>
    {#if run.errors.count > run.errors.shown.length}<p class="muted small">
        Showing {run.errors.shown.length} of {run.errors.count}.
      </p>{/if}{:else if !run.terminated}<p class="muted small">No errors were recorded.</p>{/if}
  {#each [{ name: "Sync before the run", value: run.preRunSync }, { name: "Sync result", value: run.sync }, { name: "Triage result", value: run.triage }] as detail}<details
    >
      <summary>{detail.name}</summary>
      <pre class="code">{detail.value == null ? "Not recorded" : JSON.stringify(detail.value, null, 2)}</pre>
    </details>{/each}
</section>

<style>
  .run-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
  }
  .run-head h2 {
    margin: 0;
  }
  .run-facts {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-1) var(--space-4);
    margin-block: var(--space-3);
  }
  .run-facts dt {
    color: var(--muted);
  }
  .run-facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  h3 {
    margin: var(--space-4) 0 var(--space-2);
    font-size: var(--text-m);
  }
  .split {
    display: flex;
    inline-size: calc(var(--p) * 10rem);
    min-inline-size: 2px;
    block-size: 0.5rem;
    gap: 2px;
  }
  .split-ok {
    flex: calc(1 - var(--f));
    background: var(--s1);
  }
  .split-fail {
    flex: var(--f);
    background: var(--fail);
  }
</style>
