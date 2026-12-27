<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { number, plural } from "./format";
  import Time from "./ui/Time.svelte";
  import { workflowFacts } from "./run-model";
  import type { WorkflowTrace } from "./activity-types";

  /** What went wrong in one workflow run, and what it used, from the records of its units and attempts. */
  let { trace }: { trace: WorkflowTrace } = $props();
  const facts = $derived(workflowFacts(trace));
  const unreported = $derived(facts.engines.reduce((sum, row) => sum + row.unreported, 0));
  const most = $derived(Math.max(1, ...facts.engines.map((row) => row.tokens)));
</script>

<section class="facts" aria-label="What failed and what the run used">
  <div>
    <h3>What failed</h3>
    {#if facts.failures.length}<div class="table-wrap">
        <table>
          <caption>Failed attempts, in order</caption><thead
            ><tr><th>Time</th><th>Step</th><th>Unit</th><th class="num">Attempt</th><th>Reason</th></tr></thead
          ><tbody
            >{#each facts.failures as failure}<tr
                ><td><Time value={failure.at} /></td><td>{failure.step}</td><td>{failure.unit}</td><td class="num"
                  >{failure.attempt}</td
                ><td>{failure.reason ?? "Not recorded"}</td></tr
              >{/each}</tbody
          >
        </table>
      </div>{:else if facts.failedWithoutFailedUnit}<p>
        No attempt failed. The run may have been stopped before it finished.
      </p>{:else}<p class="muted">Nothing failed.</p>{/if}
  </div>
  <div>
    <h3>Model usage</h3>
    {#if facts.engines.length}<div class="table-wrap">
        <table>
          <caption>Tokens by agent or connection</caption><thead
            ><tr><th>Agent or connection</th><th class="num">Attempts</th><th class="num">Failed</th><th>Tokens</th></tr
            ></thead
          ><tbody
            >{#each facts.engines as row}<tr
                ><th>{row.engine}</th><td class="num">{number(row.attempts)}</td><td class="num"
                  >{number(row.failed)}</td
                ><td class="usage"
                  ><span
                    class="usage-bar"
                    style={`inline-size:${Math.max(row.tokens ? 2 : 0, (row.tokens / most) * 100)}%`}
                  ></span><span class="num">{row.tokens ? number(row.tokens) : row.unreported ? "No data" : "0"}</span
                  ></td
                ></tr
              >{/each}</tbody
          >
        </table>
      </div>
      {#if unreported}<p class="muted small">{plural(unreported, "attempt")} reported no tokens.</p>{/if}{:else}<p
        class="muted"
      >
        No model was used.
      </p>{/if}
  </div>
</section>

<style>
  .facts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr));
    gap: var(--space-5);
    margin-block: var(--space-4);
  }
  .facts h3 {
    margin: 0 0 var(--space-2);
    font-size: var(--text-m);
  }
  .usage {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .usage-bar {
    block-size: 0.5rem;
    max-inline-size: 8rem;
    min-inline-size: 0;
    flex: none;
    background: var(--s1);
    border-radius: 0 var(--radius-xs) var(--radius-xs) 0;
  }
</style>
