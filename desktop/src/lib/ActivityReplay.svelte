<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script module lang="ts">
  /** The view as it was left this session: the Replay tab, whose address names none, returns to it. */
  let left = "";
  /** Whether the panel beside the map is open, kept the same way. */
  const panel = $state({ open: true });
</script>

<script lang="ts">
  // A period of searches, reads and feedback, played back: the library mind map lighting up the tags each event touches
  // (or, in 3D, the library's assets as points on the same 3D map the Library uses, ringed as events touch them), a
  // timeline of the events by kind under it with the playhead, and the events as lists beside it. It opens at the end
  // of the period with every figure full. Each kind of event has one name and one colour, on the map, the timeline and in
  // the lists; what counts several kinds together is neutral. The view is in the address. A phone has no room to play it
  // on: it lists the same events by day.
  import { onDestroy, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { page } from "$app/state";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Segmented from "./ui/Segmented.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import { exactDate, nameTitle, plural } from "./format";
  import { api, appHref, appPath, type GetResult } from "./client";
  import { FAMILIES } from "./graph-model";
  import {
    buildOverview,
    clusterPlace,
    drawingRoom,
    groupsOf,
    mindMap,
    type Overview,
    PANEL_BESIDE,
    regroup,
  } from "./library-overview";
  import MindMap from "./MindMap.svelte";
  import { navigate, openAsset } from "./navigation";
  import SimilarityMap from "./SimilarityMap.svelte";
  import { semanticGap } from "./settings-presenter";
  import { known, reread } from "./state/answers";
  import { workspace } from "./state/workspace.svelte";
  import {
    advance,
    axisLabels,
    byDay,
    describe,
    KINDS,
    kindBins,
    type KindId,
    listedKind,
    NO_QUERY,
    playText,
    pulsesAt,
    REPLAY_SECONDS,
    replaySteps,
    type ReplayStep,
    SCRUB_STEP,
    SPEEDS,
    scrubTime,
    stampText,
    stepsOf,
    timeText,
    totalsAt,
    truncationNote,
    unplacedEvents,
    usedList,
    whenText,
  } from "./replay-model";

  let { onload }: { onload: () => void } = $props();

  /** The periods offered, each a duration `activity.events` takes as `since`. */
  const PERIODS = [
    ["1h", "Last hour"],
    ["6h", "Last 6 hours"],
    ["24h", "Last 24 hours"],
    ["3d", "Last 3 days"],
    ["7d", "Last 7 days"],
    ["30d", "Last 30 days"],
  ] as const;
  type Period = (typeof PERIODS)[number][0];
  const phone = new MediaQuery("width < 48rem");

  /** The replay's address: `period`, `by=all` for every source's events, `drawing=3d`, and `at` the playhead's time.
   * What is not there is at its default. The address changes before the page does, so on the way to another page the
   * replay keeps the last one of its own. */
  let own = page.url.searchParams;
  const query = $derived.by(() => {
    if (appPath(page.url.pathname) === "/activity/replay") own = page.url.searchParams;
    return own;
  });
  const period = $derived<Period>(PERIODS.find(([value]) => value === query.get("period"))?.[0] ?? "24h");
  /** Whose events play: the person's, as Insights counts them, or every source including agents, improve and tasks. */
  const everyone = $derived(query.get("by") === "all");
  /** The map drawn as the mind map of types and tags, or in 3D, as points. */
  const points = $derived(query.get("drawing") === "3d");

  /** The playhead's time as the address last had it, so only an address from elsewhere (Back) moves the playhead. */
  let written = untrack(() => query.get("at") ?? "");
  let keeping: ReturnType<typeof setTimeout> | undefined;
  /** The playhead for the address; none while it is at the period's end or playing, where a reload would not find it. */
  const playhead = () =>
    !range ? query.get("at") : playing || clock >= end ? null : new Date(clock).toISOString().replace(/\.\d+Z$/, "Z");
  /** Go to the same replay with `changes`: a step Back undoes, but for the playhead's own moves, which `replace`. */
  function set(changes: Record<string, string | null>, replace = false) {
    clearTimeout(keeping);
    const next = new URLSearchParams(query.toString());
    for (const [name, value] of Object.entries({ at: playhead(), ...changes }))
      if (value === null) next.delete(name);
      else next.set(name, value);
    written = next.get("at") ?? "";
    void navigate(`/activity/replay${next.size ? `?${next}` : ""}`, replace);
  }
  /** The playhead's time goes into the address once it has come to rest. */
  function keep() {
    clearTimeout(keeping);
    keeping = setTimeout(() => (playhead() ?? "") !== written && set({}, true), 300);
  }
  if (untrack(() => !query.size) && left) void navigate(`/activity/replay?${left}`, true);
  $effect(() => {
    left = query.toString();
  });
  $effect(() => {
    const at = query.get("at") ?? "";
    if (at === written) return;
    written = at;
    untrack(() => {
      pause();
      clock = opensAt();
    });
  });

  let o = $state.raw<Overview | null>(null);
  let allSteps = $state.raw<ReplayStep[]>([]);
  const steps = $derived(stepsOf(allSteps, everyone));
  let range = $state<{ since: string; until: string } | null>(null);
  let truncated = $state(false);
  /** What the server said when it has nothing to replay: no index, or no usage history. */
  let unavailable = $state("");
  let error = $state<unknown>(null);
  let loading = $state(true);
  let clock = $state(0);
  let playing = $state(false);
  let speed = $state(1);
  let selected = $state("");

  const start = $derived(range ? Date.parse(range.since) : 0);
  const end = $derived(range ? Date.parse(range.until) : 0);
  const span = $derived(end - start);
  const totals = $derived(totalsAt(steps, clock));
  const axis = $derived(axisLabels(start, end));
  const timeline = $derived(kindBins(steps, start, end));
  const mostUsed = $derived(usedList(steps, clock, 5));
  const cutNote = $derived(truncationNote(truncated, allSteps[0]?.t));
  /** The events as they are listed: a search is one, and what it returned is part of it. */
  const log = $derived(steps.filter((s) => s.kind !== "hit"));
  /** How many of them there are up to the playhead. */
  const soFar = $derived.by(() => {
    const after = log.findIndex((s) => s.t > clock);
    return after < 0 ? log.length : after;
  });
  const latest = (upTo: number, count: number) => log.slice(Math.max(0, upTo - count), upTo).reverse();

  // ---- The mind map of the assets the period's events touched, its bars counting the events on each type and tag ----
  const touched = $derived(new Set(log.filter((s) => s.node >= 0).map((s) => s.node)));
  const branches = $derived(
    o
      ? mindMap(
          o,
          30,
          [...touched].sort((a, b) => a - b),
        )
      : [],
  );
  /** The types and tags each asset is under on the map. */
  const keysOf = $derived.by(() => {
    const keys = new Map<number, string[]>();
    for (const b of branches)
      for (const k of [b.key, ...b.leaves.map((l) => l.key)])
        for (const i of k === b.key ? b.members : b.leaves.find((l) => l.key === k)!.members) {
          if (!keys.has(i)) keys.set(i, []);
          keys.get(i)!.push(k);
        }
    return keys;
  });
  /** Events so far on each type and tag. */
  function countsAt(t: number) {
    const counts = new Map<string, number>();
    for (const step of log) {
      if (step.t > t) break;
      if (step.node < 0) continue;
      for (const k of keysOf.get(step.node) ?? []) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  }
  const counts = $derived(countsAt(clock));
  /** The bars share the scale of the busiest tag over the whole period, so they grow as it plays. */
  const most = $derived.by(() => {
    const full = countsAt(end);
    return Math.max(1, ...branches.flatMap((b) => b.leaves.map((l) => full.get(l.key) ?? 0)));
  });
  const eventsText = (n: number) => (n ? plural(n, "event") : "");

  // ---- The 3D map: every asset is a point, in its group by meaning, or by type in an index without embeddings; used so
  // far in full colour, the rest faint ----
  const everyAsset = $derived(o ? o.ref.map((_, i) => i) : []);
  const grouping = $derived(o?.groupCount ? "meaning" : "type");
  const regrouped = $derived(o ? regroup(o, grouping) : null);
  const og = $derived(regrouped?.o ?? null);
  const groups = $derived(
    og ? groupsOf(og, everyAsset).map((g) => (regrouped!.names ? { ...g, label: regrouped!.names[g.id]! } : g)) : [],
  );
  const place = $derived(og ? clusterPlace(og, 3) : new Float32Array(0));
  /** A point's size is the events on its asset over the whole period, so it does not change as the replay plays. */
  const size = $derived.by(() => {
    const values = new Float32Array(o?.count ?? 0);
    for (const s of log) if (s.node >= 0) values[s.node]!++;
    return { label: "events in the period", values, largest: values.reduce((most, v) => Math.max(most, v), 0) };
  });
  /** The asset chosen on the points, or -1; what is chosen replaces the lists beside the map with its own events. */
  let picked = $state(-1);
  /** The type, tag or group chosen, with its assets; an asset chosen on the points comes first. */
  const chosen = $derived.by(() => {
    if (picked >= 0) return null;
    const group = groups.find((g) => g.key === selected);
    if (group) return { name: group.label, kind: `Group by ${grouping}`, members: group.members };
    for (const b of branches) {
      if (b.key === selected) return { name: b.label, kind: "Asset type", members: b.members };
      const leaf = b.leaves.find((l) => l.key === selected);
      if (leaf) return { name: leaf.label, kind: `Tag in ${b.label}`, members: leaf.members };
    }
    return null;
  });
  /** The events so far on the chosen asset, or on the assets of what is chosen, the latest first. */
  const chosenEvents = $derived.by(() => {
    const members = picked >= 0 ? new Set([picked]) : chosen ? new Set(chosen.members) : null;
    return members ? steps.filter((s) => s.t <= clock && members.has(s.node)).reverse() : [];
  });
  const choose = (key: string) => {
    picked = -1;
    selected = selected === key ? "" : key;
  };
  /** The feedback given so far: the negative first, for it is what to act on, and the latest first in each. */
  const feedback = $derived.by(() => {
    const given = log.filter((s) => s.kind === "feedback" && s.t <= clock).reverse();
    return [...given.filter((s) => s.signal === "negative"), ...given.filter((s) => s.signal !== "negative")];
  });
  /** The type colour of an asset: one of the map's eight families. */
  const colourOf = (i: number) => `--map-${o!.family[i]! + 1}`;
  /** The assets used so far, the same set while no new asset is used, so the points are redrawn only when one is. */
  let usedSoFar: { steps: ReplayStep[]; set: Set<number> } = { steps: [], set: new Set() };
  const lit = $derived.by(() => {
    const used = totals.used;
    if (usedSoFar.steps !== steps || usedSoFar.set.size !== used.size) usedSoFar = { steps, set: new Set(used) };
    return usedSoFar.set;
  });
  /** A pulse stays on an asset for 0.75 seconds of playing, at the speed chosen. */
  const pulseWindow = $derived((750 * speed * span) / (REPLAY_SECONDS * 1000));
  const tokenOf = (kind: KindId) => KINDS.find((k) => k.id === kind)!.token;
  /** What is playing at the playhead: nothing at the period's end, where every figure is in. */
  const pulses = $derived(
    points && clock < end
      ? pulsesAt(steps, clock, pulseWindow).map((p) => ({ i: p.node, token: tokenOf(p.kind) }))
      : [],
  );
  /** The events so far on assets the map does not draw, or that are no longer in the library. */
  const offMap = $derived(unplacedEvents(steps, clock, (node) => (points ? og!.group[node]! >= 0 : keysOf.has(node))));
  /** The types of the assets on the points, for the key; grouped by type, their names on the map say it. */
  const familiesShown = $derived(
    o && grouping === "meaning"
      ? FAMILIES.map((family, k) => ({ ...family, k })).filter((f) =>
          groups.some((g) => g.members.some((i) => o!.family[i] === f.k)),
        )
      : [],
  );

  /** The latest load: a response to an earlier one (an earlier Period) changes nothing. */
  let generation = 0;
  let overviewOnce: Promise<Overview | null> | null = null;
  /** The library as it was drawn. */
  let graph: GetResult<"/graph"> | null = null;
  async function readOverview(): Promise<Overview | null> {
    const payload = (graph = await known("/graph"));
    if (!payload.available) {
      unavailable = payload.note;
      return null;
    }
    return buildOverview(payload);
  }
  /** The time in the address, when it is in the period; or the period's end, with every figure full. */
  function opensAt() {
    const at = Date.parse(query.get("at") ?? "");
    return at > start && at < end ? at : end;
  }
  /** Everything read again, for Refresh and after an error. */
  export async function load() {
    overviewOnce = null;
    await read(period);
  }
  // Only another library is drawn again, and not under a replay that plays.
  reread(async () => {
    if (graph && !playing && (await known("/graph")) !== graph) await load();
  });
  async function read(since: Period) {
    const mine = ++generation;
    loading = true;
    error = null;
    pause();
    try {
      overviewOnce ??= readOverview();
      const [built, events] = await Promise.all([overviewOnce, api("/events", { since })]);
      if (mine !== generation) return;
      if (!built) return;
      unavailable = events.available === false ? "There is nothing to replay yet." : "";
      o = built;
      allSteps = replaySteps(events.events, new Map(built.ref.map((ref, i) => [ref, i])));
      range = events.window;
      truncated = events.truncated;
      clock = opensAt();
      onload();
    } catch (cause) {
      overviewOnce = null;
      if (mine === generation) error = cause;
    } finally {
      if (mine === generation) loading = false;
    }
  }
  $effect(() => {
    const since = period;
    untrack(() => void read(since));
  });

  let ticking = 0;
  let lastTick = 0;
  function tick(now: number) {
    const dt = Math.min(64, now - lastTick);
    lastTick = now;
    clock = advance(clock, dt, start, end, speed);
    if (clock >= end) {
      playing = false;
      keep();
    }
    ticking = playing ? requestAnimationFrame(tick) : 0;
  }
  /** Play starts from the beginning when the playhead is at the end, which is where the replay opens. */
  function play() {
    if (clock >= end) clock = start;
    playing = true;
    cancelAnimationFrame(ticking);
    lastTick = performance.now();
    ticking = requestAnimationFrame(tick);
  }
  function pause() {
    playing = false;
    cancelAnimationFrame(ticking);
  }
  onDestroy(() => {
    pause();
    clearTimeout(keeping);
  });

  // The timeline's own units, stretched over whatever room it has.
  const W = 960;
  const H = 120;
  /** Each list beside the map shows its first few rows, so all four are in view; how many more is kept by list. */
  const SHORT = 4;
  let shown = $state<Record<string, number>>({});
  let width = $state(0);
  /** An asset an event was on: its title, and what it is. One the index does not list goes by its name. */
  const titleOf = (step: ReplayStep) => (step.node >= 0 ? o!.title[step.node]! : nameTitle(step.ref ?? ""));
  const kindText = (step: ReplayStep) => (step.node >= 0 ? o!.kind[step.node]! : `In ${step.ref?.split("//")[0]}`);
</script>

{#snippet more(id: string, total: number, limit: number, one: string, many?: string)}
  {#if total > limit}<ShowMore
      bind:shown={() => shown[id] ?? limit, (n) => (shown[id] = n)}
      {total}
      {one}
      {many}
    />{/if}
{/snippet}
<!-- An event: the asset it was on or the query, then what it was. `known` when the asset is said above the list. -->
{#snippet event(step: ReplayStep, time: string, known = false)}
  <li class="event">
    <span class="dot" style={`background:var(${tokenOf(listedKind(step))})`}></span>
    {#if step.ref && !known}<a class="name" href={openAsset(step.ref)} title={step.ref}>{titleOf(step)}</a>
    {:else}<span class="name">{step.query ? `“${step.query}”` : describe(step)}</span>{/if}
    <time datetime={new Date(step.t).toISOString()} title={exactDate(new Date(step.t).toISOString())}>{time}</time>
    {#if step.query || (step.ref && !known)}<span class="about"
        >{describe(step)}{#if step.ref && !known}{` · ${kindText(step)}`}{/if}</span
      >{/if}
  </li>
{/snippet}
{#snippet days(steps: ReplayStep[], heading: "h2" | "h3" | "h4", known = false)}
  {#each byDay(steps) as day (day.name)}<div class="day">
      <svelte:element this={heading}>{day.name}</svelte:element>
      <ol class="rows">
        {#each day.steps as step}{@render event(step, timeText(step.t), known)}{/each}
      </ol>
    </div>{/each}
{/snippet}
<section class="replay" aria-label="Activity replay" aria-busy={loading}>
  <div class="toolbar replay-tools">
    <select
      aria-label="Period"
      bind:value={() => period, (value) => set({ period: value === "24h" ? null : value, at: null })}
      >{#each PERIODS as [value, name]}<option {value}>{name}</option>{/each}</select
    >
    <select aria-label="Events by" bind:value={() => everyone, (all) => set({ by: all ? "all" : null })}
      ><option value={false}>My events</option><option value={true}>All events</option></select
    >
    {#if log.length && !error && !unavailable && !phone.current}<div class="toolbar how">
        <Segmented
          label="Map drawing"
          options={[
            { value: "tags", label: "Tags", title: "The asset types and the tags their assets carry most" },
            { value: "3d", label: "3D", title: "Every asset as a point, in 3D" },
          ]}
          bind:value={() => (points ? "3d" : "tags"), (value) => set({ drawing: value === "3d" ? value : null })}
        />
        <button
          class="btn-secondary panel-toggle"
          aria-expanded={panel.open}
          aria-label={panel.open ? "Hide panel" : "Show panel"}
          title={panel.open ? "Hide panel" : "Show panel"}
          onclick={() => (panel.open = !panel.open)}><Icon name="panel-right" /></button
        >
      </div>{/if}
  </div>
  {#if error}<ErrorBlock title="The replay could not load" {error} retry={load} />
  {:else if unavailable}<p class="notice" role="status">{unavailable}</p>
  {:else if !o || !range}<Loading label="Loading activity…" rows={8} />
  {:else if !log.length}{#if !loading}<Empty
        text={everyone || !allSteps.length
          ? "No searches, reads or feedback in this period."
          : "None of the events in this period are yours."}
        >{#if !everyone && allSteps.length}<button class="btn-secondary" onclick={() => set({ by: "all" })}
            >Show all events</button
          >{/if}</Empty
      >{/if}
  {:else if phone.current}
    {@render days(latest(log.length, shown.log ?? 30), "h2")}
    {@render more("log", log.length, 30, "event")}
    {#if cutNote}<p class="muted small">{cutNote}</p>{/if}
  {:else}
    <div
      class={["replay-body", { alone: !panel.open, under: width < PANEL_BESIDE, stale: loading }]}
      bind:clientWidth={width}
    >
      <div class="stage">
        <div class="player">
          <div class="picture">
            {#if points}
              <SimilarityMap
                o={og!}
                {place}
                {size}
                describe={(i) =>
                  size.values[i] ? `${eventsText(size.values[i]!)} in the period` : "no events in the period"}
                scope={everyAsset}
                {groups}
                {colourOf}
                {lit}
                {picked}
                {selected}
                onPick={(i) => {
                  selected = "";
                  picked = picked === i ? -1 : i;
                }}
                onGroup={choose}
                emphasis={pulses}
                label={`The library's assets as points, in groups by ${grouping}. An asset used so far is in its type's colour, the rest are faint, and an asset is ringed in the colour of the event playing. The lists beside it have the same events.`}
              >
                {#snippet legend()}
                  <ul class="key" aria-label="Key to the 3D map">
                    {#each familiesShown as family}<li>
                        <span class="dot" style={`background:var(--map-${family.k + 1})`}></span>{family.label}
                      </li>{/each}
                    <li><span class="dot faint"></span>Not used yet</li>
                    <li><span class="ring"></span>The event playing, in its colour on the timeline</li>
                  </ul>
                {/snippet}
              </SimilarityMap>
            {:else}
              <MindMap
                room={drawingRoom(width)}
                {branches}
                rootLabel="Library"
                rootFigure={eventsText(branches.reduce((sum, b) => sum + (counts.get(b.key) ?? 0), 0))}
                figure={(_, key) => eventsText(counts.get(key) ?? 0)}
                bar={(_, key) => [{ n: counts.get(key) ?? 0, token: "--muted" }]}
                scale={most}
                {selected}
                appeared={(key) => (counts.get(key) ?? 0) > 0}
                onSelect={choose}
                pulse={playing ? counts : null}
                label="The library mind map: its asset types and the tags their assets carry most, each with the number of events on it so far. The lists beside it have the same events."
              />
            {/if}
          </div>
          <div class="timeline">
            <div class="toolbar transport">
              <button
                class="btn-primary"
                title={playing ? undefined : `${playText(speed)}. Click or drag the timeline to move the playhead.`}
                disabled={loading}
                onclick={() => {
                  if (!playing) return play();
                  pause();
                  keep();
                }}>{playing ? "Pause" : clock >= end ? "Play from start" : "Play"}</button
              >
              <select aria-label="Speed" bind:value={speed}
                >{#each SPEEDS as option}<option value={option.value}>{option.label}</option>{/each}</select
              >
              <strong class="num">{stampText(clock)}</strong>
              <ul class="key" aria-label="Timeline key">
                {#each KINDS.filter((k) => timeline.counts.some((bin) => bin[k.id])) as k}<li>
                    <span class="swatch" style={`background:var(${k.token})`}></span>{k.label}
                  </li>{/each}
              </ul>
            </div>
            <div class="scrub">
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
                {#each timeline.counts as bin, b}
                  {@const x = (b / timeline.counts.length) * W}
                  {@const bw = W / timeline.counts.length - 1}
                  {@const played = start + (b + 1) * timeline.width <= clock}
                  {#each KINDS as k, n}
                    {@const below = KINDS.slice(0, n).reduce((s, q) => s + bin[q.id], 0)}
                    {#if bin[k.id]}<rect
                        {x}
                        y={H - ((below + bin[k.id]) / timeline.max) * (H - 4)}
                        width={bw}
                        height={(bin[k.id] / timeline.max) * (H - 4)}
                        style={`fill:var(${k.token});opacity:${played ? 1 : 0.35}`}
                      />{/if}
                  {/each}
                {/each}
              </svg>
              <span class="playhead" style={`inset-inline-start:${span ? ((clock - start) / span) * 100 : 100}%`}
              ></span>
              <input
                type="range"
                min={start}
                max={end}
                step={SCRUB_STEP}
                value={clock}
                aria-label="Playhead"
                aria-valuetext={stampText(clock)}
                oninput={(event) => {
                  pause();
                  clock = scrubTime(Number(event.currentTarget.value), end);
                  keep();
                }}
              />
            </div>
            <div class="ticks num"><span>{axis[0]}</span><span>{axis[2]}</span></div>
          </div>
        </div>
        {#if offMap}<p class="muted small caveat">
            {plural(offMap, "event")}
            {offMap === 1 ? "is" : "are"} not on this map.
          </p>{/if}
        {#if points && grouping === "type"}{@const gap = semanticGap("Grouping by meaning", workspace.semantic)}
          <p class="muted small caveat">
            {gap.text}
            {#if gap.href}<a href={appHref(gap.href)}>{gap.action}</a>{/if}
          </p>{/if}
        {#if cutNote}<p class="muted small caveat">{cutNote}</p>{/if}
      </div>
      {#if panel.open}<aside class="replay-side" aria-label="Details">
          {#if picked >= 0 || chosen}
            <header>
              <div>
                <h2 title={o.ref[picked]}>{o.title[picked] ?? chosen!.name}</h2>
                <p class="muted">
                  {o.kind[picked] ?? `${chosen!.kind} · ${plural(chosen!.members.length, "asset")}`}
                </p>
              </div>
              <button
                class="btn-quiet close"
                aria-label="Close"
                title="Back to the lists"
                onclick={() => {
                  picked = -1;
                  selected = "";
                }}><Icon name="close" /></button
              >
            </header>
            <section>
              {#if picked >= 0}<p><a class="btn btn-secondary" href={openAsset(o.ref[picked]!)}>Open</a></p>{/if}
              <h3>Events <span>{eventsText(chosenEvents.filter((s) => s.kind !== "hit").length)}</span></h3>
              {@render days(chosenEvents.slice(0, shown.chosen ?? 14), "h4", picked >= 0)}
              {#if !chosenEvents.length}<p class="muted">None yet</p>{/if}
              {@render more("chosen", chosenEvents.length, 14, "event")}
            </section>
          {:else}
            <section>
              <h2>
                Searches with no results
                <span>{totals.foundNothing.toLocaleString()} of {totals.searches.toLocaleString()}</span>
              </h2>
              <ul class="rows">
                {#each totals.misses.slice(0, shown.misses ?? SHORT) as [words, count]}<li>
                    {#if words === NO_QUERY}<span class="what muted">{words}</span>{:else}<a
                        class="what"
                        href={appHref(`/library/search?${new URLSearchParams([["q", words]])}`)}
                        title="Search again, and create the asset when it is still missing">{words}</a
                      >{/if}{#if count > 1}<span class="fig">{count.toLocaleString()} times</span>{/if}
                  </li>{:else}<li class="muted">None</li>{/each}
              </ul>
              {@render more("misses", totals.misses.length, SHORT, "search", "searches")}
            </section>
            <section>
              <h2>
                Feedback
                <span
                  >{[
                    totals.negative ? `${totals.negative.toLocaleString()} Not right` : "",
                    totals.positive ? `${totals.positive.toLocaleString()} Helpful` : "",
                  ]
                    .filter(Boolean)
                    .join(", ")}</span
                >
              </h2>
              <ol class="rows">
                {#each feedback.slice(0, shown.feedback ?? SHORT) as step}{@render event(
                    step,
                    whenText(step.t),
                  )}{:else}<li class="muted">None</li>{/each}
              </ol>
              {@render more("feedback", feedback.length, SHORT, "rating")}
            </section>
            <section>
              <h2>Most used</h2>
              <ol class="rows">
                {#each mostUsed as row}<li class="event used">
                    <a class="name" href={openAsset(row.ref)} title={row.ref}>{o.title[row.node]}</a>
                    <span class="about">{o.kind[row.node]}</span><span class="fig">{eventsText(row.count)}</span>
                  </li>{:else}<li class="muted">None</li>{/each}
              </ol>
            </section>
            <section>
              <h2>Latest events</h2>
              {@render days(latest(soFar, shown.recent ?? SHORT), "h3")}
              {#if !soFar}<p class="muted">None</p>{/if}
              {@render more("recent", soFar, SHORT, "event")}
            </section>
          {/if}
        </aside>{/if}
    </div>
  {/if}
</section>

<style>
  .replay {
    /* The map and its timeline take all the window has left under the header and the row of controls. */
    --player-size: max(420px, calc(100dvh - var(--frame-h) - var(--control-height-small) - 7.875rem));
    margin: 0;
  }
  .replay-tools {
    gap: var(--space-2);
    margin-block-end: var(--space-3);
  }
  .replay-tools select,
  .transport select {
    inline-size: auto;
    padding-inline-start: var(--space-2);
  }
  .how {
    flex-wrap: nowrap;
    gap: var(--space-2);
    margin-inline-start: auto;
  }
  .panel-toggle {
    inline-size: var(--control-height-small);
    padding: 0;
  }
  .replay-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 17rem;
    gap: var(--space-3);
    align-items: start;
  }
  .replay-body:is(.alone, .under) {
    grid-template-columns: minmax(0, 1fr);
  }
  /* Another period is being read: what is drawn is still the last one's. */
  .replay-body.stale {
    opacity: 0.5;
  }
  /* The map and its timeline are one card. It stays in view while the lists beside it scroll with the page. */
  .stage {
    position: sticky;
    inset-block-start: calc(var(--top-inset) + var(--space-2));
    min-inline-size: 0;
  }
  .player {
    display: flex;
    flex-direction: column;
    min-block-size: var(--player-size);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }
  .picture {
    display: flex;
    flex: 1;
    flex-direction: column;
    justify-content: center;
    min-inline-size: 0;
    --stage-size: calc(var(--player-size) - 8rem);
  }
  /* The list in the drawing's place is as tall as it is. */
  .player:has(:global(.types)) {
    min-block-size: 0;
  }
  .picture > :global(.types) {
    padding: var(--space-3);
  }
  .picture > :global(.mind-map) {
    margin-block: var(--space-3);
    padding-inline: var(--space-3);
  }
  .timeline {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-block-start: 1px solid var(--border);
  }
  .transport {
    gap: var(--space-2) var(--space-3);
  }
  .transport button {
    min-inline-size: 5rem;
  }
  .transport strong {
    font-size: var(--text-s);
  }
  .transport .key {
    margin-inline-start: auto;
  }
  /* The slider lies over the bars, unseen: a click or a drag anywhere on them moves it, and the line shows where it is. */
  .scrub {
    position: relative;
    block-size: var(--control-height);
    border-block-end: 1px solid var(--border-strong);
  }
  .scrub:focus-within {
    border-radius: var(--radius-xs);
    box-shadow: var(--focus-halo);
  }
  .scrub svg {
    display: block;
    inline-size: 100%;
    block-size: 100%;
  }
  .playhead {
    position: absolute;
    inset-block: 0;
    inline-size: 2px;
    translate: -50% 0;
    background: var(--text);
    pointer-events: none;
  }
  .playhead::after {
    content: "";
    position: absolute;
    inset-block-end: calc(-1 * var(--space-1));
    inset-inline-start: 50%;
    inline-size: var(--space-3);
    block-size: var(--space-3);
    border-radius: 50%;
    translate: -50% 0;
    background: var(--text);
  }
  .scrub input {
    position: absolute;
    inset: 0;
    inline-size: 100%;
    block-size: 100%;
    min-block-size: 0;
    margin: 0;
    padding: 0;
    opacity: 0;
    appearance: none;
    cursor: ew-resize;
  }
  /* A thumb of no width, so the slider's place under the pointer is the pointer's. */
  .scrub input::-webkit-slider-thumb {
    appearance: none;
    inline-size: 1px;
    block-size: var(--control-height);
  }
  .scrub input::-moz-range-thumb {
    inline-size: 1px;
    block-size: var(--control-height);
    border: 0;
  }
  .ticks {
    display: flex;
    justify-content: space-between;
    font-size: var(--text-xs);
    color: var(--muted);
  }
  .key {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-4);
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: var(--text-s);
    color: var(--muted);
  }
  .key li {
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }
  .swatch,
  .dot,
  .ring {
    flex: none;
    inline-size: 10px;
    block-size: 10px;
    border-radius: 50%;
  }
  .swatch {
    border-radius: var(--radius-xs);
  }
  .dot {
    background: var(--text);
  }
  .dot.faint {
    opacity: 0.25;
  }
  .ring {
    box-sizing: border-box;
    border: 2px solid;
  }
  /* The lists beside the map: one bordered column, a section each. */
  .replay-side {
    --control-height: var(--control-height-small);
    min-inline-size: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    font-size: var(--text-s);
  }
  .replay-side :global(.more) {
    gap: var(--space-2);
    padding: 0;
  }
  .replay-side header {
    display: flex;
    gap: var(--space-2);
    align-items: start;
    padding: var(--space-3);
  }
  .replay-side header div {
    flex: 1;
    min-inline-size: 0;
  }
  /* The days of a list of events. */
  .replay-side .day {
    display: grid;
    gap: var(--space-2);
    & :is(h3, h4) {
      margin: 0;
      color: var(--muted);
      font-size: var(--text-xs);
      font-weight: normal;
    }
  }
  .replay-side header h2 {
    font-size: var(--text-m);
    overflow-wrap: anywhere;
  }
  .replay-side p,
  .replay-side h2 {
    margin: 0;
  }
  .replay-side section {
    display: grid;
    gap: var(--space-2);
    margin: 0;
    padding: var(--space-3);
  }
  .replay-side > * + section {
    border-block-start: 1px solid var(--border);
  }
  .replay-side section h2,
  .replay-side h3 {
    display: flex;
    justify-content: space-between;
    gap: var(--space-2);
    margin: 0;
    font-size: var(--text-s);
    font-weight: var(--weight-strong);
  }
  .replay-side h2 span,
  .replay-side h3 span {
    font-weight: normal;
    color: var(--muted);
  }
  .close {
    inline-size: var(--control-height-small);
    padding: 0;
  }
  .rows {
    display: grid;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .rows li {
    display: flex;
    gap: var(--space-2);
    align-items: baseline;
    min-inline-size: 0;
  }
  /* A dot in the colour of its kind, the asset or the query, and when; under them what it was. */
  .rows .event {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 0 var(--space-2);
    & .dot {
      inline-size: 8px;
      block-size: 8px;
    }
    & .about {
      grid-column: 2 / -1;
    }
  }
  .rows .used {
    grid-template-columns: minmax(0, 1fr) auto;
    & .name {
      grid-column: 1 / -1;
    }
    & .about {
      grid-column: 1;
    }
  }
  a.name {
    font-weight: var(--weight-medium);
  }
  .about,
  .event :is(time, .fig) {
    color: var(--muted);
    font-size: var(--text-xs);
    white-space: nowrap;
  }
  .about {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rows a {
    color: var(--link);
    text-decoration: none;
  }
  .rows a:hover,
  .rows a:focus-visible {
    text-decoration: underline;
  }
  /* A name or a query takes a second line before it is cut. */
  .what,
  .name {
    display: -webkit-box;
    flex: 1;
    min-inline-size: 0;
    overflow: hidden;
    overflow-wrap: anywhere;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .fig {
    flex: none;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .caveat {
    margin: var(--space-2) 0 0;
  }
  /* Below this the map needs the whole width, and the lists go under it. */
  .replay-body.under .stage {
    position: static;
  }
  @media (width < 48rem) {
    .replay-tools {
      --control-height: 44px;
      flex-wrap: nowrap;
      & > select {
        flex: 1 1 auto;
        min-inline-size: 0;
        font-size: var(--text-m);
      }
    }
    .replay > .day {
      margin: 0 0 var(--space-5);
      & h2 {
        margin: 0 0 var(--space-1);
        font-size: var(--text-m);
      }
      & .rows {
        gap: 0;
      }
      & .event {
        padding-block: var(--space-2);
        border-block-start: 1px solid var(--border);
      }
    }
  }
</style>
