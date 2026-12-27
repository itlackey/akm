<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack, type Snippet } from "svelte";
  import { chart } from "./ui/chart-view.js";
  import { mount } from "./ui/lib.js";
  import Empty from "./ui/Empty.svelte";
  import Segmented from "./ui/Segmented.svelte";
  let {
    id,
    heading,
    description = "",
    option,
    height = undefined,
    rows = undefined,
    onSelect = undefined,
    legend = [],
    initialView = "chart",
    empty = "",
    controls,
    children,
  }: {
    id: string;
    heading: string;
    description?: string;
    option: (token: (name: string) => string) => Record<string, unknown>;
    height?: "short" | "strip";
    /** As tall as this many category rows, for a chart with one row per thing. */
    rows?: number;
    onSelect?: (event: { dataIndex: number; seriesIndex: number; data?: unknown }) => void;
    legend?: Array<{
      name: string;
      index: number;
      marker?: boolean;
      band?: boolean;
      /** A status colour token and the shape of its mark, for a chart whose marks differ by shape. */
      color?: string;
      shape?: "circle" | "triangle" | "diamond";
    }>;
    initialView?: "chart" | "table";
    /** Said in place of the chart when there is nothing to draw, so an empty plot is not mistaken for a zero. */
    empty?: string;
    /** Controls beside the Chart / Table switch. */
    controls?: Snippet;
    /** The table of the same figures. */
    children?: Snippet;
  } = $props();
  let view = $state(untrack(() => initialView));
  let root = $state<HTMLDivElement>();
  let dispose: Array<() => void> = [];
  function draw(build: typeof option) {
    const element = root;
    if (!element) return;
    dispose.forEach((stop) => stop());
    const context = { after: [] as Array<(element: HTMLElement) => (() => void) | void> };
    mount(
      element,
      chart(context, id, `${heading}. ${description} Use Table for exact values and record links.`, build, {
        height,
        rows,
        onSelect,
      }),
    );
    dispose = context.after
      .map((callback) => callback(element))
      .filter((value): value is () => void => typeof value === "function");
  }
  // Draw once the element exists, and again whenever the builder or the number of rows changes.
  $effect(() => {
    const build = option;
    void rows;
    void root;
    void empty;
    untrack(() => draw(build));
  });
  async function changeView(next: "chart" | "table") {
    view = next;
    await tick();
    if (next === "chart") draw(option);
  }
  onDestroy(() => dispose.forEach((stop) => stop()));
</script>

<section class="chart-card" aria-label={heading}>
  <header class="chart-heading">
    <h2>{heading}</h2>
    <div class="chart-tools">
      {@render controls?.()}
      {#if !empty}<Segmented
          label={`${heading} view`}
          options={[
            { value: "chart", label: "Chart" },
            { value: "table", label: "Table" },
          ]}
          value={view}
          onchange={changeView}
        />{/if}
    </div>
  </header>
  {#if description}<p class="muted small">{description}</p>{/if}
  <div hidden={view !== "chart" && !empty}>
    {#if empty}<Empty text={empty} />{/if}
    {#if legend.length && !empty}<ul class="chart-legend" aria-label={`${heading} legend`}>
        {#each legend as item}<li>
            <span
              class="legend-swatch"
              class:band={item.band}
              data-shape={item.shape}
              style={`background:var(${item.color ?? (item.marker ? "--marker" : `--s${item.index + 1}`)})`}
              aria-hidden="true"
            ></span>{item.name}
          </li>{/each}
      </ul>{/if}
    {#if !empty}<div bind:this={root}></div>{/if}
  </div>
  <div class="table-wrap chart-data" hidden={view !== "table" || !!empty}>{@render children?.()}</div>
</section>

<style>
  .chart-card {
    min-width: 0;
  }
  .chart-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    flex-wrap: wrap;
  }
  .chart-heading h2 {
    margin: 0;
    font-size: var(--text-l);
  }
  .chart-tools {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-4);
  }
  .chart-data {
    margin-top: var(--space-4);
  }
  .chart-legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    list-style: none;
    margin: var(--space-3) 0;
    padding: 0;
    font-size: var(--text-xs);
    color: var(--muted);
  }
  .chart-legend li {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }
  .legend-swatch {
    display: inline-block;
    inline-size: 0.75rem;
    block-size: 0.45rem;
    flex: none;
  }
  .legend-swatch[data-shape] {
    inline-size: 0.75rem;
    block-size: 0.75rem;
  }
  .legend-swatch[data-shape="circle"] {
    border-radius: 50%;
  }
  .legend-swatch[data-shape="triangle"] {
    clip-path: polygon(50% 0, 100% 100%, 0 100%);
  }
  .legend-swatch[data-shape="diamond"] {
    clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
  }
  .legend-swatch.band {
    opacity: 0.25;
    block-size: 0.65rem;
  }
</style>
