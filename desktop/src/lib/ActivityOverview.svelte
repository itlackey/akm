<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { api, apiState, appHref } from "./client";
  import { navigate } from "./navigation";
  import ActivityChart from "./ActivityChart.svelte";
  import Icon from "./Icon.svelte";
  import AgentMark from "./ui/AgentMark.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import { rowLinks } from "./ui/row-links";
  import Time from "./ui/Time.svelte";
  import BackupsPrune from "./BackupsPrune.svelte";
  import { checkLabel, healthCheckAnchor } from "./home-model";
  import { verticalBars, lines, pChartLine, eventStrip, runTimeline } from "./ui/chart-view.js";
  import { weekStart } from "./ui/lib.js";
  import { duration, exactDate, number, percent, plural, shortDate } from "./format";
  import { explain } from "./messages";
  import {
    tokens,
    healthGroup,
    attentionItems,
    runTimelineRows,
    type TimelineRun,
    type TimelineRow,
  } from "./activity-presenter";
  import type {
    ActivityOverview,
    ActivityRetrieval,
    ActivityPulse,
    ActivityTaskHistory,
    ActivityRun,
    ActivityTaskRun,
    ActivityWorkflowRun,
  } from "./activity-types";
  import WorkflowTraceView from "./WorkflowTrace.svelte";
  import ImproveRunDetail from "./ImproveRunDetail.svelte";
  import TaskRunDetail from "./TaskRunDetail.svelte";
  import Outcome from "./Outcome.svelte";
  import RunOutcomes from "./RunOutcomes.svelte";
  import { outcomeCounts, improveOutcome, statusOutcome, type OutcomeRow } from "./run-model";
  let {
    data,
    retrieval,
    retrievalNote = "",
    pulse,
    pulseNote = "",
    mode = "health",
    requestedTask = "",
    requestedRun = "",
    requestedImprove = "",
    requestedAt = "",
    refreshedAt = "",
    probedAt = "",
    probe,
  }: {
    data: ActivityOverview;
    retrieval: ActivityRetrieval | null;
    /** Why the retrieval series could not be read, when akm said. */
    retrievalNote?: string;
    pulse: ActivityPulse | null;
    /** Why the weekly pulse could not be read, when akm said. */
    pulseNote?: string;
    mode?: "health" | "runs" | "usage";
    requestedTask?: string;
    /** A workflow run whose trace the Runs view shows. */
    requestedRun?: string;
    /** An improve run whose view the Runs view shows. */
    requestedImprove?: string;
    /** The start of a task run, which with the requested task names the run to open. */
    requestedAt?: string;
    refreshedAt?: string;
    probedAt?: string;
    probe: () => Promise<void>;
  } = $props();
  // Plain, not state: it only stops the same requested task being looked up twice.
  let inspectedTask = "";
  const attention = $derived(attentionItems(data, pulse));
  // A task named by the route is looked up when the Runs view asks for it.
  $effect(() => {
    if (mode !== "runs" || !requestedTask || requestedTask === inspectedTask) return;
    inspectedTask = requestedTask;
    untrack(() => void inspectTask(requestedTask, requestedAt));
  });
  // An improve run named by the address opens its view, when it is among the runs akm returns.
  $effect(() => {
    if (mode !== "runs" || !requestedImprove) return;
    untrack(() => void openImproveRun(requestedImprove));
  });
  let improveMissing = $state(""),
    improveId = $state(""),
    improveLookups = 0;
  // A run among the latest ten is already in hand; any other is read by id.
  async function openImproveRun(id: string) {
    const mine = ++improveLookups;
    const listed = data.improveRuns.find((run) => run.id === id);
    if (listed) {
      selectedRun = listed;
      improveMissing = "";
      return;
    }
    try {
      const run = await api("/improve/run", { id });
      if (mine !== improveLookups) return;
      selectedRun = run;
      improveMissing = "";
    } catch {
      if (mine !== improveLookups) return;
      selectedRun = null;
      improveMissing = id;
    }
  }
  let taskPanel = $state<HTMLElement>(),
    runPanel = $state<HTMLElement>(),
    runTrigger: HTMLElement | null = null,
    taskTrigger: HTMLElement | null = null;
  function inspectRun(run: ActivityRun | null) {
    runTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    selectedRun = run;
  }
  async function closeRun() {
    selectedRun = null;
    await tick();
    runTrigger?.focus();
  }
  async function closeTask() {
    selection++;
    history = null;
    taskBusy = false;
    await tick();
    taskTrigger?.focus();
  }
  // Opening a run moves focus to its panel.
  $effect(() => {
    if (selectedRun) void revealRun(selectedRun);
  });
  async function revealRun(_run: ActivityRun) {
    await tick();
    runPanel?.focus({ preventScroll: true });
    runPanel?.scrollIntoView({ block: "start" });
  }
  let openRun = $state("");
  let taskId = $state(""),
    history = $state<ActivityTaskHistory | null>(null),
    taskError = $state(""),
    taskBusy = $state(false),
    selectedRun = $state<ActivityRun | null>(null),
    selection = 0,
    probing = $state(false);
  // `said` is the group's count inside a sentence ("1 warning, 3 not checked"), for the line that reports a probe.
  const groups = [
    { key: "fail", label: "Failing", said: (n: number) => `${n} failing` },
    { key: "warn", label: "Warnings", said: (n: number) => plural(n, "warning") },
    { key: "off", label: "Turned off", said: (n: number) => `${n} turned off` },
    { key: "not-probed", label: "Not checked", said: (n: number) => `${n} not checked` },
    { key: "blocked", label: "Could not check", said: (n: number) => `${n} could not be checked` },
    { key: "idle", label: "No data yet", said: (n: number) => `${n} with no data yet` },
    { key: "pass", label: "Passing", said: (n: number) => `${n} passing` },
  ];
  // What the last "Run all checks" came to, for the status line; empty until one has run.
  let probeSaid = $state("");
  let workflowsShown = $state(50);
  const checks = $derived([...(data.health?.hardChecks ?? []), ...(data.health?.advisories ?? [])]);
  const classified = $derived(checks.map((check) => ({ check, group: healthGroup(check) })));
  const grouped = (key: string) => classified.filter((item) => item.group === key).length;
  // What did not run, for the header.
  const notRun = $derived(
    groups
      .filter((group) => ["off", "not-probed", "blocked"].includes(group.key) && grouped(group.key))
      .map((group) => group.said(grouped(group.key)))
      .join(", "),
  );
  const metrics = $derived(data.metrics);
  const weekly = $derived(retrieval?.weekly ?? []);
  const weekLabel = (row: { week: string; partial: boolean }) =>
    `${row.week.slice(5)}${row.partial ? " (unfinished)" : ""}`;
  const activity = $derived(metrics?.usage.daily ?? []);
  const processes = $derived(Object.entries(metrics?.llm.byProcess ?? {}).sort((a, b) => b[1].calls - a[1].calls));
  const tasks = $derived(metrics?.tasks.byTask ?? data.taskFailures ?? []);
  const runs = $derived(data.improveRuns);
  // The timeline reads every task run and workflow run of the window once, when Runs is shown.
  let taskRuns = $state<ActivityTaskRun[]>([]);
  let workflowRuns = $state<ActivityWorkflowRun[]>([]);
  let runsReading = $state(true);
  /** The reason akm gave for not returning task and workflow runs, or why the read failed. */
  let runsFailure = $state("");
  const runsUnknown = $derived(runsReading ? "Loading…" : runsFailure ? "No data" : null);
  let runsFor = 0;
  $effect(() => {
    if (mode !== "runs") return;
    const since = metrics?.window.since ?? "30d";
    const mine = ++runsFor;
    runsReading = true;
    runsFailure = "";
    void Promise.all([apiState("/tasks/runs", { since }), apiState("/workflows/runs", { since })]).then(
      ([tasks, workflows]) => {
        if (mine !== runsFor) return;
        taskRuns = tasks.runs;
        workflowRuns = workflows.runs;
        runsReading = false;
        runsFailure = "";
      },
      (cause: Error) => {
        if (mine !== runsFor) return;
        runsReading = false;
        runsFailure = cause.message;
      },
    );
  });
  const timeline = $derived(runTimelineRows(data, taskRuns, workflowRuns));
  const kindOutcomes = (kind: TimelineRow["kind"]) =>
    timeline.filter((row) => row.kind === kind).flatMap((row) => row.runs.map((run) => run.outcome));
  const outcomeRows = $derived<OutcomeRow[]>([
    {
      label: "Improve",
      counts: outcomeCounts(kindOutcomes("improve")),
      note: "Of the latest 10 improve runs.",
      unknown: data.errors?.state && explain(data.errors.state).message,
    },
    {
      label: "Tasks",
      counts: outcomeCounts(kindOutcomes("task")),
      failed: [
        ...new Set(
          timeline
            .filter((row) => row.kind === "task" && row.runs.some((run) => run.tone === "fail"))
            .map((row) => row.name),
        ),
      ],
      unknown: runsUnknown ?? undefined,
    },
    {
      label: "Workflows",
      counts: outcomeCounts(kindOutcomes("workflow")),
      unknown: runsUnknown ?? undefined,
    },
  ]);
  const timelineSaid = (run: TimelineRun) =>
    run.durationMs === null ? run.said : `${run.said}, took ${duration(run.durationMs)}`;
  async function inspectTask(id = taskId, at = "") {
    taskTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const mine = ++selection;
    taskId = id;
    taskBusy = true;
    taskError = "";
    history = null;
    openRun = at;
    try {
      const result = await api("/tasks/history", {
        taskId: id,
        since: metrics?.window.since ?? "30d",
      });
      if (mine === selection) history = result;
    } catch (error) {
      if (mine === selection) taskError = (error as Error).message;
    } finally {
      if (mine === selection) {
        taskBusy = false;
        await tick();
        taskPanel?.focus();
      }
    }
  }
  /** The button stays focusable while it runs (aria-disabled), so this refuses a second run. */
  async function runChecks() {
    if (probing) return;
    probing = true;
    probeSaid = "";
    const before = probedAt;
    try {
      await probe();
    } finally {
      probing = false;
    }
    // A probe that failed leaves `probedAt` as it was, and the view above this one shows why as an alert.
    if (probedAt !== before)
      probeSaid = `Checks finished: ${groups
        .filter((group) => grouped(group.key))
        .map((group) => group.said(grouped(group.key)))
        .join(", ")}.`;
  }
  onDestroy(() => {
    selection++;
  });
</script>

{#if data.errors && Object.keys(data.errors).length}<div class="notice notice-warn" role="status">
    <h2>Some of this page could not load</h2>
    <ul>
      {#each Object.entries(data.errors) as [name, message]}<li>{name}: {explain(message).message}</li>{/each}
    </ul>
  </div>{/if}
{#if mode === "health"}
  <div class="health-overview">
    <h2>
      {data.health
        ? ({ pass: "All checks pass", warn: "Some checks need attention", fail: "Some checks failed" }[
            data.health.status
          ] ?? data.health.status)
        : "Health could not load"}
    </h2>
    <p>
      {#if refreshedAt}Checked <Time value={refreshedAt} />.{/if}
      {#if notRun}{notRun}.{/if}
    </p>
  </div>
  <section class="attention" aria-labelledby="attention-title">
    <h2 id="attention-title">Needs attention</h2>
    {#if attention.length}{#each [{ label: "Issues", items: attention.filter((item) => item.tone !== "work") }, { label: "Work to review", items: attention.filter((item) => item.tone === "work") }] as group}{#if group.items.length}<div
            class="attention-group"
          >
            <h3>{group.label}</h3>
            <ul class="attention-list">
              {#each group.items as item}{@const line = `${item.text}${item.check ? `: ${checkLabel(item.check)}` : ""}`}
                <li>
                  <!-- The name says the dot's colour in words and keeps the text and the action apart as two phrases. -->
                  <a
                    href={appHref(item.href)}
                    aria-label={`${item.tone === "fail" ? "Failure: " : item.tone === "warn" ? "Warning: " : ""}${line}. ${item.action}`}
                    ><i
                      class="signal"
                      class:fail={item.tone === "fail"}
                      class:warn={item.tone === "warn"}
                      aria-hidden="true"
                    ></i><span>{line}</span><span class="attention-action"
                      >{item.action}<Icon name="arrow-right" /></span
                    ></a
                  >
                </li>{/each}
            </ul>
          </div>{/if}{/each}
    {:else}<Empty
        text={data.health && pulse
          ? "Nothing needs attention."
          : "Some checks could not load, so this list may be incomplete."}
      />{/if}
  </section>
  <section id="health" class="activity-section" aria-busy={probing}>
    <div class="trends-head">
      <h2>Health checks</h2>
      <!-- Busy, not disabled: a disabled button drops keyboard focus to the page. -->
      <button onclick={runChecks} aria-disabled={probing} aria-describedby="health-probe-note"
        >{probing ? "Checking…" : "Run all checks"}</button
      >
    </div>
    <p class="muted small" id="health-probe-note">Also tests your connections, which uses the network.</p>
    <!-- Always in the page, so the start and the result of a probe are heard, not only repainted. -->
    <p class="muted small probe-said" role="status">{probing ? "Running all checks…" : probeSaid}</p>
    {#each groups as group}{@const items = classified.filter(
        (item) => item.group === group.key,
      )}{#if items.length}<section id={`health-${group.key}`} class="check-group" aria-label={group.label}>
          <h3>
            {group.label}{" "}<span class="muted"
              >{items.length}<span class="sr-only">{items.length === 1 ? " check" : " checks"}</span></span
            >
          </h3>
          <ul class="checks">
            {#each items as { check }}<li class="check" id={healthCheckAnchor(check.name)}>
                <div class="check-name">
                  <h4>{checkLabel(check.name)}</h4>
                  <span class="check-id muted small mono"><span class="sr-only">{"Check id: "}</span>{check.name}</span>
                </div>
                <p>{check.message}</p>
                {#if check.name === "data-dir-usage" && check.status === "warn"}<BackupsPrune />{/if}
                {#if check.evidence}<details class="check-evidence">
                    <summary>Details<span class="sr-only">{" "}of {checkLabel(check.name)}</span></summary>
                    <pre class="code">{JSON.stringify(check.evidence, null, 2)}</pre>
                  </details>{/if}
              </li>{/each}
          </ul>
        </section>{/if}{/each}{#if !data.health}<Empty text="The health checks could not load." />{/if}
  </section>
{:else if mode === "usage"}
  {#if metrics && !data.errors?.state}<div class="metric-summary" aria-label="Activity in this period">
      <span><strong>{number(metrics.usage.totals.searches)}</strong> searches</span><span
        ><strong>{number(metrics.usage.totals.shows)}</strong> assets opened</span
      ><span
        ><strong>{number(Object.values(metrics.proposals.byStatus).reduce((sum, count) => sum + count, 0))}</strong> suggested
        changes updated</span
      ><span>Median search time <strong>{duration(metrics.usage.searchMedianMs)}</strong></span>
    </div>{/if}
  <section class="weekly-context" aria-labelledby="pulse-title">
    <h2 id="pulse-title">Last 7 days</h2>
    {#if pulse}<div class="weekly-values">
        <p>
          <span
            >Searches with no results: <strong
              >{pulse.tiles.foundNothing.n ? percent(pulse.tiles.foundNothing.rate) : "No searches"}</strong
            >{#if pulse.tiles.foundNothing.n}{" "}({pulse.tiles.foundNothing.x} of {pulse.tiles.foundNothing
                .n}){/if}</span
          ><span class="muted"
            >{pulse.tiles.foundNothing.usual.state === "low-data"
              ? "Not enough searches yet to compare."
              : `${pulse.tiles.foundNothing.usual.state[0].toUpperCase()}${pulse.tiles.foundNothing.usual.state.slice(1)} your usual ${percent(pulse.tiles.foundNothing.usual.low)} to ${percent(pulse.tiles.foundNothing.usual.high)}.`}</span
          >
        </p>
        <p>
          <span
            >Negative feedback: <strong>{pulse.tiles.negativeFeedback.count}</strong> on {plural(
              pulse.tiles.negativeFeedback.assets,
              "asset",
            )}</span
          ><span class="muted"
            >{pulse.tiles.negativeFeedback.usual.state === "low-data"
              ? "Not enough weeks yet to compare."
              : `Usually ${number(pulse.tiles.negativeFeedback.usual.low)} to ${number(pulse.tiles.negativeFeedback.usual.high)} a week.`}</span
          >
        </p>
      </div>{:else}<p class="muted">
        No data.{pulseNote ? ` ${pulseNote}` : ""}
      </p>{/if}
  </section>

  {#if !metrics || data.errors?.state}<ErrorBlock
      title="Usage could not load"
      error={data.errors?.state ?? ""}
    />{:else}
    <section id="activity-trends" aria-label="Search and model trends">
      <div class="chart-grid">
        {#if weekly.some((row) => row.n > 0)}<div class="chart-wide">
            <ActivityChart
              id="activity-retrieval-rate"
              legend={[
                { name: "Searches with no results", index: 0 },
                ...(retrieval?.enoughHistory
                  ? [
                      { name: "Usual range", index: 0, band: true },
                      { name: "Usual", index: 5 },
                    ]
                  : []),
              ]}
              heading="Is search finding what you need?"
              description="Share of searches with no results each week. A hollow mark is an unfinished week."
              option={() =>
                pChartLine(weekly.map(weekLabel), weekly, retrieval?.centre, {
                  name: "No results",
                  unit: "No results",
                })}
            >
              <table>
                <caption>Searches with no results by week</caption><thead
                  ><tr
                    ><th>Week of</th><th class="num">Searches</th><th class="num">No results</th><th class="num"
                      >Share</th
                    ><th class="num">Usual range</th><th>Compared</th></tr
                  ></thead
                ><tbody
                  >{#each weekly as row}<tr
                      ><th>{row.week}{row.partial ? " (unfinished)" : ""}</th><td class="num">{number(row.n)}</td><td
                        class="num">{number(row.x)}</td
                      ><td class="num">{percent(row.rate)}</td><td class="num"
                        >{row.lower === null || row.upper === null
                          ? "No data"
                          : `${percent(row.lower)} to ${percent(row.upper)}`}</td
                      ><td
                        >{row.partial
                          ? "Unfinished week"
                          : row.signal
                            ? "Unusual"
                            : row.lower === null
                              ? "No data"
                              : row.n
                                ? "Within range"
                                : "No searches"}</td
                      ></tr
                    >{/each}</tbody
                >
              </table>
            </ActivityChart>
            <ActivityChart
              id="activity-retrieval-events"
              heading="Improve runs"
              description="Runs in the same weeks."
              height="strip"
              option={(token) =>
                eventStrip(
                  weekly.map(weekLabel),
                  runs
                    .filter((run) => run.ok !== null)
                    .map((run) => ({
                      index: weekly.findIndex((row) => row.week === weekStart(run.startedAt)),
                      tone: run.ok === false ? "fail" : "ok",
                    }))
                    .filter((event) => event.index >= 0),
                  { name: "Improve runs", token },
                )}
              ><table>
                <caption>Improve runs</caption><thead><tr><th>Started</th><th>Result</th></tr></thead><tbody
                  >{#each runs as run}<tr
                      ><td
                        ><button class="btn-link" aria-label={`Open run ${run.id}`} onclick={() => inspectRun(run)}
                          ><Time value={run.startedAt} /></button
                        ></td
                      ><td><Outcome outcome={improveOutcome(run)} /></td></tr
                    >{/each}</tbody
                >
              </table></ActivityChart
            >
            <ActivityChart
              id="activity-retrieval-searches"
              heading="Searches per week"
              height="short"
              option={() =>
                verticalBars(
                  weekly.map(weekLabel),
                  [{ name: "Searches", data: weekly.map((row) => row.n) }],
                  "Searches",
                )}
              ><table>
                <caption>Searches per week</caption><thead><tr><th>Week</th><th class="num">Searches</th></tr></thead
                ><tbody
                  >{#each weekly as row}<tr
                      ><th>{row.week}{row.partial ? " (unfinished)" : ""}</th><td class="num">{number(row.n)}</td></tr
                    >{/each}</tbody
                >
              </table></ActivityChart
            >
            <ActivityChart
              id="activity-latency"
              heading="Median search time by day"
              description="A gap is a day with no recorded time."
              height="short"
              option={() =>
                lines(
                  (retrieval?.daily ?? []).map((row) => row.date.slice(5)),
                  [{ name: "Median search time", data: (retrieval?.daily ?? []).map((row) => row.medianMs) }],
                  "Milliseconds",
                )}
              ><table>
                <caption>Median search time by day</caption><thead
                  ><tr><th>Day (UTC)</th><th class="num">Searches</th><th class="num">Median time</th></tr></thead
                ><tbody
                  >{#each retrieval?.daily ?? [] as row}<tr
                      ><th>{row.date}</th><td class="num">{number(row.searches)}</td><td class="num"
                        >{duration(row.medianMs)}</td
                      ></tr
                    >{/each}</tbody
                >
              </table></ActivityChart
            >
          </div>{:else}<section class="chart-card chart-wide">
            <h2>Is search finding what you need?</h2>
            <Empty
              text={retrieval
                ? "No searches in this period."
                : `This could not load.${retrievalNote ? ` ${retrievalNote}` : ""}`}
            />
          </section>{/if}
        <ActivityChart
          id="activity-operations"
          legend={["Search", "Curate", "Show", "Feedback"].map((name, index) => ({ name, index }))}
          heading="Feedback and use"
          description="By day, in UTC. Today is not over yet."
          option={() =>
            verticalBars(
              activity.map((row) => row.day.slice(5)),
              ["search", "curate", "show", "feedback"].map((key, index) => ({
                name: ["Search", "Curate", "Show", "Feedback"][index],
                stack: "total",
                colorIndex: index,
                data: activity.map((row) => row[key as "search" | "curate" | "show" | "feedback"]),
              })),
              "Operations",
            )}
          ><table>
            <caption>Feedback and use by day</caption><thead
              ><tr
                ><th>Day (UTC)</th>{#each ["Search", "Curate", "Show", "Feedback"] as name}<th class="num">{name}</th
                  >{/each}</tr
              ></thead
            ><tbody
              >{#each activity as row}<tr
                  ><th>{row.day}{row.partial ? " (unfinished)" : ""}</th
                  >{#each [row.search, row.curate, row.show, row.feedback] as count}<td class="num">{number(count)}</td
                    >{/each}</tr
                >{/each}</tbody
            >
          </table></ActivityChart
        >
        <ActivityChart
          id="activity-models"
          empty={processes.length ? "" : "No model calls in this period."}
          legend={[
            { name: "Model calls", index: 0 },
            { name: "Failures", index: 3 },
          ]}
          heading="Model calls"
          description={`Tokens are known for ${number(metrics.llm.usageCalls ?? 0)} of ${plural(metrics.llm.calls, "call")}.`}
          option={() =>
            verticalBars(
              processes.map(([name]) => name),
              [
                { name: "Calls", data: processes.map(([, row]) => row.calls) },
                { name: "Failures", data: processes.map(([, row]) => row.failures), colorIndex: 3 },
              ],
              "Calls",
            )}
        >
          {#each [{ name: "By process", rows: processes }, { name: "By agent or connection", rows: Object.entries(metrics.llm.byEngine) }, { name: "By stage", rows: Object.entries(metrics.llm.byStage) }] as group}<table
            >
              <caption>{group.name}</caption><thead
                ><tr
                  ><th>{group.name.slice(3, 4).toUpperCase() + group.name.slice(4)}</th
                  >{#each ["Calls", "Failures", "Tokens", "Calls with tokens", "Total time"] as name}<th class="num"
                      >{name}</th
                    >{/each}</tr
                ></thead
              ><tbody
                >{#each group.rows as [name, row]}<tr
                    ><th>{name}</th><td class="num">{number(row.calls)}</td><td class="num">{number(row.failures)}</td
                    ><td class="num">{tokens(row)}</td><td class="num">{number(row.usageCalls)}</td><td class="num"
                      >{duration(row.totalDurationMs)}</td
                    ></tr
                  >{/each}</tbody
              >
            </table>
            {#if !group.rows.length}<Empty text="No calls in this period." />{/if}{/each}
          <table>
            <caption>Workflow tokens by model</caption><thead><tr><th>Model</th><th class="num">Tokens</th></tr></thead
            ><tbody
              >{#each Object.entries(metrics.workflows?.byModel ?? {}) as [model, count]}<tr
                  ><th>{model}</th><td class="num">{number(count)}</td></tr
                >{/each}</tbody
            >
          </table>
        </ActivityChart>
      </div>
    </section>
    {#if metrics.notes?.length}<aside class="coverage" aria-label="Notes">
        <h3>Notes from akm</h3>
        <ul>
          {#each metrics.notes as note}<li>{note}</li>{/each}
        </ul>
      </aside>{/if}
  {/if}
  {#if pulse}<p class="improve-line">
      In the last {pulse.improveLine.weeks} weeks akm suggested {plural(pulse.improveLine.proposed, "change")}. {pulse
        .improveLine.accepted} accepted, {pulse.improveLine.rejected} rejected, {pulse.improveLine.waiting} waiting.
      <a href={appHref("/activity/improve")}>See improve impact</a>
    </p>{/if}
{:else if mode === "runs"}
  {#if metrics}<RunOutcomes rows={outcomeRows} oninspect={inspectTask} />{/if}
  {#if timeline.length && metrics}<section id="run-timeline" class="activity-section">
      <ActivityChart
        id="activity-run-timeline"
        heading="Run timeline"
        rows={timeline.length}
        description="Select a mark to open its run."
        legend={[
          { name: "Completed", index: 0, color: "--ok", shape: "circle" },
          { name: "Failed", index: 0, color: "--fail", shape: "triangle" },
          { name: "Running or no result", index: 0, color: "--muted", shape: "diamond" },
        ]}
        option={(token) =>
          runTimeline(timeline, {
            since: metrics.window.since,
            until: metrics.window.until,
            token,
            say: timelineSaid,
          })}
        onSelect={(event) => {
          const mark = event.data as { row?: string; run?: TimelineRun } | undefined;
          if (mark?.run?.runId) {
            void navigate(
              `/activity/overview?view=runs&run=${encodeURIComponent(mark.run.runId)}&anchor=workflow-trace`,
            );
            return;
          }
          if (mark?.run?.improveId) {
            void navigate(
              `/activity/overview?view=runs&improve=${encodeURIComponent(mark.run.improveId)}&anchor=improve-run`,
            );
            return;
          }
          const task = timeline.find((row) => row.name === mark?.row)?.task;
          if (task) void inspectTask(task, mark?.run?.taskAt);
        }}
        ><table>
          <caption>Runs on the timeline</caption><thead
            ><tr><th>Name</th><th class="num">Runs</th><th class="num">Failed</th><th>Latest run</th></tr></thead
          ><tbody
            >{#each timeline as row}<tr
                ><th>{row.name}</th><td class="num"
                  >{number(row.runs.length)}{row.recorded !== null && row.recorded > row.runs.length
                    ? ` of ${number(row.recorded)}`
                    : ""}</td
                ><td class="num">{number(row.runs.filter((run) => run.tone === "fail").length)}</td><td
                  ><Time
                    value={row.runs
                      .map((run) => run.at)
                      .sort()
                      .at(-1)}
                  /></td
                ></tr
              >{/each}</tbody
          >
        </table>
      </ActivityChart>
    </section>{/if}
  {#if runsFailure}<ErrorBlock title="Task and workflow runs could not load" error={runsFailure} />{/if}
  {#if requestedRun}<WorkflowTraceView id={requestedRun} />{/if}
  <section id="workflow-runs" class="activity-section">
    <h2>Workflow runs</h2>
    {#if workflowRuns.length}<div class="table-wrap">
        <table {@attach rowLinks}>
          <caption>Workflow runs, newest first</caption><thead
            ><tr><th>Workflow</th><th>Status</th><th>Started</th><th class="num">Took</th><th>Agent</th></tr></thead
          ><tbody
            >{#each workflowRuns.slice(0, workflowsShown) as run}<tr
                ><th
                  ><a
                    href={appHref(
                      `/activity/overview?view=runs&run=${encodeURIComponent(run.id)}&anchor=workflow-trace`,
                    )}>{run.title || run.workflowRef}</a
                  ></th
                ><td><Outcome outcome={statusOutcome(run.status)} /></td><td><Time value={run.createdAt} /></td><td
                  class="num"
                  >{run.completedAt ? duration(Date.parse(run.completedAt) - Date.parse(run.createdAt)) : ""}</td
                ><td
                  >{#if run.harness}<AgentMark agent={run.harness} />{:else}Not recorded{/if}</td
                ></tr
              >{/each}</tbody
          >
        </table>
      </div>
      <ShowMore bind:shown={workflowsShown} total={workflowRuns.length} one="workflow run" />
    {:else if runsReading}<Loading label="Loading workflow runs…" />{:else if !runsFailure}<Empty
        text="No workflow runs in this period."
      />{/if}
  </section>
  <section id="automation" class="activity-section">
    <h2>Scheduled tasks</h2>
    {#if data.taskFailures === null}<Empty text="Task runs could not load." />{/if}
    {#if tasks.length}<div class="table-wrap">
        <table>
          <caption>Scheduled tasks</caption><thead
            ><tr><th>Task</th><th class="num">Runs</th><th class="num">Failed</th><th class="num">Median time</th></tr
            ></thead
          ><tbody
            >{#each tasks as task}<tr
                ><th><button class="btn-link" onclick={() => inspectTask(task.taskId)}>{task.taskId}</button></th><td
                  class="num">{number(task.runs)}</td
                ><td class="num">{number(task.failed)}</td><td class="num">{duration(task.medianMs)}</td></tr
              >{/each}</tbody
          >
        </table>
      </div>{:else if data.taskFailures !== null}<Empty text="No task runs in this period." />{/if}
    <form
      class="task-lookup"
      onsubmit={(event) => {
        event.preventDefault();
        void inspectTask();
      }}
    >
      <label>Task id<input bind:value={taskId} required placeholder="tasks/daily-review" /></label><button
        disabled={taskBusy}>View runs</button
      >
    </form>
    {#if taskBusy}<Loading label="Loading the task's runs…" />{/if}{#if taskError}<ErrorBlock
        title="The task's runs could not load"
        error={taskError}
      />{/if}
    {#if history}<section
        class="drill-panel"
        tabindex="-1"
        bind:this={taskPanel}
        aria-label="Task run details"
        aria-live="polite"
      >
        <button class="btn-quiet return-action" onclick={closeTask}><Icon name="arrow-left" /> Back to tasks</button>
        <h3>{taskId}</h3>
        {#if !history.available}<Empty text="The task's runs could not load." />{:else}<p class="muted">
            {number(history.count)} of {plural(history.totalCount, "run")}
          </p>
          <div class="table-wrap">
            <table>
              <caption>Runs of {taskId}</caption><thead
                ><tr><th>Started</th><th>Status</th><th class="num">Took</th><th>Result</th></tr></thead
              ><tbody
                >{#each history.runs as run}<tr class:open-run={run.startedAt === openRun}
                    ><td
                      ><button
                        class="btn-link"
                        aria-label={`Open run started ${exactDate(run.startedAt)}`}
                        aria-pressed={run.startedAt === openRun}
                        onclick={() => (openRun = run.startedAt === openRun ? "" : run.startedAt)}
                        ><Time value={run.startedAt} /></button
                      ></td
                    ><td><Outcome outcome={statusOutcome(run.status)} /></td><td class="num"
                      >{duration(run.durationMs)}</td
                    ><td
                      >{#if run.detail}<details>
                          <summary>{String(run.detail.reason ?? run.detail.error ?? "Details")}</summary>
                          <pre class="code">{JSON.stringify(run.detail, null, 2)}</pre>
                        </details>{/if}</td
                    ></tr
                  >{/each}</tbody
              >
            </table>
          </div>
          {#each history.runs.filter((run) => run.startedAt === openRun) as run}<TaskRunDetail
              {taskId}
              {run}
            />{/each}{/if}
      </section>{/if}
  </section>
  <section id="run-history" class="activity-section" aria-label="Improve run history">
    <ActivityChart
      id="activity-run-duration"
      heading="Latest improve runs"
      description="How long each run took, oldest first. Select a bar to open its run."
      legend={[
        { name: "Completed", index: 0, color: "--ok" },
        { name: "Failed", index: 0, color: "--fail" },
        { name: "No result", index: 0, color: "--muted" },
      ]}
      option={(token) => {
        const ordered = [...runs].reverse();
        return {
          xAxis: {
            type: "category",
            data: ordered.map((run) => shortDate(run.startedAt)),
            axisLabel: { hideOverlap: true },
          },
          yAxis: { type: "value", name: "Minutes", min: 0 },
          series: [
            {
              type: "bar",
              name: "Run duration",
              barMaxWidth: 28,
              data: ordered.map((run) => ({
                value: run.durationMs === null ? null : Math.round(run.durationMs / 6000) / 10,
                itemStyle: {
                  color: token(run.ok === true ? "--ok" : run.ok === false ? "--fail" : "--muted"),
                  borderRadius: [4, 4, 0, 0],
                },
              })),
            },
          ],
        };
      }}
      onSelect={(event) => inspectRun([...runs].reverse()[event.dataIndex] ?? null)}
      ><table>
        <caption>Latest improve runs</caption><thead
          ><tr
            ><th>Started</th><th>Status</th><th>Strategy</th><th class="num">Took</th><th class="num">Calls</th><th
              class="num">Failed calls</th
            ></tr
          ></thead
        ><tbody
          >{#each runs as run}<tr
              ><th
                ><button class="btn-link" aria-label={`Open run ${run.id}`} onclick={() => inspectRun(run)}
                  ><Time value={run.startedAt} /></button
                >
                <div class="muted small mono">{run.id}</div></th
              ><td><Outcome outcome={improveOutcome(run)} /></td><td>{run.strategy}</td><td class="num"
                >{duration(run.durationMs)}</td
              ><td class="num">{number(run.modelCalls.total)}</td><td class="num">{number(run.modelCalls.failures)}</td
              ></tr
            >{/each}</tbody
        >
      </table>
      {#if !runs.length}<Empty text="No improve runs yet." />{/if}</ActivityChart
    >
  </section>
{/if}
<form
  class="task-lookup"
  onsubmit={(event) => {
    event.preventDefault();
    if (improveId.trim()) void openImproveRun(improveId.trim());
  }}
>
  <label>Improve run id<input bind:value={improveId} required placeholder="Id of any run" /></label><button
    >Open run</button
  >
</form>
{#if improveMissing && !selectedRun}<p class="notice notice-warn" role="status">
    There is no improve run with the id {improveMissing}.
  </p>{/if}
{#if selectedRun}<div id="improve-run" tabindex="-1">
    <ImproveRunDetail run={selectedRun} onClose={closeRun} bind:panel={runPanel} />
  </div>{/if}

<style>
  .health-overview {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-4);
    padding-block: var(--space-4);
    border-bottom: 1px solid var(--border);
  }
  .health-overview h2 {
    margin: 0;
    font-size: var(--text-l);
  }
  .health-overview p {
    margin: 0;
    color: var(--muted);
  }
  /* Prose keeps a readable measure on a wide monitor instead of running edge to edge. */
  .check p,
  .coverage {
    max-width: 75ch;
  }
  .trends-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2) var(--space-4);
  }
  .attention {
    margin-block: var(--space-6);
  }
  .attention h2 {
    font-size: var(--text-l);
    margin-block: 0 var(--space-4);
  }
  .attention-list {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .attention-list li {
    border-bottom: 1px solid var(--border);
  }
  .attention-list a {
    display: grid;
    grid-template-columns: 0.65rem minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-4);
    padding: var(--space-4) 0;
    text-decoration: none;
    color: var(--text);
    font-size: var(--text-s);
  }
  .attention-list a:hover {
    color: var(--accent);
  }
  .attention-action {
    color: var(--accent);
    font-size: var(--text-s);
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .attention-group {
    margin-block: var(--space-5);
  }
  .attention-group h3 {
    font-size: var(--text-s);
    color: var(--muted);
    margin: 0;
  }
  .check-group {
    margin-block: var(--space-5);
  }
  .check-group h3 {
    font-size: var(--text-s);
    display: flex;
    gap: var(--space-3);
    margin: 0 0 var(--space-2);
  }
  .checks {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  .check {
    display: grid;
    grid-template-columns: minmax(10rem, 24%) minmax(0, 1fr);
    gap: var(--space-2) var(--space-5);
    padding: var(--space-3) 0;
    border-bottom: 1px solid var(--border);
    font-size: var(--text-s);
  }
  .check-name {
    overflow-wrap: anywhere;
  }
  /* A heading for navigation, drawn as the label it always was: inline, with its id after it. */
  .check h4 {
    display: inline;
    margin: 0;
    font-size: inherit;
    font-weight: var(--weight-medium);
    color: inherit;
  }
  /* Empty until a probe has run; then it takes a line. */
  .probe-said:empty {
    margin: 0;
  }
  .check p {
    margin: 0;
    color: var(--muted);
  }
  .check-evidence {
    grid-column: 2;
    margin: 0;
  }
  .coverage {
    color: var(--muted);
    font-size: var(--text-xs);
    margin-block: var(--space-6);
  }
  .coverage h3 {
    font-size: inherit;
    margin: 0;
  }
  .coverage ul {
    padding-left: var(--space-4);
  }
  .return-action {
    margin-bottom: var(--space-4);
  }
  .signal {
    block-size: 0.5rem;
    inline-size: 0.5rem;
    border-radius: 50%;
    background: var(--muted);
  }
  .signal.fail {
    background: var(--fail);
  }
  .signal.warn {
    background: var(--warn);
  }
  .metric-summary {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-4) var(--space-6);
    padding: var(--space-4) 0;
    margin-bottom: var(--space-5);
    border-block: 1px solid var(--border);
    font-size: var(--text-s);
  }
  .metric-summary strong {
    font-variant-numeric: tabular-nums;
  }
  .weekly-context {
    margin: 0 0 var(--space-5);
    display: grid;
    grid-template-columns: 7rem minmax(0, 1fr);
    gap: var(--space-4);
    font-size: var(--text-s);
  }
  .weekly-context h2 {
    font-size: inherit;
    margin: 0;
    color: var(--muted);
  }
  .weekly-values {
    display: flex;
    gap: var(--space-4) var(--space-6);
    flex-wrap: wrap;
  }
  .weekly-values p {
    display: grid;
    gap: var(--space-1);
    margin: 0;
  }
  .improve-line {
    font-size: var(--text-xs);
    color: var(--muted);
    margin-block: var(--space-4) var(--space-6);
    border: 0;
    padding: 0;
    background: none;
    box-shadow: none;
  }
  .task-lookup {
    display: flex;
    gap: var(--space-3);
    align-items: end;
    margin: var(--space-5) 0;
    flex-wrap: wrap;
  }
  .task-lookup label {
    display: grid;
    gap: var(--space-2);
  }
  .activity-section {
    margin-block: var(--space-6);
  }
  .activity-section h2 {
    font-size: var(--text-l);
  }
  .drill-panel {
    padding: var(--space-5);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    margin-block: var(--space-5);
  }
  pre {
    max-width: 100%;
    overflow: auto;
  }
  .chart-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-6);
  }
  .chart-wide {
    display: grid;
    gap: var(--space-6);
  }
  @media (width < 48rem) {
    .attention-list a {
      grid-template-columns: 0.65rem minmax(0, 1fr);
    }
    .attention-action {
      grid-column: 2;
    }
    .check {
      grid-template-columns: 1fr;
      gap: var(--space-1);
    }
    .check-evidence {
      grid-column: 1;
    }
    .weekly-context {
      grid-template-columns: 1fr;
      gap: var(--space-2);
    }
  }
</style>
