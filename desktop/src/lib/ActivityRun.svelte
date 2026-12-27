<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // One run, whatever ran: how it ended and when, what failed and where to go next, then its output, its steps, the
  // models it called and the record akm keeps.
  import { onDestroy, untrack } from "svelte";
  import { runsHref, taskRunHref, workflowRunHref } from "./activity-address";
  import { ApiError, api, apiState, appHref, type StateResult } from "./client";
  import { duration, exactDate, number, plural } from "./format";
  import Icon from "./Icon.svelte";
  import Outcome from "./Outcome.svelte";
  import { improveView, KIND_LABEL, type RunView, statusOutcome, taskView, workflowView } from "./run-model";
  import { taskTimeline, type Timeline, workflowTimeline } from "./run-timeline";
  import RunTimeline from "./RunTimeline.svelte";
  import { runList } from "./state/runs.svelte";
  import type { ImproveRun, TaskRun, WorkflowTrace } from "./activity-types";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { rowLinks } from "./ui/row-links";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  import Time from "./ui/Time.svelte";

  let { query }: { query: URLSearchParams } = $props();
  // The page is made anew for another address, so what it is about does not change under it.
  const { task, at, workflow, improve } = untrack(() => ({
    task: query.get("task") ?? "",
    at: query.get("at") ?? "",
    workflow: query.get("workflow") ?? "",
    improve: query.get("improve") ?? "",
  }));
  const asked = task || (workflow ? "Workflow run" : improve ? "Improve run" : "Run");
  const crumbs = [{ label: "Runs", href: appHref(runList.href) }];

  let view = $state<RunView | null>(null),
    record = $state.raw<TaskRun | WorkflowTrace | ImproveRun | null>(null),
    timeline = $state.raw<Timeline | null>(null),
    log = $state.raw<StateResult<"/tasks/log"> | "none" | null>(null),
    logError = $state<unknown>(null),
    others = $state.raw<StateResult<"/tasks/history"> | null>(null),
    missing = $state(false),
    loading = $state(true),
    error = $state<unknown>(null),
    gone = false;

  async function load() {
    loading = true;
    error = null;
    try {
      if (workflow) {
        const trace = await api("/workflows/run", { id: workflow });
        [view, timeline, record] = [workflowView(trace), workflowTimeline(trace), trace];
      } else if (improve) {
        const run = await api("/improve/run", { id: improve });
        [view, record] = [improveView(run), run];
      } else {
        // A task run is named by its task and its start.
        const found = task && at ? await apiState("/tasks/history", { taskId: task, since: at, until: at }) : null;
        const run = found?.runs[0];
        missing = !run;
        if (run) {
          view = taskView(task, run);
          timeline = run.steps?.length ? taskTimeline(run.steps) : null;
          record = run;
          void loadLog();
          void loadOthers();
        }
      }
    } catch (cause) {
      if (cause instanceof ApiError && ["WORKFLOW_NOT_FOUND", "IMPROVE_RUN_NOT_FOUND"].includes(cause.code))
        missing = true;
      else error = cause;
    } finally {
      loading = false;
    }
  }
  async function loadLog() {
    logError = null;
    try {
      const read = await api("/tasks/log", { taskId: task, startedAt: at });
      log = read.available && read.lines.length ? read : "none";
    } catch (cause) {
      logError = cause;
    }
  }
  async function loadOthers() {
    // The other runs only put this one in context, so the page says nothing when they cannot be read.
    others = await apiState("/tasks/history", { taskId: task, since: "30d", limit: "200" }).catch(() => null);
  }
  void load();
  // A run that is still going is read again until it ends.
  const poll = setInterval(() => {
    if (!gone && view?.outcome === "running" && !loading && document.visibilityState === "visible") void load();
  }, 10_000);
  onDestroy(() => {
    gone = true;
    clearInterval(poll);
  });

  /** The file that says what the run does: the workflow, or the task where its bundle was recorded. */
  const source = $derived.by(() => {
    if (!record) return null;
    if ("run" in record) return { ref: record.run.workflowRef, label: "Open the workflow" };
    if ("bundle" in record && record.bundle) return { ref: `${record.bundle}//tasks/${task}`, label: "Open the task" };
    return null;
  });
  const childRun = $derived(record && "detail" in record && record.detail?.runId ? record.detail.runId : "");
  const children = $derived(record && "children" in record ? record.children : []);
  const errors = $derived(record && "errors" in record ? record.errors : null);
  const triage = $derived(
    record && "triage" in record ? (record.triage as { promoted?: number; rejected?: number } | null) : null,
  );
  const previous = $derived((others?.runs ?? []).filter((run) => run.startedAt !== at));
  const failedOf = $derived(previous.filter((run) => run.status === "failed").length);
  const has = $derived({
    process: view?.usage.some((row) => row.process) ?? false,
    engine: view?.usage.some((row) => row.engine) ?? false,
    model: view?.usage.some((row) => row.model) ?? false,
  });
  /** The log opens at its end: that is where a run that failed says why. */
  const atEnd = (element: HTMLElement) => {
    element.scrollTop = element.scrollHeight;
  };
</script>

<div class="run">
  <PageHeader title={view?.name ?? asked} {crumbs}>
    {#snippet actions()}
      {#if view?.outcome === "running"}<button class="btn-quiet" onclick={load} disabled={loading}
          ><Icon name="refresh" /> Refresh</button
        >{/if}
    {/snippet}
    {#if view}<Outcome outcome={view.outcome} /><span>{KIND_LABEL[view.kind]}</span><span
        >{exactDate(view.startedAt)} (<Time value={view.startedAt} />)</span
      >{#if view.durationMs !== null}<span>Took {duration(view.durationMs)}</span>{/if}{#if view.by}<span
          >{view.by}</span
        >{/if}{:else if !missing && !error}<span class="reserved">Loading…</span>{/if}
  </PageHeader>

  {#if error}<ErrorBlock title="The run could not load" {error} retry={load} />{:else if missing}<Empty
      text={task && !at
        ? "This address does not say which run of the task to show."
        : "akm has no record of this run. It may have been removed since."}
      ><a class="btn btn-secondary" href={appHref(task ? runsHref({ window: "90d", q: task }) : "/activity/runs")}
        >{task ? "See the runs of this task" : "See all runs"}</a
      ></Empty
    >{:else if !view || !record}<Loading label="Loading the run…" rows={12} />{:else}
    {#if view.failure}<section
        class="notice"
        class:notice-fail={view.outcome === "failed"}
        aria-label={view.outcome === "failed" ? "What failed" : "What is known"}
      >
        <h2>{view.failure.title}</h2>
        {#if view.failure.text}<p>{view.failure.text}</p>{/if}
        {#if view.failure.said}<pre class="said">{view.failure.said}</pre>{/if}
        {#if childRun || view.failure.href || source}<div class="btn-row">
            {#if childRun}<a class="btn btn-secondary" href={appHref(workflowRunHref(childRun))}
                >Open the workflow run</a
              >{:else if view.failure.href}<a class="btn btn-secondary" href={appHref(view.failure.href)}
                >{view.failure.action}</a
              >{/if}{#if source}<a
                class="btn btn-secondary"
                href={appHref(`/library/asset?ref=${encodeURIComponent(source.ref)}`)}>{source.label}</a
              >{/if}
          </div>{/if}
      </section>{:else if childRun}<p>
        <a href={appHref(workflowRunHref(childRun))}>Open the workflow run</a>
      </p>{/if}

    {#if errors && errors.count > 1}<section>
        <h2>Assets that could not be improved</h2>
        <div class="table-wrap">
          <table>
            <caption>Assets that could not be improved</caption>
            <thead><tr><th scope="col">Asset</th><th scope="col">What akm recorded</th></tr></thead>
            <tbody
              >{#each errors.shown as row, index (index)}<tr
                  ><th scope="row" class="wrap">{row.ref}</th><td class="wrap">{row.error}</td></tr
                >{/each}</tbody
            >
          </table>
        </div>
        {#if errors.count > errors.shown.length}<p class="muted">
            Showing {number(errors.shown.length)} of {plural(errors.count, "asset")}.
          </p>{/if}
      </section>{/if}

    {#if triage && (triage.promoted || triage.rejected)}<section>
        <h2>What it decided</h2>
        <p>
          {plural(triage.promoted ?? 0, "suggested change")} accepted and {number(triage.rejected ?? 0)} rejected.
          <a href={appHref("/review?status=recent")}>See recent decisions</a>
        </p>
      </section>{/if}

    {#if view.kind === "task"}<section>
        <h2>Output</h2>
        {#if logError}<ErrorBlock
            title="The output could not load"
            error={logError}
            retry={loadLog}
          />{:else if log === "none"}<p class="muted">
            No output was kept for this run.
          </p>{:else if log}<!-- svelte-ignore a11y_no_noninteractive_tabindex (A box that scrolls needs the keyboard.) -->
          <pre class="code output" tabindex="0" role="region" aria-label="Output" {@attach atEnd}>{log.lines
              .map((entry) => entry.line)
              .join("\n")}</pre>
          {#if log.truncated}<p class="muted small">
              Only the first {plural(log.lines.length, "line")} are shown.
            </p>{/if}{:else}<p class="reserved">Loading…</p>{/if}
      </section>{/if}

    {#if timeline?.rows.length}<section>
        <h2>Timeline</h2>
        <RunTimeline {timeline} />
      </section>{/if}

    {#if children.length}<section>
        <h2>Workflows it started</h2>
        <ul class="plain">
          {#each children as child (child.runId)}<li>
              <a href={appHref(workflowRunHref(child.runId))}>{child.workflowTitle || child.workflowRef}</a>
              <Outcome outcome={statusOutcome(child.status)} />
            </li>{/each}
        </ul>
      </section>{/if}

    {#if view.usage.length}<section>
        <h2>Model use</h2>
        <div class="table-wrap">
          <table>
            <caption>Model use</caption>
            <thead
              ><tr
                >{#if has.process}<th scope="col">Part of improve</th>{/if}{#if has.engine}<th scope="col"
                    >Agent or connection</th
                  >{/if}{#if has.model}<th scope="col">Model</th>{/if}<th scope="col" class="num">Calls</th><th
                  scope="col"
                  class="num">Failed</th
                ><th scope="col" class="num">Tokens</th></tr
              ></thead
            >
            <tbody
              >{#each view.usage as row, index (index)}<tr
                  >{#if has.process}<th scope="row">{row.process}</th>{/if}{#if has.engine}<td
                      >{row.engine ?? "Not recorded"}</td
                    >{/if}{#if has.model}<td class="wrap">{row.model ?? "Not recorded"}</td>{/if}<td class="num"
                    >{number(row.calls)}</td
                  ><td class="num">{number(row.failures)}</td><td class="num">{row.tokens}</td></tr
                >{/each}</tbody
            >
          </table>
        </div>
      </section>{:else if view.kind === "improve"}<section>
        <h2>Model use</h2>
        <p class="muted">No model details for this run.</p>
      </section>{/if}

    {#if previous.length}<section>
        <h2>Other runs of this task</h2>
        <p>
          {failedOf ? `${number(failedOf)} of ${plural(previous.length, "run")} failed` : `No other run failed`} in the last
          30 days.
        </p>
        <div class="table-wrap">
          <table {@attach rowLinks}>
            <caption>Other runs of this task, newest first</caption>
            <thead
              ><tr><th scope="col">Started</th><th scope="col">Result</th><th scope="col" class="num took">Took</th></tr
              ></thead
            >
            <tbody
              >{#each previous.slice(0, 5) as run (run.startedAt)}<tr
                  ><th scope="row"
                    ><a href={appHref(taskRunHref(task, run.startedAt))}>{exactDate(run.startedAt)}</a></th
                  ><td><Outcome outcome={statusOutcome(run.status)} /></td><td class="num took"
                    >{run.durationMs ? duration(run.durationMs) : ""}</td
                  ></tr
                >{/each}</tbody
            >
          </table>
        </div>
        {#if previous.length > 5}<p class="all">
            <a href={appHref(runsHref({ window: "30d", q: task }))}>View all runs of this task</a>
          </p>{/if}
      </section>{/if}

    <TechnicalDetails label="Raw record" text={JSON.stringify(record, null, 2)} />
  {/if}
</div>

<style>
  .run {
    max-inline-size: var(--reading-max);
  }
  section:not(.notice) {
    margin-block: var(--space-6);
  }
  .notice h2 {
    margin-block-end: var(--space-2);
  }
  .said {
    font-size: var(--text-s);
    white-space: pre-wrap;
  }
  .output {
    max-block-size: 24rem;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .reserved {
    visibility: hidden;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding-block: var(--space-2);
  }
  .took {
    white-space: nowrap;
  }
  .all {
    margin-block-start: var(--space-3);
  }
</style>
