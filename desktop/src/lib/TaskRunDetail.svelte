<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { api, appHref } from "./client";
  import { duration, exactDate, plural } from "./format";
  import Outcome from "./Outcome.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Time from "./ui/Time.svelte";
  import { statusOutcome } from "./run-model";
  import type { ActivityTaskHistory, ActivityTaskLog } from "./activity-types";

  let { taskId, run }: { taskId: string; run: ActivityTaskHistory["runs"][number] } = $props();
  const detail = $derived(run.detail ?? {});
  const workflowRunId = $derived(typeof detail.runId === "string" ? detail.runId : "");
  let log = $state<ActivityTaskLog | null>(null);
  let logError = $state("");
  async function loadLog() {
    logError = "";
    try {
      log = await api("/tasks/log", { taskId, startedAt: run.startedAt });
    } catch (cause) {
      logError = (cause as Error).message;
    }
  }
  const ran = $derived(
    run.targetKind === "workflow"
      ? `Workflow ${run.targetRef ?? ""}`
      : run.targetKind
        ? `${run.targetKind[0].toUpperCase()}${run.targetKind.slice(1)}${run.engine ? ` on ${run.engine}` : ""}`
        : "Not recorded",
  );
  const recorded = $derived((["reason", "error", "exitCode"] as const).filter((key) => detail[key] != null));
</script>

<div class="run" aria-label={`Run of ${taskId} started ${exactDate(run.startedAt)}`} role="group">
  <header>
    <h4>Run started <Time value={run.startedAt} /></h4>
    <Outcome outcome={statusOutcome(run.status)} />
  </header>
  <dl>
    <dt>Took</dt>
    <dd>{duration(run.durationMs)}</dd>
    <dt>Ran</dt>
    <dd>{ran}</dd>
    <dt>Started by</dt>
    <dd>
      {run.trigger === "schedule" ? "The schedule" : run.trigger === "manual" ? "A person or script" : "Not recorded"}
    </dd>
    {#each recorded as key}<dt>{key === "exitCode" ? "Exit code" : key[0].toUpperCase() + key.slice(1)}</dt>
      <dd>
        {String(detail[key])}
      </dd>{/each}
  </dl>
  {#if run.steps?.length}<h5>Steps</h5>
    <ol>
      {#each run.steps as step}<li>
          {step.name} ({step.kind}): {step.status}{step.attempts > 1 ? `, ${plural(step.attempts, "attempt")}` : ""}, {duration(
            step.durationMs,
          )}{step.reason ? `. ${step.reason}` : ""}
        </li>{/each}
    </ol>{/if}
  {#if run.status === "failed" && !recorded.length}<p class="muted">No error was recorded.</p>{/if}
  <details ontoggle={(event) => event.currentTarget.open && !log && !logError && void loadLog()}>
    <summary>Log output</summary>
    {#if logError}<ErrorBlock title="The log could not load" error={logError} retry={loadLog} />
    {:else if !log}<Loading label="Loading the log…" />
    {:else if !log.available || !log.lines?.length}<p class="muted">No output was recorded.</p>
    {:else}<pre class="code">{log.lines.map((entry) => entry.line).join("\n")}</pre>
      {#if log.truncated}<p class="muted small">Showing the first {plural(log.lines.length, "line")}.</p>{/if}{/if}
  </details>
  {#if workflowRunId}<p>
      <a href={appHref(`/activity/overview?view=runs&run=${encodeURIComponent(workflowRunId)}&anchor=workflow-trace`)}
        >Open the workflow run</a
      >
    </p>{/if}
</div>

<style>
  .run {
    border-block-start: 1px solid var(--border);
    padding-block: var(--space-3);
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
  }
  h4 {
    margin: 0;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-1) var(--space-4);
    margin-block: var(--space-2);
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
</style>
