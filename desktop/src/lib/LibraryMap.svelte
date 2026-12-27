<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script module lang="ts">
  /** The panel beside the map folds away, to give the map the whole window: as it was left, until the app closes. */
  const panel = $state({ open: true });
</script>

<script lang="ts">
  // The library, or one bundle of it, as a map with three questions (Contents, Use, Problems). The map is every asset
  // as a point by meaning, in one plane or in 3D, or the mind map of asset types and the tags their assets carry. Each
  // question has its own filters, drawn on the map with how many assets each finds; the one chosen lights those assets,
  // counts them on each group's name, and lists exactly those beside the map with the figure that decides each one.
  // Choosing a group scopes the filters to it; choosing an asset shows what is wrong with it, what it is joined to and
  // the content closest to it in meaning. All of that is in the address, so a reload, a shared link and Back return to
  // the same map. A phone has no room for the drawing: it lists the same types and tags.
  import { onDestroy, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { api, type GetResult, appHref } from "./client";
  import Icon from "./Icon.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Segmented from "./ui/Segmented.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";
  import { plural } from "./format";
  import { FAMILIES } from "./graph-model";
  import {
    buildOverview,
    DAY,
    firstProblem,
    clusterPlace,
    GROUPINGS,
    type Grouping,
    regroup,
    groupFacts,
    groupJoins,
    groupsOf,
    mindMap,
    OUTDATED_LINKS,
    type Overview,
    type Pair,
    PROBLEMS,
    relations,
    tally,
    unplaced,
    type View,
    VIEWS,
  } from "./library-overview";
  import { joinsOf, LEVEL_CAP, LEVEL_STYLES, reach } from "./link-levels";
  import { libraryRead, searchHref } from "./library-model";
  import MindMap, { type Segment } from "./MindMap.svelte";
  import { explain } from "./messages";
  import { navigate } from "./navigation";
  import SimilarityMap from "./SimilarityMap.svelte";

  /**
   * The map's address. `view` is the question, `bundle` whose assets, `drawing` and `by` how they are drawn and gathered,
   * `show` the filters, `in` the chosen type, tag or group, `asset` the chosen asset and `q` what is typed. What is not
   * there is at its default. `select=<ref>` opens the map at an asset: the asset itself, or on Tags the tag it is under.
   */
  let { query }: { query: URLSearchParams } = $props();

  type Similar = GetResult<"/asset/related">["matches"][number];

  let o = $state.raw<Overview | null>(null);
  let error = $state<unknown>(null);
  let notice = $state("");
  const phone = new MediaQuery("width < 48rem");

  /** Go to the same map with `changes`. Each is a step Back undoes, but for typing and stepping, which `replace`. */
  function set(changes: Record<string, string | null>, replace = false) {
    clearTimeout(typing);
    written = filter.trim();
    const next = new URLSearchParams(query);
    next.delete("select");
    for (const [name, value] of Object.entries({ ...changes, q: written || null }))
      if (value === null) next.delete(name);
      else next.set(name, value);
    void navigate(`/library/map${next.size ? `?${next}` : ""}`, replace);
  }
  const view = $derived(VIEWS.find((v) => v.id === query.get("view"))?.id ?? "contents");
  const bundle = $derived(o?.bundles.indexOf(query.get("bundle") ?? "") ?? -1);
  /** Words typed to narrow the map: an asset matches when its name and tags together contain every one. */
  let filter = $state(untrack(() => query.get("q") ?? ""));
  /** What was typed when it last went into the address, so only an address from elsewhere (Back) changes the field. */
  let written = untrack(() => filter);
  let typing: ReturnType<typeof setTimeout> | undefined;
  function typed() {
    clearTimeout(typing);
    typing = setTimeout(() => set({}, true), 300);
  }
  onDestroy(() => clearTimeout(typing));
  $effect(() => {
    const q = query.get("q") ?? "";
    if (q !== written) filter = written = q;
  });
  const DRAWINGS = [
    { value: "tags", label: "Tags", title: "The asset types and the tags their assets carry most" },
    { value: "2d", label: "2D", title: "Every asset as a point, in one plane" },
    { value: "3d", label: "3D", title: "Every asset as a point, in 3D" },
  ] as const;
  /** The drawing: the mind map of types and tags (SVG), or every asset as a point (three.js) in one plane or in 3D;
   * unchosen, the plane when the index has assets grouped by meaning: it is read faster than 3D, which is one choice
   * away. A phone lists the types and tags instead. */
  const drawing = $derived(
    phone.current
      ? "tags"
      : (DRAWINGS.find((d) => d.value === query.get("drawing"))?.value ?? (o?.groupCount ? "2d" : "tags")),
  );
  const points = $derived(drawing !== "tags");
  const flat = $derived(drawing === "2d");
  /** What the points can be gathered by: by meaning only when the index holds the assets' meaning. */
  const groupings = $derived(
    GROUPINGS.filter((g) => (g.id !== "bundle" || (o?.bundles.length ?? 0) > 1) && (g.id !== "use" || o?.useKnown)).map(
      (g) => ({ ...g, off: g.id === "meaning" && !o?.groupCount }),
    ),
  );
  /** What the points are gathered by. By meaning they are akm's groups; by a property, one group for each value. */
  const groupBy = $derived<Grouping>(
    (groupings.find((g) => g.id === query.get("by") && !g.off) ?? groupings.find((g) => !g.off))!.id,
  );
  const regrouped = $derived(o ? regroup(o, groupBy) : null);
  /** The overview as the points read it: its groups are the grouping chosen. */
  const og = $derived(regrouped?.o ?? null);
  const groupWord = $derived(GROUPINGS.find((g) => g.id === groupBy)!.label.toLowerCase());
  /** Each group is a cluster of its assets, a disc in the plane and a ball in space, and no cluster overlaps another. */
  const place = $derived(og ? clusterPlace(og, flat ? 2 : 3) : new Float32Array(0));
  /** The asset the address asks the map to open at, by its place in the index; -1 when there is none. */
  const wanted = $derived(query.get("select") ?? "");
  const wantedAt = $derived(o && wanted ? o.ref.indexOf(wanted) : -1);
  /** The asset chosen, or -1: on the points, or on a phone from an address that names one. */
  const picked = $derived.by(() => {
    const ref = query.get("asset") ?? (points ? wanted : "");
    return o && ref && (points || phone.current) ? o.ref.indexOf(ref) : -1;
  });
  /** The asset whose closest content is open, and what was found. */
  let near = $state<{ ref: string; matches: Similar[] | null; error: string } | null>(null);

  const open = (ref: string) => searchHref(new URLSearchParams(), ref);
  const compare = (a: string, b: string) =>
    `/library/search?${new URLSearchParams([
      ["compare", a],
      ["compare", b],
    ])}`;

  const short = (ref: string) => ref.split("//").at(-1) ?? ref;

  async function load() {
    error = null;
    try {
      const payload = await api("/graph");
      if (payload.available) o = buildOverview(payload);
      else notice = payload.note;
    } catch (cause) {
      error = cause;
    }
  }
  void load();

  /** The assets in the bundle chosen, or in all of them. */
  const bundleScope = $derived(o ? o.ref.map((_, i) => i).filter((i) => bundle < 0 || o!.bundle[i] === bundle) : []);
  const words = $derived(filter.toLowerCase().split(/\s+/).filter(Boolean));
  /** The assets of the bundle whose name or tags hold every word typed. */
  const found = $derived(
    o && words.length
      ? bundleScope.filter((i) => {
          const text = `${o!.ref[i]} ${(o!.tags[i] ?? []).map((t) => o!.tagNames[t]).join(" ")}`.toLowerCase();
          return words.every((w) => text.includes(w));
        })
      : bundleScope,
  );
  /** The assets whose name or tags hold every word typed, or null when nothing is typed. */
  const matching = $derived(o && words.length ? new Set(found) : null);
  /** The assets in scope: those of the bundle that match what is typed. */
  const scope = $derived(matching ? bundleScope.filter((i) => matching.has(i)) : bundleScope);
  const readsOf = (members: readonly number[]) => members.reduce((sum, i) => sum + o!.shows[i]!, 0);
  // Each view draws the tags its question is about: the largest, the most read, or the ones with most problems.
  const branches = $derived(
    o ? mindMap(o, 44, scope, view === "use" ? readsOf : view === "problems" ? (m) => problemsOf(m) : undefined) : [],
  );
  /** The groups the points are gathered in, named by their tags (by meaning) or by the property's value. */
  const groups = $derived(
    og ? groupsOf(og, bundleScope).map((g) => (regrouped!.names ? { ...g, label: regrouped!.names[g.id]! } : g)) : [],
  );
  const parts = $derived(
    new Map<string, { name: string; type: string; tag: string; group: boolean; members: number[] }>([
      ...branches.flatMap((b) => [
        [b.key, { name: b.label, type: "", tag: "", group: false, members: b.members }] as const,
        ...b.leaves.map(
          (l) => [l.key, { name: l.label, type: b.label, tag: l.label, group: false, members: l.members }] as const,
        ),
      ]),
      ...groups.map((g) => [g.key, { name: g.label, type: "", tag: "", group: true, members: g.members }] as const),
    ]),
  );
  const largestTag = $derived(Math.max(1, ...branches.flatMap((b) => b.leaves.map((l) => l.members.length))));
  /** The type, tag or group chosen, as far as this drawing has it. */
  const selected = $derived.by(() => {
    const key = query.get("in") ?? "";
    if (parts.has(key) && key.startsWith("g:") === points) return key;
    if (points || wantedAt < 0) return "";
    const b = branches.find((x) => x.members.includes(wantedAt));
    return b?.leaves.find((l) => l.members.includes(wantedAt))?.key ?? b?.key ?? "";
  });

  const useOf = (members: readonly number[]) =>
    tally(members, (i) => o!.use[i] ?? null, o?.useClasses.map((u) => u.id) ?? []);
  function problemsOf(members: readonly number[]) {
    return members.filter((i) => o!.problems[i]!.length > 0).length;
  }

  /** What a type's or tag's label says in each view. */
  function figure(members: number[]): string {
    if (view === "use" && o!.useKnown) return `${plural(readsOf(members), "read")}`;
    if (view === "problems") return plural(problemsOf(members), "problem");
    return members.length.toLocaleString();
  }
  /** The bar under a tag: its assets, split by what the view shows. */
  function bar(members: number[]): Segment[] {
    if (view === "use" && o!.useKnown) {
      const u = useOf(members);
      return o?.useClasses.map((c) => ({ n: u[c.id], token: c.token })) ?? [];
    }
    if (view === "problems") {
      const p = tally(
        members,
        (i) => firstProblem(o!, i),
        PROBLEMS.map((x) => x.id),
      );
      const none = members.length - PROBLEMS.reduce((sum, x) => sum + p[x.id], 0);
      return [...PROBLEMS.map((x) => ({ n: p[x.id], token: x.token })), { n: none, token: "--use-0" }];
    }
    return [{ n: members.length, token: `--map-${o!.family[members[0] ?? 0]! + 1}` }];
  }

  const choose = (key: string) => set({ in: selected === key ? null : key, asset: null });
  /** A point chosen on the map, or let go. */
  const pick = (i: number) => set({ asset: picked === i ? null : o!.ref[i]! });
  /** The arrow keys on the 3D map: the previous or next asset of the picked one's group, in name order; with nothing
   * picked, the first of the first group. */
  function step(direction: -1 | 1) {
    const group = groups.find((g) => g.key === (picked >= 0 ? `g:${o!.group[picked]}` : ""));
    const order = [...(group ?? groups[0])!.members].sort((a, b) => (o!.ref[a]! < o!.ref[b]! ? -1 : 1));
    const at = order.indexOf(picked);
    const next = at < 0 ? order[0] : order[(at + direction + order.length) % order.length];
    if (next !== undefined && next !== picked) set({ asset: o!.ref[next]! }, true);
  }
  /** How many of each list is drawn, by the list's name, once more of it was asked for. */
  let shown = $state<Record<string, number>>({});
  /** The panel beside the map: it shows its top again whenever what is chosen changes. */
  let side = $state<HTMLElement>();
  $effect(() => {
    void selected;
    void picked;
    void view;
    if (side) side.scrollTop = 0;
  });
  function onKey(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    if (showMenu?.open) {
      showMenu.open = false;
      showMenu.querySelector("summary")?.focus();
    } else if (filter && event.target instanceof HTMLInputElement) {
      filter = "";
      set({}, true);
    } else if (picked >= 0) set({ asset: null });
    else if (selected) choose(selected);
  }

  // ---- The side column ----
  const part = $derived(parts.get(selected) ?? null);
  const members = $derived(part?.members ?? scope);
  const facts = $derived(o ? groupFacts(o, members) : null);
  // Problems draws only what makes a problem: replacement and contradiction links, and near-duplicates.
  const joined = $derived(
    !o || !selected
      ? []
      : selected.startsWith("g:")
        ? groupJoins(og!, Number(selected.slice(2)), view === "problems" ? OUTDATED_LINKS : null)
        : relations(o, branches, selected, view === "problems" ? OUTDATED_LINKS : null),
  );
  const top = (list: readonly number[], by: (i: number) => number) =>
    list.filter((i) => by(i) > 0).sort((a, b) => by(b) - by(a) || a - b);
  /** The usage window in words: "the last 90 days". */
  const windowText = $derived(
    o?.useSince ? `the last ${Math.round((o.at - Date.parse(o.useSince)) / DAY)} days` : "the usage window",
  );
  /** One of a view's filters: the assets (or pairs of assets) its question is asked to find, and what to say of each. */
  type Finding = {
    id: string;
    label: string;
    /** The order of the list, and what to do with what is on it. */
    hint: string;
    assets: number[];
    note: (i: number) => string;
    pairs?: Pair[];
  };
  /** The feedback given on an asset: "2 negative, 1 positive", without a zero. */
  const feedbackOf = (i: number) =>
    [o!.negative[i] ? `${o!.negative[i]} negative` : "", o!.positive[i] ? `${o!.positive[i]} positive` : ""]
      .filter(Boolean)
      .join(", ");
  /** The view's filters over `pool`: the bundle, or the group chosen. */
  function findingsOf(pool: readonly number[]): Finding[] {
    if (!o) return [];
    const f = groupFacts(o, pool);
    const readsOf = (i: number) => (o!.shows[i] ? plural(o!.shows[i]!, "read") : "");
    const mostReadFirst = (list: readonly number[]) => [...list].sort((a, b) => o!.shows[b]! - o!.shows[a]! || a - b);
    const byReads = o.useKnown ? "Most read first. " : "";
    const ofPairs = (pairs: Pair[]) => [...new Set(pairs.flatMap((d) => [d.a, d.b]))];
    if (view === "use") {
      if (!o.useKnown) return [];
      return [
        {
          id: "retire",
          label: "Not read, untouched 6+ months",
          hint: "Longest untouched first. Open one to archive it.",
          assets: pool
            .filter((i) => o!.use[i] === "unread")
            .sort((a, b) => (o!.modified[a] ?? "").localeCompare(o!.modified[b] ?? "") || a - b),
          // The list is headed "longest untouched first", so a row says only how long.
          note: (i: number) => untouched(i).replace("untouched ", ""),
        },
        ...(o.feedbackKnown
          ? [
              {
                id: "disliked",
                label: "Read but disliked",
                hint: "Most read first. Open one to fix what readers found wrong.",
                assets: top(f.disliked, (i) => o!.shows[i]!),
                note: feedbackOf,
              },
            ]
          : []),
        {
          id: "most",
          label: "Most read",
          hint: "What agents are given most. Open one to check it is still right.",
          assets: top(pool, (i) => o!.shows[i]!).slice(0, 30),
          note: readsOf,
        },
      ];
    }
    if (view === "problems") {
      const pairs = [...f.duplicatesInside, ...f.duplicatesOutside];
      // Whether an outdated asset is still read is only known when akm reported the window's use.
      const outdated: Finding[] = o.useKnown
        ? [
            {
              id: "outdatedRead",
              label: "Outdated, still read",
              hint: "Agents are still given these. Most read first. Open one to archive it or fix its link.",
              assets: top(f.outdated, (i) => o!.shows[i]!),
              note: outdatedNote,
            },
          ]
        : [
            {
              id: "outdated",
              label: "Outdated",
              hint: "Open one to archive it or fix its link.",
              assets: f.outdated,
              note: outdatedNote,
            },
          ];
      return [
        ...outdated,
        ...(o.duplicatesKnown
          ? [
              {
                id: "pairs",
                label: "Near-identical pairs",
                hint: "Compare each pair and keep one.",
                assets: ofPairs(pairs),
                note: () => "",
                pairs,
              },
            ]
          : []),
        ...(o.feedbackKnown
          ? [
              {
                id: "disliked",
                label: "Disliked",
                hint: `More negative feedback than positive${o.useKnown ? ", most read first" : ""}. Open one to fix it.`,
                assets: mostReadFirst(f.disliked),
                note: feedbackOf,
              },
            ]
          : []),
        ...(o.useKnown
          ? [
              {
                id: "outdatedUnread",
                label: "Outdated, unread",
                hint: `Not read in ${windowText}. Archive the ones you do not need.`,
                assets: f.outdated.filter((i) => !o!.shows[i]),
                note: outdatedNote,
              },
            ]
          : []),
      ];
    }
    const across = [...f.duplicatesInside, ...f.duplicatesOutside].filter((d) => o!.bundle[d.a] !== o!.bundle[d.b]);
    return [
      ...FAMILIES.map((family, k) => ({
        id: `type:${k}`,
        label: family.label,
        hint: byReads.trim(),
        assets: mostReadFirst(pool.filter((i) => o!.family[i] === k)),
        note: readsOf,
      })).filter((x) => x.assets.length),
      {
        id: "unlinked",
        label: "Not linked to anything",
        hint: `${byReads}Open one to link it to what it belongs with.`,
        assets: mostReadFirst(pool.filter((i) => !o!.degree[i])),
        note: readsOf,
      },
      ...(o.bundles.length > 1 && o.duplicatesKnown
        ? [
            {
              id: "repeated",
              label: "Repeated across bundles",
              hint: "Nearly the same content in two bundles. Compare and keep one.",
              assets: ofPairs(across),
              note: () => "",
              pairs: across,
            },
          ]
        : []),
    ];
  }
  /** The filters as the buttons show them: over the group chosen, or the bundle. */
  const findings = $derived(findingsOf(members));
  /** The filters chosen. Use and Problems open on their first filter that finds anything: the work their question is
   * asked for. Contents opens with none: the whole library, by group. */
  const asked = $derived(query.get("show"));
  const chosenIds = $derived(
    asked !== null
      ? asked.split(",").filter(Boolean)
      : (view === "contents" ? [] : findings.filter((x) => x.assets.length).slice(0, 1)).map((f) => f.id),
  );
  /** Several filters as one: an asset of any chosen type that also meets any chosen condition. Types alone, or
   * conditions alone, show whatever any of them finds. */
  function combine(all: Finding[], ids: readonly string[]): Finding | null {
    const on = all.filter((f) => ids.includes(f.id));
    if (on.length < 2) return on[0] ?? null;
    const types = on.filter((f) => f.id.startsWith("type:"));
    const rest = on.filter((f) => !f.id.startsWith("type:"));
    const any = (list: Finding[]) => new Set(list.flatMap((f) => f.assets));
    const first = any(types.length ? types : rest);
    const also = types.length && rest.length ? any(rest) : null;
    const noted = [...rest, ...types];
    return {
      id: on.map((f) => f.id).join("+"),
      label: [types.map((f) => f.label).join(", "), rest.map((f) => f.label).join(" or ")].filter(Boolean).join(": "),
      hint: "",
      assets: [...first].filter((i) => !also || also.has(i)).sort((a, b) => o!.shows[b]! - o!.shows[a]! || a - b),
      note: (i) => noted.find((f) => f.assets.includes(i))?.note(i) ?? "",
    };
  }
  const finding = $derived(combine(findings, chosenIds));
  const show = (ids: string[]) => set({ show: ids.length || view !== "contents" ? ids.join(",") : null });
  let showMenu = $state<HTMLDetailsElement>();
  /** How many of what the filter finds each group holds, over the whole bundle: where to start. */
  const perGroup = $derived.by(() => {
    const found = new Set(combine(findingsOf(scope), chosenIds)?.assets ?? []);
    return new Map(groups.map((g) => [g.key, g.members.filter((i) => found.has(i)).length]));
  });
  /** The figure after a group's name on the map: its size, or how many of its assets the filter finds. */
  const groupFigure = (g: { key: string; members: readonly number[] }) =>
    !finding
      ? g.members.length.toLocaleString()
      : perGroup.get(g.key)
        ? `${perGroup.get(g.key)} of ${g.members.length}`
        : "";
  /** Assets in the bundle that are not points on the 3D map: akm's stored layout has no group for them. */
  const offMap = $derived(og ? unplaced(og, bundleScope) : 0);
  const scopeName = $derived(bundle < 0 ? "All bundles" : (o?.bundles[bundle] ?? ""));
  /** Whether there is anything to say beside the map. */
  const beside = $derived(picked >= 0 || !!part || !!finding || (points && groups.length > 0));
  const nameOf = (key: string) => {
    const p = parts.get(key);
    if (!p) return key;
    return p.group || p.type ? (p.type ? `${p.name} · ${p.type}` : p.name) : `${p.name}, under no tag on the map`;
  };

  async function similar(ref: string) {
    if (near?.ref === ref) {
      near = null;
      return;
    }
    near = { ref, matches: null, error: "" };
    try {
      const result = await libraryRead("/asset/related", { ref, scope: "all" });
      if (near?.ref === ref) near = { ref, matches: result.matches.slice(0, 6), error: "" };
    } catch (cause) {
      if (near?.ref === ref) near = { ref, matches: [], error: explain(cause).message };
    }
  }

  // ---- The 3D map ----
  /** Contents colours a point by its group (hues spaced by the golden angle), Use by its use, Problems by its problem. */
  const colourOf = (i: number) => {
    if (view === "use" && o!.useKnown) return o!.useClasses.find((u) => u.id === o!.use[i])?.token ?? "--border";
    if (view === "problems") return PROBLEMS.find((p) => p.id === firstProblem(o!, i))?.token ?? "--border";
    return `--map-${o!.family[i]! + 1}`;
  };
  /** Every join akm reports for this view: declared links (Problems: replacement and contradiction only) and
   * near-duplicates. */
  const allJoins = $derived(o ? joinsOf(o, view === "problems" ? OUTDATED_LINKS : null) : []);
  /** What the picked asset is joined to directly. */
  const pickedJoins = $derived.by(() => {
    const out: Array<{ i: number; what: string }> = [];
    if (picked >= 0)
      for (const j of allJoins)
        if (j.a === picked || j.b === picked) out.push({ i: j.a === picked ? j.b : j.a, what: j.what });
    return out;
  });
  /** What it is joined to one, two and three steps out. */
  const reached = $derived(o && picked >= 0 ? reach(allJoins, o.count, picked) : null);
  /** Whether an asset is a point on this map: it has a group by meaning and is in the bundle chosen. */
  const drawn = (i: number) => o!.group[i]! >= 0 && (bundle < 0 || o!.bundle[i] === bundle);
  /** Per level: the assets shown on the map, those reached but not on it, and those cut by the cap. */
  const levelFigures = $derived(
    reached?.levels.map((l) => {
      const shown = l.nodes.filter(drawn);
      return { shown, off: l.nodes.length - shown.length, cut: l.cut };
    }) ?? null,
  );
  /** What is drawn in full: the pick and what it is joined to; or what the filter finds, among what is typed and
   * the group chosen; the rest fades and stays in place. */
  const lit = $derived(
    picked >= 0
      ? new Set([picked, ...(reached?.levels.flatMap((l) => l.nodes) ?? [])])
      : finding
        ? new Set(finding.assets)
        : part?.group
          ? new Set(members)
          : matching,
  );
  const lines = $derived.by(() => {
    if (!o) return [];
    if (picked >= 0)
      return (reached?.links ?? [])
        .filter((l) => drawn(l.a) && drawn(l.b))
        .map((l) => ({ from: l.a, to: l.b, weight: 1, level: l.level }));
    // A chosen group's joins to other groups are drawn where the panel lists them: not in Use.
    if (!part?.group || view === "use") return [];
    const strongest = Math.max(1, ...joined.map((r) => r.links + r.duplicates));
    return joined
      .slice(0, 12)
      .filter((r) => groups.some((g) => g.key === r.key))
      .map((r) => ({ from: selected, to: r.key, weight: (r.links + r.duplicates) / strongest }));
  });
  /** What a point's size stands for: links in Contents, so a large point is a hub, and reads in Use and Problems, so
   * a large point is one agents are given often. Only what the filter finds is drawn to size. */
  const size = $derived.by(() => {
    if (!o || (view !== "contents" && !o.useKnown)) return null;
    const values = view === "contents" ? o.degree : o.shows;
    return {
      label: view === "contents" ? "links" : "reads",
      values,
      largest: bundleScope.reduce((most, i) => Math.max(most, values[i]!), 0),
    };
  });
  /** What an asset's colour, depth and size stand for, in akm's recorded figures: said after its name on the map. */
  const ago = (iso: string) => {
    const days = Math.floor((o!.at - Date.parse(iso)) / DAY);
    return days < 1 ? "today" : `${plural(days, "day")} ago`;
  };
  const reads = (i: number) =>
    !o!.useKnown
      ? "reads unknown"
      : o!.shows[i]
        ? `read ${plural(o!.shows[i]!, "time")}${o!.lastShown[i] ? `, last ${ago(o!.lastShown[i]!)}` : ""}`
        : `not read in ${windowText}`;
  /** How long since an asset's file was changed, in words: "untouched 19 months". */
  const untouched = (i: number) => {
    if (!o!.modified[i]) return "";
    const days = Math.floor((o!.at - Date.parse(o!.modified[i]!)) / DAY);
    return `untouched ${days < 60 ? plural(days, "day") : days < 730 ? plural(Math.floor(days / 30), "month") : plural(Math.floor(days / 365), "year")}`;
  };
  const problem = (i: number) => PROBLEMS.find((p) => p.id === firstProblem(o!, i))?.label.toLowerCase();
  /** Why an outdated asset is outdated, and how much it is still read. */
  const outdatedNote = (i: number) =>
    [[...new Set(o!.outdatedWhy[i]!.map((x) => x.why))].join(", "), o!.shows[i] ? plural(o!.shows[i]!, "read") : ""]
      .filter(Boolean)
      .join(", ");
  /** The near-duplicate pairs an asset is in. */
  const pairsOf = (i: number) => o!.duplicates.filter((d) => d.a === i || d.b === i);
  function describe(i: number): string {
    const colour =
      view === "use"
        ? reads(i)
        : view === "problems"
          ? (problem(i) ?? "no problem recorded")
          : (parts.get(`g:${o!.group[i]}`)?.name ?? "");
    const bySize = view !== "contents" ? reads(i) : o!.degree[i] ? plural(o!.degree[i]!, "link") : "";
    return [...new Set([colour, bySize])].filter(Boolean).join(", ");
  }

  const question = $derived(VIEWS.find((v) => v.id === view)!.question);
  const embeddings = "/settings/config?section=embedding-settings";
  /** What the picture leaves out or cannot tell, and where that is changed: one line under it. */
  const caveat = $derived.by((): { text: string; href?: string; action?: string } | null => {
    if (!o) return null;
    if (view === "use" && !o.useKnown) return { text: "akm has no record of reads yet, so use is not known." };
    if (view === "problems" && !o.duplicatesKnown)
      return { text: "Finding near-identical assets needs embeddings.", href: embeddings, action: "Set up embeddings" };
    if (points && !o.groupCount)
      return { text: "Grouping by meaning needs embeddings.", href: embeddings, action: "Set up embeddings" };
    if (points && offMap)
      return {
        text: `${plural(offMap, "asset is", "assets are")} not shown: the index does not hold ${offMap === 1 ? "its" : "their"} meaning yet.`,
        href: "/settings/bundles",
        action: "Refresh the index",
      };
    return null;
  });
  const mapLabel = $derived(
    o
      ? `${question} A mind map of ${plural(scope.length, "asset")} in ${scopeName}: asset types and the tags their assets carry most. Choosing one draws what it is linked to and lists its assets beside the map.`
      : "",
  );
</script>

{#snippet more(id: string, total: number, limit: number, one = "asset")}
  {#if total > limit}<ShowMore bind:shown={() => shown[id] ?? limit, (n) => (shown[id] = n)} {total} {one} />{/if}
{/snippet}

{#snippet name(ref: string)}{#each short(ref).split("/") as part, k}{#if k}/<wbr />{/if}{part}{/each}{/snippet}

{#snippet assetList(list: number[], note: (i: number) => string, limit: number, id: string)}
  <ul class="rows">
    {#each list.slice(0, shown[id] ?? limit) as i (i)}<li>
        <a href={appHref(open(o!.ref[i]!))} title={o!.ref[i]}>{@render name(o!.ref[i]!)}</a>{#if note(i)}<span
            class="count">{note(i)}</span
          >{/if}
      </li>{/each}
  </ul>
  {@render more(id, list.length, limit)}
{/snippet}

{#snippet colourKey(none: string)}
  {#if view !== "contents"}<ul class="colour-key">
      {#if view === "use"}{#each o?.useClasses ?? [] as u}<li>
            <span class="swatch" style={`background:var(${u.token})`}></span>{u.label}
          </li>{/each}
      {:else}{#each PROBLEMS as p}<li>
            <span class="swatch" style={`background:var(${p.token})`}></span>{p.label}
          </li>{/each}
        <li><span class="swatch" style={`background:var(${none})`}></span>No problem recorded</li>{/if}
    </ul>{/if}
{/snippet}

{#snippet pairList(list: Pair[], id: string)}
  <ul class="pairs">
    {#each list.slice(0, shown[id] ?? 8) as d (`${d.a} ${d.b}`)}<li>
        <a href={appHref(open(o!.ref[d.a]!))} title={o!.ref[d.a]}>{@render name(o!.ref[d.a]!)}</a>
        <a href={appHref(open(o!.ref[d.b]!))} title={o!.ref[d.b]}>{@render name(o!.ref[d.b]!)}</a>
        <span class="pair-foot"
          ><span class="count">{Math.round(d.cosine * 100)}% alike</span><a
            href={appHref(compare(o!.ref[d.a]!, o!.ref[d.b]!))}>Compare</a
          ></span
        >
      </li>{/each}
  </ul>
  {@render more(id, list.length, 8, "pair")}
{/snippet}

<svelte:window
  onkeydown={onKey}
  onclick={(event) => {
    if (showMenu?.open && !showMenu.contains(event.target as Node)) showMenu.open = false;
  }}
/>
<div class="map-page">
  {#if error}<ErrorBlock title="The map could not load" {error} retry={load} />
  {:else if notice}<p class="notice" role="status">{notice}</p>
  {:else}
    <!-- What is asked and of which assets, then how it is drawn: one row, every control the same height. -->
    <div class="toolbar map-tools">
      <Segmented
        label="Question"
        options={VIEWS.map((v) => ({ value: v.id, label: v.label, title: v.question }))}
        bind:value={() => view, (v) => set({ view: v === "contents" ? null : v, show: null })}
      />
      {#if o}
        {#if o.bundles.length > 1}<select
            class="bundle-pick"
            aria-label="Bundle"
            bind:value={() => bundle, (b) => set({ bundle: o!.bundles[b] ?? null, in: null, asset: null })}
            ><option value={-1}>All bundles</option>{#each o.bundles as name, b}<option value={b}>{name}</option
              >{/each}</select
          >{/if}
        <details class="show" bind:this={showMenu}>
          <summary title={finding?.label ?? "Every asset is shown"} aria-haspopup="true"
            ><span class="sr-only">Show:</span>
            <span class="shown"
              >{finding
                ? `${chosenIds.length > 1 ? `${chosenIds.length} selected` : finding.label} (${(finding.pairs ?? finding.assets).length.toLocaleString()})`
                : "All assets"}</span
            ><Icon name="chevron-down" /></summary
          >
          <div class="show-menu" role="group" aria-label="Show on the map">
            {#if part}<p class="muted small">In {part.name}</p>{/if}
            {#each findings as f (f.id)}<label class:none={!f.assets.length}
                ><input
                  type="checkbox"
                  checked={chosenIds.includes(f.id)}
                  disabled={!f.assets.length}
                  onchange={() =>
                    show(chosenIds.includes(f.id) ? chosenIds.filter((x) => x !== f.id) : [...chosenIds, f.id])}
                />{f.label}<span class="count">{(f.pairs ?? f.assets).length.toLocaleString()}</span></label
              >{/each}
            <button class="btn-quiet" disabled={!chosenIds.length} onclick={() => show([])}>Show all assets</button>
          </div>
        </details>
        <label class="map-filter"
          ><span class="sr-only">Filter</span><input
            type="search"
            bind:value={filter}
            oninput={typed}
            placeholder="Find assets"
            title="Find by name or tag"
            autocomplete="off"
          />{#if matching}<span class="muted small num" role="status"
              >{matching.size.toLocaleString()} of {bundleScope.length.toLocaleString()}<span class="sr-only"
                >{" "}assets</span
              ></span
            >{/if}</label
        >
        {#if !phone.current}<div class="toolbar how">
            {#if points}<select
                aria-label="Group by"
                title="What the points are gathered by"
                bind:value={() => groupBy, (by) => set({ by, in: null, asset: null })}
                >{#each groupings as g}<option value={g.id} disabled={g.off}>By {g.label.toLowerCase()}</option
                  >{/each}</select
              >{/if}
            <Segmented
              label="Drawing"
              options={[...DRAWINGS]}
              bind:value={() => drawing, (value) => set({ drawing: value })}
            />
            <button
              class="btn-secondary panel-toggle"
              disabled={!beside}
              aria-expanded={beside && panel.open}
              aria-label={panel.open && beside ? "Hide panel" : "Show panel"}
              title={beside ? (panel.open ? "Hide panel" : "Show panel") : "The panel lists what you choose on the map"}
              onclick={() => (panel.open = !panel.open)}><Icon name="panel-right" /></button
            >
          </div>{/if}
      {/if}
    </div>
    {#if o === null}<Loading label="Loading the map…" rows={8} />{/if}
  {/if}
  {#if o && facts}
    {#if wanted && wantedAt < 0}<p class="notice" role="status">No asset “{wanted}” is in the library.</p>{/if}
    {#if points}<p class="sr-only" role="status">
        {picked >= 0 && levelFigures
          ? `Selected ${o.ref[picked]}. ${levelFigures.map((l, k) => `${LEVEL_STYLES[k]!.label}: ${plural(l.shown.length, "asset")}`).join(". ")}.`
          : ""}
      </p>{/if}
    {#if !bundleScope.length}<p class="notice" role="status">No assets in {scopeName}.</p>{/if}
    <div class="map-body" class:alone={phone.current || !panel.open || !beside}>
      {#if phone.current}
        {#if !beside}<div class="types" role="group" aria-label={question}>
            {#each branches as b (b.key)}<section>
                <button class="btn-quiet type" onclick={() => choose(b.key)}
                  ><span class="swatch round" style={`background:var(--map-${b.family + 1})`}></span>{b.label}<span
                    class="count">{figure(b.members)}</span
                  ></button
                >
                <ul>
                  {#each b.leaves as leaf (leaf.key)}<li>
                      <button class="btn-secondary" onclick={() => choose(leaf.key)}
                        >{leaf.label}<span class="count">{figure(leaf.members)}</span></button
                      >
                    </li>{/each}
                </ul>
              </section>{/each}
          </div>{/if}
      {:else}<div class="map-stage">
          {#if points}{#if groups.length}<SimilarityMap
                o={og!}
                {place}
                {flat}
                {size}
                {describe}
                {groupFigure}
                scope={bundleScope}
                {groups}
                {colourOf}
                {lit}
                {lines}
                levels={levelFigures
                  ? [levelFigures[0]!.shown, levelFigures[1]!.shown, levelFigures[2]!.shown]
                  : undefined}
                {picked}
                {selected}
                related={joined.slice(0, 12).map((r) => r.key)}
                onPick={pick}
                onGroup={choose}
                onStep={step}
                label={`${question} The ${plural(bundleScope.length - offMap, "asset")} of ${scopeName} that have a group by ${groupWord}, as points, in ${plural(groups.length, "group")}.${offMap ? ` ${plural(offMap, "asset")} not shown.` : ""}`}
              >
                {#snippet legend()}
                  {#if view === "contents"}<ul class="colour-key">
                      {#each FAMILIES.map( (family, k) => ({ ...family, k }), ).filter( (f) => bundleScope.some((i) => o!.family[i] === f.k), ) as family}<li
                        >
                          <span class="swatch round" style={`background:var(--map-${family.k + 1})`}
                          ></span>{family.label}
                        </li>{/each}
                    </ul>{/if}
                  {@render colourKey("--border")}
                {/snippet}
              </SimilarityMap>{/if}
          {:else}<div class="tags">
              <MindMap
                {branches}
                rootLabel={scopeName}
                rootFigure={view === "contents" ? scope.length.toLocaleString() : figure(scope)}
                {figure}
                {bar}
                scale={largestTag}
                {selected}
                related={joined.slice(0, 12)}
                onSelect={choose}
                label={mapLabel}
              />
            </div>
            {@render colourKey("--use-0")}{/if}
        </div>{/if}

      {#if beside && (panel.open || phone.current)}<aside
          class="map-side"
          aria-label="Details"
          aria-live="polite"
          bind:this={side}
        >
          {#if picked >= 0}
            {@const i = picked}
            <header class="side-head">
              <div>
                <h2>{short(o.ref[i]!)}</h2>
                <p class="muted">{o.types[o.type[i]!]} · {o.bundles[o.bundle[i]!]}</p>
              </div>
              <button class="btn-quiet close" onclick={() => set({ asset: null })} aria-label="Close"
                ><Icon name="close" /></button
              >
            </header>
            <section>
              <div class="toolbar actions">
                <a class="btn btn-secondary" href={appHref(open(o.ref[i]!))}>Open</a>
                <button
                  class="btn-secondary"
                  aria-expanded={near?.ref === o.ref[i]}
                  onclick={() => similar(o!.ref[i]!)}
                  title="The assets closest to this one in meaning, with their measured similarity">Most similar</button
                >
              </div>
              {#if o.problems[i]!.length}<ul class="wrong">
                  {#if o.problems[i]!.includes("outdated")}<li>
                      <strong>Outdated:</strong>
                      {#each o.outdatedWhy[i]! as x, n}{n ? ", " : ""}{x.why}{#if x.by >= 0}{" by "}<a
                            href={appHref(open(o.ref[x.by]!))}
                            title={o.ref[x.by]}>{@render name(o.ref[x.by]!)}</a
                          >{/if}{/each}. Open it to archive it or fix the link.
                    </li>{/if}
                  {#if o.problems[i]!.includes("negative")}<li>
                      <strong>Disliked:</strong>
                      {feedbackOf(i)}. Open it to fix what readers found wrong.
                    </li>{/if}
                  {#each pairsOf(i) as d}{@const other = d.a === i ? d.b : d.a}
                    <li>
                      <strong>Nearly the same as</strong>
                      <button class="btn-link" onclick={() => pick(other)} title={o.ref[other]}
                        >{@render name(o.ref[other]!)}</button
                      >
                      ({Math.round(d.cosine * 100)}% alike).
                      <a href={appHref(compare(o.ref[i]!, o.ref[other]!))}>Compare</a> and keep one.
                    </li>{/each}
                </ul>{/if}
              <dl class="figures">
                <dt>Reads</dt>
                <dd>
                  {!o.useKnown
                    ? "Not known"
                    : o.shows[i]
                      ? `${o.shows[i]!.toLocaleString()}${o.lastShown[i] ? `, last ${ago(o.lastShown[i]!)}` : ""}`
                      : `None in ${windowText}`}
                </dd>
                <dt>Last edited</dt>
                <dd><Time value={o.modified[i]} missing="Not known" /></dd>
                {#if o.feedbackKnown && (o.positive[i] || o.negative[i])}<dt>Feedback</dt>
                  <dd>{feedbackOf(i)}</dd>{/if}
              </dl>
              {#if near?.ref === o.ref[i]}<div class="near">
                  {#if near.error}<p class="muted">{near.error}</p>
                  {:else if !near.matches}<p class="muted">Finding the most similar assets…</p>
                  {:else if !near.matches.length}<p class="muted">Nothing similar was found.</p>
                  {:else}<ul class="rows">
                      {#each near.matches as m}<li>
                          <a href={appHref(open(m.ref))} title={m.ref}>{@render name(m.ref)}</a><span class="count"
                            >{Math.round(m.cosine * 100)}% alike</span
                          ><a class="compare" href={appHref(compare(o.ref[i]!, m.ref))}>Compare</a>
                        </li>{/each}
                    </ul>{/if}
                </div>{/if}
            </section>
            {#if pickedJoins.length}<section>
                <h3>Linked to</h3>
                {#if points && levelFigures}<ul class="levels">
                    {#each LEVEL_STYLES as style, k}
                      {@const f = levelFigures[k]!}
                      {#if f.shown.length || f.off || f.cut}
                        {@const colour = `color-mix(in srgb, var(--map-highlight) ${Math.round(100 - 100 * style.mute)}%, var(--bg))`}
                        <li>
                          <svg class="level-key" width="46" height="26" viewBox="0 0 46 26" aria-hidden="true">
                            <line
                              x1="2"
                              x2="30"
                              y1="13"
                              y2="13"
                              style={`stroke:${colour}`}
                              stroke-width={style.width}
                              stroke-dasharray={style.dash ? "5 3" : undefined}
                            />
                            <circle
                              cx="36"
                              cy="13"
                              r={style.ring / 2 - 1.5}
                              fill="none"
                              style={`stroke:${colour}`}
                              stroke-width="2"
                            />
                          </svg>
                          <span
                            >{style.label}: {plural(f.shown.length, "asset")}{f.off
                              ? `, ${f.off.toLocaleString()} not on this map`
                              : ""}{f.cut
                              ? `, ${f.cut.toLocaleString()} more not shown (a level shows its ${LEVEL_CAP} most joined assets)`
                              : ""}</span
                          >
                        </li>{/if}
                    {/each}
                  </ul>{/if}
                <ul class="rows">
                  {#each pickedJoins.slice(0, shown[`links:${i}`] ?? 12) as j}<li>
                      <button class="btn-link" onclick={() => pick(j.i)} title={o.ref[j.i]}
                        >{@render name(o.ref[j.i]!)}</button
                      ><span class="count">{j.what}</span>
                    </li>{/each}
                </ul>
                {@render more(`links:${i}`, pickedJoins.length, 12, "link")}
              </section>{/if}
          {:else}
            <header class="side-head">
              <div>
                <h2>{part?.name ?? finding?.label ?? "All assets"}</h2>
                <p class="muted">
                  {#if part}{part.group ? `Group by ${groupWord}` : part.type ? `Tag in ${part.type}` : "Asset type"} · {plural(
                      facts.count,
                      "asset",
                    )}
                  {:else if finding}{finding.pairs
                      ? plural(finding.pairs.length, "pair")
                      : plural(finding.assets.length, "asset")}
                  {:else}{plural(bundleScope.length, "asset")} in {plural(groups.length, "group")}{/if}
                </p>
                {#if !part && finding?.hint}<p class="muted">{finding.hint}</p>{/if}
              </div>
              {#if part}<button class="btn-quiet close" onclick={() => choose(selected)} aria-label="Close"
                  ><Icon name="close" /></button
                >{/if}
            </header>
            {#if finding}<section>
                {#if part}<h3>{finding.label}</h3>{/if}
                {#if finding.pairs}{@render pairList(finding.pairs, `${view}:${selected}:${finding.id}`)}
                {:else}{@render assetList(finding.assets, finding.note, 8, `${view}:${selected}:${finding.id}`)}{/if}
              </section>
            {:else if part}<section>
                <h3>Assets</h3>
                {@render assetList(
                  [...members].sort((a, b) => (size ? size.values[b]! - size.values[a]! : 0) || a - b),
                  (i) => (!size?.values[i] ? "" : plural(size.values[i]!, view === "contents" ? "link" : "read")),
                  14,
                  `${view}:${selected}`,
                )}
              </section>{/if}
            {#if selected && joined.length}<section>
                <h3>Linked {selected.startsWith("g:") ? "groups" : "types and tags"}</h3>
                <ul class="rows">
                  {#each joined.slice(0, 8) as r}<li>
                      <button class="btn-link" onclick={() => choose(r.key)}>{nameOf(r.key)}</button>
                      <span class="count"
                        >{[
                          r.links ? plural(r.links, "link") : "",
                          r.duplicates ? plural(r.duplicates, "near-identical pair") : "",
                        ]
                          .filter(Boolean)
                          .join(", ")}</span
                      >
                    </li>{/each}
                </ul>
              </section>{/if}
            {#if points && !part && groups.length}<section>
                <h3>{finding ? "By group" : `Groups by ${groupWord}`}</h3>
                <ul class="rows">
                  {#each [...groups]
                    .filter((g) => !finding || perGroup.get(g.key))
                    .sort((a, b) => (finding ? perGroup.get(b.key)! - perGroup.get(a.key)! : 0)) as g (g.key)}<li>
                      <button class="btn-link" onclick={() => choose(g.key)}>{g.label}</button><span class="count"
                        >{finding
                          ? `${perGroup.get(g.key)!.toLocaleString()} of ${g.members.length.toLocaleString()}`
                          : g.members.length.toLocaleString()}</span
                      >
                    </li>{/each}
                </ul>
              </section>{/if}
          {/if}
        </aside>{/if}
    </div>
    {#if caveat}<p class="caveat muted small" role="status">
        {caveat.text}
        {#if caveat.href}<a href={appHref(caveat.href)}>{caveat.action}</a>{/if}
      </p>{/if}
  {/if}
</div>

<style>
  .map-page {
    /* The map takes all the window has left under the header and the row of controls, and over the version line. */
    --stage-size: max(360px, calc(100dvh - var(--frame-h) - var(--control-height-small) - 6.125rem));
  }
  .map-page:has(.caveat) {
    --stage-size: max(360px, calc(100dvh - var(--frame-h) - var(--control-height-small) - 7.875rem));
  }
  .map-tools {
    gap: var(--space-2);
    margin-block-end: var(--space-3);
  }
  .map-tools select {
    flex: 0 1 auto;
    min-inline-size: 6rem;
    max-inline-size: 12rem;
    padding-inline-start: var(--space-2);
    text-overflow: ellipsis;
  }
  .map-filter {
    position: relative;
    flex: 1 1 7rem;
    max-inline-size: 14rem;
  }
  .map-filter input {
    inline-size: 100%;
    padding-inline: var(--space-2);
  }
  .map-filter:has([role="status"]) input {
    padding-inline-end: calc(2 * var(--space-7));
  }
  .map-filter input::-webkit-search-cancel-button {
    display: none;
  }
  .map-filter [role="status"] {
    position: absolute;
    inset-block-start: 50%;
    inset-inline-end: var(--space-2);
    translate: 0 -50%;
    background: var(--surface);
    pointer-events: none;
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
  .map-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 20rem;
    gap: var(--space-3);
    align-items: start;
  }
  .map-body.alone {
    grid-template-columns: minmax(0, 1fr);
  }
  /* The map stays in view while a long list beside it is scrolled with the page: one scroller, not two. */
  .map-stage {
    position: sticky;
    inset-block-start: calc(var(--top-inset) + var(--space-2));
    display: flex;
    flex-direction: column;
    min-block-size: calc(var(--stage-size) + 2px);
    min-inline-size: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }
  .tags {
    display: grid;
    flex: 1;
    align-items: center;
    padding: var(--space-3);
  }
  .tags ~ .colour-key {
    padding: var(--space-2) var(--space-3);
    border-block-start: 1px solid var(--border);
    color: var(--muted);
    font-size: var(--text-s);
  }
  .caveat {
    margin: var(--space-2) 0 0;
  }
  /* What the view's question finds, each with how many: any number can be ticked, and the row stays one line. */
  .show {
    position: relative;
    border: 0;
    background: none;
    flex: 0 1 auto;
    min-inline-size: 7rem;
    max-inline-size: 16rem;
    font-size: var(--text-s);
  }
  .show summary {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    min-block-size: var(--control-height);
    margin: 0;
    padding: 0 var(--space-2);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-small);
    background: var(--surface);
    color: var(--text);
    font-weight: normal;
    cursor: pointer;
    list-style: none;
    & > :global(svg) {
      color: var(--muted);
    }
  }
  .show summary::before {
    display: none;
  }
  .shown {
    flex: 1;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .show-menu {
    position: absolute;
    inset-block-start: calc(100% + var(--space-1));
    inset-inline-start: 0;
    z-index: 5;
    display: grid;
    margin: 0;
    min-inline-size: 15rem;
    padding: var(--space-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-small);
    background: var(--surface);
    box-shadow: var(--shadow-float);
  }
  .show-menu p {
    margin: var(--space-1) var(--space-2);
  }
  .show-menu label {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    min-block-size: var(--control-height);
    padding: 0 var(--space-2);
    white-space: nowrap;
    cursor: pointer;
  }
  .show-menu input {
    margin: 0;
  }
  .show-menu label.none {
    color: var(--muted);
    cursor: default;
  }
  .show-menu .count {
    padding-inline-start: var(--space-4);
  }
  .show-menu button {
    justify-self: stretch;
    justify-content: start;
    margin-block-start: var(--space-1);
    padding-inline: var(--space-2);
    text-align: start;
    border-block-start: 1px solid var(--border);
    border-radius: 0;
  }
  .colour-key {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-4);
  }
  .colour-key li {
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }
  .swatch {
    flex: none;
    inline-size: 10px;
    block-size: 10px;
    border-radius: var(--radius-xs);
  }
  .swatch.round {
    border-radius: 50%;
  }
  .levels {
    display: grid;
    margin-block-end: var(--space-2);
  }
  .levels li {
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }
  .level-key {
    flex: none;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  /* The panel beside the map: as tall as the map at most, and it scrolls inside that. */
  .map-side {
    min-inline-size: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    font-size: var(--text-s);
  }
  .map-side section {
    margin: 0;
    padding: var(--space-3);
    border-block-start: 1px solid var(--border);
  }
  .side-head {
    display: flex;
    gap: var(--space-2);
    align-items: start;
    padding: var(--space-3);
  }
  .side-head div {
    flex: 1;
    min-inline-size: 0;
  }
  .side-head h2 {
    margin: 0;
    font-size: var(--text-m);
    font-weight: var(--weight-strong);
    overflow-wrap: anywhere;
  }
  .side-head p {
    margin: 0;
  }
  .close {
    flex: none;
    inline-size: var(--control-height-small);
    min-block-size: var(--control-height-small);
    padding: 0;
  }
  h3 {
    margin: 0 0 var(--space-1);
    font-size: var(--text-s);
    font-weight: var(--weight-strong);
  }
  .figures {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--space-1) var(--space-3);
    margin: 0;
  }
  .figures dt {
    color: var(--muted);
  }
  .figures dd {
    margin: 0;
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  .count {
    flex: none;
    margin-inline-start: auto;
    color: var(--muted);
    font-size: var(--text-s);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* A row is a name of up to two lines, the whole of it in its tooltip, then what there is to say of it. */
  .rows li {
    display: flex;
    gap: var(--space-3);
    align-items: baseline;
    padding-block: var(--space-1);
  }
  .rows li > :first-child,
  .pairs li > a {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    min-inline-size: 0;
    overflow: hidden;
    overflow-wrap: anywhere;
    text-align: start;
    text-decoration: none;
    white-space: normal;
  }
  .rows li > :first-child:hover,
  .pairs li > a:hover {
    text-decoration: underline;
  }
  .pairs li {
    padding-block: var(--space-2);
  }
  .pairs li + li {
    border-block-start: 1px solid var(--border);
  }
  .pair-foot {
    display: flex;
    gap: var(--space-3);
  }
  .pair-foot .count {
    margin: 0;
  }
  .map-side :global(.more) {
    padding-block: var(--space-2) 0;
  }
  @media (width >= 48rem) {
    .map-side {
      --control-height: var(--control-height-small);
    }
  }
  .actions {
    margin-block-end: var(--space-3);
  }
  /* What is wrong with the chosen asset, each with what to do about it. */
  .wrong {
    display: grid;
    gap: var(--space-2);
    margin: 0 0 var(--space-3);
    padding: var(--space-2) var(--space-3);
    background: var(--warn-bg);
    border-radius: var(--radius-small);
  }
  /* A long name inside a sentence wraps with it, instead of running out of the box on one line. */
  .wrong :is(button, a) {
    display: inline;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .near {
    margin-block-start: var(--space-3);
    padding-inline-start: var(--space-3);
    border-inline-start: 2px solid var(--accent);
  }
  /* The map needs about 1,000 px to be read at full size; below that the figures go under it. */
  @media (width < 64rem) {
    .map-body {
      grid-template-columns: minmax(0, 1fr);
    }
    .map-stage {
      position: static;
    }
  }
  /* A phone has the same types and tags as buttons, then what is chosen as a list. */
  @media (width < 80rem) {
    .show {
      max-inline-size: 9rem;
    }
  }
  @media (width < 48rem) {
    .map-tools {
      --control-height: 44px;
      & > :global(.segmented) {
        flex: 1 0 100%;
        & > :global(button) {
          flex: 1;
          min-block-size: 42px;
        }
      }
      & > * {
        flex: 1 1 8rem;
        max-inline-size: none;
        font-size: var(--text-m);
      }
    }
    .show-menu {
      inset-inline: auto 0;
      max-inline-size: calc(100vw - 2 * var(--space-4));
    }
    .types section {
      margin: 0;
      padding-block: var(--space-2) var(--space-3);
      border-block-start: 1px solid var(--border);
    }
    .type {
      display: flex;
      inline-size: 100%;
      justify-content: start;
      padding-inline: 0;
      color: var(--text);
      font-weight: var(--weight-medium);
    }
    .types ul {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
    }
    .types li button {
      padding-inline: var(--space-3);
      font-weight: normal;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .types li .count {
      margin: 0;
    }
    .rows li {
      align-items: center;
      min-block-size: 44px;
    }
    .close {
      inline-size: 44px;
      min-block-size: 44px;
    }
  }
</style>
