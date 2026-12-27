<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { api, apiState, appHref } from "./client";
  import { navigate } from "./navigation";
  import ActivityChart from "./ActivityChart.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import { rowLinks } from "./ui/row-links";
  import Time from "./ui/Time.svelte";
  import { verticalBars, lines, stepLine } from "./ui/chart-view.js";
  import { outcomeClasses } from "./activity-presenter";
  import { exactDate, number, percent, plural } from "./format";
  import { explain } from "./messages";
  import type { ActivityImpact, ActivityRetrieval } from "./activity-types";
  import type { Proposal } from "./types";
  let {
    impact,
    retrieval,
    retrievalNote = "",
    selectedProcess = $bindable(""),
  }: {
    impact: ActivityImpact;
    retrieval: ActivityRetrieval | null;
    /** Why the retrieval series could not be read, when akm said. */
    retrievalNote?: string;
    selectedProcess?: string;
  } = $props();
  const recorded = $derived(impact.available ? impact : null);
  let drillPanel = $state<HTMLElement>(),
    drillTrigger: HTMLElement | null = null;
  const availableProcesses = $derived((recorded?.outcomes ?? []).map((row) => row.source));
  // The process shown: the selection when the data has it, else the first one.
  const activeProcess = $derived(
    availableProcesses.includes(selectedProcess) ? selectedProcess : (availableProcesses[0] ?? ""),
  );
  const weeklyOutcomes = $derived(recorded?.outcomes.find((row) => row.source === activeProcess)?.weeks ?? []);
  // A chart is drawn again when it is given another builder, so this one is made anew whenever its weeks change.
  const weeklyOption = $derived.by(() => {
    const weeks = weeklyOutcomes;
    return () =>
      verticalBars(
        weeks.map((row) => row.week.slice(5)),
        outcomeClasses.map((item, index) => ({
          name: item.label,
          stack: "total",
          colorIndex: [0, 2, 4, 1, 3][index],
          data: weeks.map((row) => row[item.key]),
        })),
        "Decisions",
      );
  });
  let drill = $state<{ source: string; week: string; kind: string } | null>(null),
    proposals = $state<Proposal[]>([]),
    drillError = $state(""),
    drilling = $state(false),
    generation = 0;
  const flow = $derived(recorded?.reviewFlow ?? []);
  const cost = $derived(recorded?.cost ?? []);
  const library = $derived(recorded?.library ?? []);
  const processes = $derived([...new Set(cost.flatMap((row) => Object.keys(row.byProcess)))].sort());
  const rolling = $derived(retrieval?.rolling ?? null);
  const marked = $derived(
    new Set(
      (recorded?.changedAssets ?? [])
        .filter((item) => item.outcome !== "reverted")
        .map((item) => item.decidedAt.slice(0, 10)),
    ),
  );
  const floor = $derived.by(() => {
    const known = rolling?.rates.filter((rate): rate is number => rate !== null) ?? [];
    return known.length ? Math.max(0, Math.floor((Math.min(...known) - 10) / 10) * 10) : 0;
  });
  const outcomeRows = $derived(
    (recorded?.outcomes ?? []).flatMap((process) =>
      process.weeks
        .filter((row) => outcomeClasses.some((item) => row[item.key] > 0))
        .map((row) => ({ source: process.source, ...row })),
    ),
  );
  const costCalls = $derived(cost.reduce((sum, row) => sum + row.calls, 0));
  const reportedCalls = $derived(cost.reduce((sum, row) => sum + row.usageCalls, 0));
  const assetHref = (ref: string) => `/library/asset?ref=${encodeURIComponent(ref)}`;
  function proposalHref(id: string, scoped = false) {
    const params = new URLSearchParams({
      status: "recent",
      returnTo: `/activity/improve?since=${impact.since}&process=${encodeURIComponent(activeProcess)}&anchor=${scoped ? "impact-drill" : "harm"}`,
    });
    if (scoped && drill) {
      params.set("source", drill.source);
      params.set("week", drill.week);
      if (drill.kind) params.set("class", drill.kind);
    }
    return `/review/${encodeURIComponent(id)}?${params}`;
  }
  async function closeDrill() {
    generation++;
    drill = null;
    await tick();
    drillTrigger?.focus({ preventScroll: true });
  }
  function changeProcess(value: string) {
    selectedProcess = value;
    void navigate(`/activity/improve?since=${impact.since}&process=${encodeURIComponent(value)}`);
  }
  function libraryOption() {
    const option = stepLine(
      library.map((row) => row.week.slice(5)),
      library.map((row) => row.entries),
      { name: "Assets in the library", unit: "Assets" },
    );
    option.series[0].connectNulls = false;
    return option;
  }
  function inspectMark(event: { dataIndex: number; seriesIndex: number }) {
    const row = weeklyOutcomes[event.dataIndex],
      outcome = outcomeClasses[event.seriesIndex];
    if (row && outcome && row[outcome.key] > 0) void inspect(activeProcess, row.week, outcome.key);
  }
  const harmLabels: Record<string, string> = {
    reverted: "Reverted",
    reopened: "Rejected, then opened again",
    "risky-retirement": "Archived with a risk noted",
    "flag-after-change": "Negative feedback after a change",
  };
  async function inspect(source: string, week: string, kind = "") {
    drillTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const mine = ++generation;
    drill = { source, week, kind };
    drilling = true;
    proposals = [];
    drillError = "";
    try {
      const result = await apiState("/proposals", {
        status: "recent",
        source,
        week,
        class: kind,
        limit: "50",
      });
      if (mine === generation) proposals = result.proposals;
    } catch (error) {
      if (mine === generation) drillError = (error as Error).message;
    } finally {
      if (mine === generation) {
        drilling = false;
        await tick();
        drillPanel?.focus({ preventScroll: true });
        drillPanel?.scrollIntoView({ block: "nearest" });
      }
    }
  }
  onDestroy(() => {
    generation++;
  });
</script>

{#if !impact.available}<Empty text="akm has not recorded any improve runs yet." />{:else}
  <p class="impact-summary">
    {number(impact.summary.kept)} kept, {number(impact.summary.reverted)} reverted, {number(impact.summary.flags)} with negative
    feedback within 14 days.
    {#if !impact.usageComplete}Feedback is recorded from {exactDate(impact.usageSince)}.{/if}
  </p>
  {#if impact.errors}<div class="notice notice-warn" role="status">
      <h2>Some of this page could not load</h2>
      <ul>
        {#each Object.entries(impact.errors) as [name, error]}<li>
            {name}: {explain(error).message}
          </li>{/each}
      </ul>
    </div>{/if}
  <nav class="impact-links" aria-label="Improve sections" data-sveltekit-reset="false">
    {#each [["outcomes", "Outcomes"], ["search", "Search after changes"], ["flow", "Review flow"], ["library", "Library"], ["harm", "Reverted or flagged"], ["cost", "Model calls"], ["changed", "Changed assets"], ["judge", "Judge and you"]] as [id, label]}<a
        href={appHref(`/activity/improve?since=${impact.since}&anchor=${id}`)}>{label}</a
      >{/each}
  </nav>
  <div class="impact-sections">
    <section id="outcomes">
      <ActivityChart
        id="impact-weekly-outcomes"
        heading="Decisions by week"
        legend={outcomeClasses.map((item, index) => ({ name: item.label, index: [0, 2, 4, 1, 3][index] }))}
        description="Select a segment to see its changes."
        option={weeklyOption}
        empty={weeklyOutcomes.some((row) => outcomeClasses.some((item) => row[item.key] > 0))
          ? ""
          : "No decisions by this process in this period."}
        onSelect={inspectMark}
      >
        {#snippet controls()}{#if availableProcesses.length}<label class="process-control"
              >Process<select value={activeProcess} onchange={(event) => changeProcess(event.currentTarget.value)}
                >{#each availableProcesses as process}<option value={process}>{process}</option>{/each}</select
              ></label
            >{/if}{/snippet}
        <table>
          <caption>Decisions by week</caption><thead
            ><tr
              ><th>Week of</th>{#each outcomeClasses as item}<th class="num">{item.label}</th>{/each}</tr
            ></thead
          ><tbody
            >{#each weeklyOutcomes as row}<tr
                ><th>{row.week}</th>{#each outcomeClasses as item}<td class="num"
                    >{#if row[item.key] > 0}<button
                        class="btn-link"
                        aria-label={`${item.label}: ${row[item.key]}, ${activeProcess}, ${row.week}`}
                        onclick={() => inspect(activeProcess, row.week, item.key)}>{row[item.key]}</button
                      >{:else}0{/if}</td
                  >{/each}</tr
              >{/each}</tbody
          >
        </table>
      </ActivityChart>
      <section class="process-comparison" aria-label="Compare all process totals">
        <ActivityChart
          id="impact-outcomes"
          legend={outcomeClasses.map((item, index) => ({ name: item.label, index: [0, 2, 4, 1, 3][index] }))}
          heading="Who decided what"
          empty={(impact.outcomes ?? []).some((process) =>
            process.weeks.some((row) => outcomeClasses.some((item) => row[item.key] > 0)),
          )
            ? ""
            : "No decisions in this period."}
          description="All decisions, by process."
          option={() =>
            verticalBars(
              (impact.outcomes ?? []).map((process) => process.source),
              outcomeClasses.map((item, index) => ({
                name: item.label,
                stack: "total",
                colorIndex: [0, 2, 4, 1, 3][index],
                data: (impact.outcomes ?? []).map((process) =>
                  process.weeks.reduce((sum, row) => sum + row[item.key], 0),
                ),
              })),
              "Decisions",
            )}
        >
          <table>
            <caption>Decisions by process and week</caption><thead
              ><tr
                ><th>Process</th><th>Week of</th>{#each outcomeClasses as item}<th class="num">{item.label}</th
                  >{/each}</tr
              ></thead
            ><tbody
              >{#each outcomeRows as row}<tr
                  ><th>{row.source}</th><td
                    ><button class="btn-link" onclick={() => inspect(row.source, row.week)}>{row.week}</button></td
                  >{#each outcomeClasses as item}<td class="num"
                      >{#if row[item.key]}<button
                          class="btn-link"
                          aria-label={`${item.label}: ${row[item.key]}, ${row.source}, ${row.week}`}
                          onclick={() => inspect(row.source, row.week, item.key)}>{row[item.key]}</button
                        >{:else}0{/if}</td
                    >{/each}</tr
                >{/each}</tbody
            >
          </table>
        </ActivityChart>
      </section>
      {#if drill}<section
          id="impact-drill"
          class="drill-panel"
          tabindex="-1"
          bind:this={drillPanel}
          aria-label="Decided changes"
          aria-live="polite"
        >
          <h3>
            {drill.source}, week of {drill.week}{drill.kind
              ? `, ${outcomeClasses.find((item) => item.key === drill?.kind)?.label.toLowerCase() ?? drill.kind}`
              : ""}
          </h3>
          {#if drilling}<Loading label="Loading the changes…" />{:else if drillError}<ErrorBlock
              title="The changes could not load"
              error={drillError}
            />{:else}
            <ul class="change-list">
              {#each proposals as proposal}<li>
                  <a href={appHref(proposalHref(proposal.id, true))}>{proposal.ref}</a><span>{proposal.status}</span><a
                    href={appHref(assetHref(proposal.ref))}>Open asset</a
                  >
                </li>{/each}
            </ul>
            {#if !proposals.length}<Empty text="No changes match." />{:else if proposals.length === 50}<p class="muted">
                Showing the first 50.
              </p>{/if}{/if}<button class="btn-secondary" onclick={closeDrill}>Close</button>
        </section>{/if}
    </section>
    <section id="search">
      {#if rolling && rolling.rates.some((value) => value !== null)}
        <ActivityChart
          id="impact-search"
          legend={[
            { name: "Searches with results", index: 0 },
            { name: "Change kept", index: 0, marker: true },
          ]}
          heading="Did improve help search?"
          description={`Share of searches with results over the last ${rolling.windowDays} days. A mark is a day a change was kept.`}
          option={(token) => ({
            xAxis: {
              type: "category",
              data: rolling?.labels ?? [],
              axisLabel: { hideOverlap: true, formatter: (day: string) => day.slice(5) },
            },
            yAxis: {
              type: "value",
              name: "With results",
              min: floor,
              max: 100,
              axisLabel: { formatter: "{value}%" },
            },
            series: [
              {
                type: "line",
                name: "Searches with results",
                connectNulls: false,
                symbol: "none",
                lineStyle: { width: 2.5 },
                z: 3,
                data: rolling?.rates ?? [],
              },
              {
                type: "bar",
                name: "Change kept",
                silent: true,
                barWidth: 2,
                z: 1,
                itemStyle: { color: token("--marker") },
                data: (rolling?.labels ?? []).map((day) => (marked.has(day) ? 100 : null)),
              },
            ],
          })}
        >
          <table>
            <caption>Searches with results by day</caption><thead
              ><tr><th>Day (UTC)</th><th class="num">With results</th><th>Change kept</th></tr></thead
            ><tbody
              >{#each rolling.labels as day, i}<tr
                  ><th>{day}</th><td class="num">{rolling.rates[i] === null ? "No data" : `${rolling.rates[i]}%`}</td
                  ><td>{marked.has(day) ? "Yes" : "No"}</td></tr
                >{/each}</tbody
            >
          </table>
        </ActivityChart>{:else}<section class="chart-card">
          <h2>Did improve help search?</h2>
          <Empty
            text={retrieval
              ? "Not enough searches yet to show a trend."
              : `This could not load.${retrievalNote ? ` ${retrievalNote}` : ""}`}
          />
        </section>{/if}
    </section>
    <section id="flow">
      <h2>Is review keeping up?</h2>
      <ActivityChart
        id="impact-waiting"
        heading="Waiting for review"
        description="At the end of each week."
        height="short"
        option={() =>
          stepLine(
            flow.map((row) => row.week.slice(5)),
            flow.map((row) => row.waiting),
            { name: "Waiting for review", unit: "Waiting" },
          )}
        ><table>
          <caption>Waiting for review by week</caption><thead><tr><th>Week</th><th class="num">Waiting</th></tr></thead
          ><tbody
            >{#each flow as row}<tr><th>{row.week}</th><td class="num">{number(row.waiting)}</td></tr>{/each}</tbody
          >
        </table></ActivityChart
      >
      <ActivityChart
        id="impact-review-rate"
        legend={[
          { name: "Suggested", index: 0 },
          { name: "Decided", index: 2 },
        ]}
        heading="Suggested and decided each week"
        height="short"
        option={() =>
          lines(
            flow.map((row) => row.week.slice(5)),
            [
              { name: "Suggested", data: flow.map((row) => row.created), colorIndex: 0 },
              { name: "Decided", data: flow.map((row) => row.decided), colorIndex: 2 },
            ],
            "Suggested changes",
          )}
        ><table>
          <caption>Suggested and decided by week</caption><thead
            ><tr><th>Week</th><th class="num">Suggested</th><th class="num">Decided</th><th class="num">Waiting</th></tr
            ></thead
          ><tbody
            >{#each flow as row}<tr
                ><th>{row.week}</th><td class="num">{number(row.created)}</td><td class="num">{number(row.decided)}</td
                ><td class="num">{number(row.waiting)}</td></tr
              >{/each}</tbody
          >
        </table></ActivityChart
      >
    </section>
    <section id="library">
      {#if library.filter((row) => row.entries !== null).length >= 2}<ActivityChart
          id="impact-library-size"
          heading="How has the library changed?"
          description="Assets at the end of each week."
          height="short"
          option={libraryOption}
          ><table>
            <caption>Assets by week</caption><thead><tr><th>Week</th><th class="num">Assets</th></tr></thead><tbody
              >{#each library as row}<tr><th>{row.week}</th><td class="num">{number(row.entries)}</td></tr
                >{/each}</tbody
            >
          </table></ActivityChart
        >{:else}<section class="chart-card">
          <h2>How has the library changed?</h2>
          <Empty text="Not enough weeks yet to show a trend." />
        </section>{/if}
    </section>
    <section id="harm" class="chart-card">
      <h2>Reverted or flagged</h2>
      {#if impact.harm?.length}<ul class="change-list">
          {#each impact.harm as item}<li>
              <strong>{harmLabels[item.kind] ?? item.kind}</strong><a
                class="mono wrap"
                href={appHref(assetHref(item.ref))}>{item.ref}</a
              ><span>{item.detail}</span><Time value={item.at} />{#if item.proposalId}<a
                  href={appHref(proposalHref(item.proposalId))}>Open the change</a
                >{/if}
            </li>{/each}
        </ul>{:else}<Empty
          text={`Nothing was reverted or flagged. ${plural(impact.summary.checked ?? 0, "decision")} checked.`}
        />{/if}
    </section>
    <section id="cost">
      <ActivityChart
        id="impact-cost"
        legend={processes.map((name, index) => ({ name, index: index % 5 }))}
        heading="Model calls"
        empty={costCalls ? "" : "No model calls in this period."}
        description={`${plural(costCalls, "call")}. Tokens are known for ${number(reportedCalls)}.`}
        option={() =>
          verticalBars(
            cost.map((row) => row.week.slice(5)),
            processes.map((name, index) => ({
              name,
              stack: "total",
              colorIndex: index % 5,
              data: cost.map((row) => row.byProcess[name] ?? 0),
            })),
            "Calls",
          )}
        ><table>
          <caption>Model calls by week</caption><thead
            ><tr
              ><th>Week</th><th class="num">Calls</th><th class="num">Tokens</th><th class="num">Calls with tokens</th
              >{#each processes as process}<th class="num">{process}</th>{/each}</tr
            ></thead
          ><tbody
            >{#each cost as row}<tr
                ><th>{row.week}</th><td class="num">{number(row.calls)}</td><td class="num"
                  >{row.usageCalls ? number(row.tokens) : row.calls ? "No data" : "0"}</td
                ><td class="num">{number(row.usageCalls)}</td>{#each processes as process}<td class="num"
                    >{row.byProcess[process] ?? 0}</td
                  >{/each}</tr
              >{/each}</tbody
          >
        </table>
      </ActivityChart>
    </section>
    <section id="changed" class="chart-card">
      <h2>Changed assets, before and after</h2>
      <p class="muted">How often each asset was found and rated down in the 28 days before and after a change.</p>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (This horizontally scrolling table needs keyboard access.) -->
      <div class="table-wrap" role="region" aria-label="Changed assets, before and after" tabindex="0">
        <table {@attach rowLinks}>
          <caption>Changed assets, before and after</caption><thead
            ><tr
              ><th>Asset</th><th>Process</th><th>Changed</th><th class="num">Found before</th><th class="num"
                >Found after</th
              ><th class="num">Negative before</th><th class="num">Negative after</th><th class="num">Days after</th
              ></tr
            ></thead
          ><tbody
            >{#each impact.changedAssets ?? [] as item}<tr
                ><th><a class="wrap" href={appHref(assetHref(item.ref))}>{item.ref}</a></th><td>{item.source}</td><td
                  ><Time value={item.decidedAt} />{item.outcome === "reverted" ? ", reverted" : ""}</td
                ><td class="num">{number(item.beforeComplete ? item.before.hits : null)}</td><td class="num"
                  >{number(item.after.hits)}</td
                ><td class="num">{number(item.beforeComplete ? item.before.negative : null)}</td><td class="num"
                  >{number(item.after.negative)}</td
                ><td class="num">{item.complete ? 28 : item.afterDays}</td></tr
              >{/each}</tbody
          >
        </table>
      </div>
      {#if !impact.changedAssets?.length}<Empty text="No changes were kept in this period." />{/if}
    </section>
    <section id="judge" class="chart-card">
      <h2>Judge and you</h2>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (This horizontally scrolling table needs keyboard access.) -->
      <div class="table-wrap" role="region" aria-label="Decisions by the judge and by you" tabindex="0">
        <table>
          <caption>Decisions by the judge and by you</caption><thead
            ><tr
              ><th>Decided by</th><th class="num">Accepted</th><th class="num">Rejected</th><th class="num">Reverted</th
              ><th class="num">Kept</th></tr
            ></thead
          ><tbody
            >{#each Object.entries(impact.judgeAndYou ?? {}) as [who, row]}<tr
                ><th>{who === "judge" ? "The judge" : who === "you" ? "You" : "Not recorded"}</th><td class="num"
                  >{number(row.accepted)}</td
                ><td class="num">{number(row.rejected)}</td><td class="num">{number(row.reverted)}</td><td class="num"
                  >{row.accepted + row.rejected + row.reverted
                    ? percent(row.accepted / (row.accepted + row.rejected + row.reverted))
                    : "No decisions"}</td
                ></tr
              >{/each}</tbody
          >
        </table>
      </div>
      {#if !Object.keys(impact.judgeAndYou ?? {}).length}<Empty text="No decisions yet." />{/if}
    </section>
  </div>
{/if}

<style>
  .process-control {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-s);
  }
  .process-comparison {
    margin-top: var(--space-6);
  }
  .impact-links {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    margin-block: var(--space-4);
  }
  .impact-sections {
    display: grid;
    gap: var(--space-6);
  }
  .change-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .change-list li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-1) var(--space-4);
    padding-block: var(--space-3);
    border-block-end: 1px solid var(--border);
  }
  .drill-panel {
    border: 1px solid var(--border);
    background: var(--surface);
    border-radius: var(--radius);
    padding: var(--space-4);
  }
</style>
