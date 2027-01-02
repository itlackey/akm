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
  // question has its own filters, each with how many assets it finds: what is ticked narrows the mind map to those
  // assets, or lights them among the points, and lists exactly those beside the map with the figure that decides each.
  // Choosing a group scopes the filters to it; choosing an asset shows what is wrong with it, what it is joined to and
  // the content closest to it in meaning. All of that is in the address, so a reload, a shared link and Back return to
  // the same map. Where there is no room for the mind map, the same types and tags are a list.
  import { onDestroy, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { navigating, type ReadonlyURLSearchParams } from "$app/state";
  import { type Answer, ask } from "./answers.svelte";
  import { appHref, type StateResult } from "./client";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Segmented from "./ui/Segmented.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";
  import Unread from "./ui/Unread.svelte";
  import { plural } from "./format";
  import { FAMILIES } from "./graph-model";
  import {
    DAY,
    firstProblem,
    clusterPlace,
    GROUPINGS,
    type Grouping,
    regroup,
    groupFacts,
    drawingRoom,
    groupJoins,
    groupsOf,
    mindMap,
    OUTDATED_LINKS,
    type Pair,
    overviewOf,
    PANEL_BESIDE,
    PROBLEMS,
    relations,
    tally,
    unplaced,
    type View,
    VIEWS,
  } from "./library-overview";
  import { joinsOf, LEVEL_CAP, LEVEL_STYLES, reach } from "./link-levels";
  import MindMap, { type Segment } from "./MindMap.svelte";
  import { explain } from "./messages";
  import { navigate, openAsset } from "./navigation";
  import SimilarityMap from "./SimilarityMap.svelte";
  import { semanticGap } from "./settings-presenter";
  import { workspace } from "./state/workspace.svelte";
  import { steady } from "./steady";

  /**
   * The map's address. `view` is the question, `bundle` whose assets, `drawing` and `by` how they are drawn and gathered,
   * `show` the filters, `in` the chosen type, tag or group, `asset` the chosen asset and `q` what is typed. What is not
   * there is at its default. `select=<ref>` opens the map at an asset: the asset itself, or on Tags the tag it is under.
   */
  let { graph, query }: { graph: Answer<StateResult<"/graph">>; query: ReadonlyURLSearchParams } = $props();

  /** The library as akm last answered it. It is read again behind the page: what is drawn and chosen stays, and what has
   * not changed is not made again. */
  const o = $derived(graph.current?.available ? overviewOf(graph.current) : null);
  const phone = new MediaQuery("width < 48rem");

  /** Go to the same map with `changes`. Each is a step Back undoes, but for typing and stepping, which `replace`. */
  function set(changes: Record<string, string | null>, replace = false) {
    clearTimeout(typing);
    written = filter.trim();
    const next = new URLSearchParams(query.toString());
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
  /** What was typed goes into the address after a pause, but not in the way of another page opening. */
  function typed() {
    clearTimeout(typing);
    typing = setTimeout(() => !navigating.to && set({}, true), 300);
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
  const place = $derived.by(steady(() => (og ? clusterPlace(og, flat ? 2 : 3) : new Float32Array(0))));
  /** The asset the address asks the map to open at, by its place in the index; -1 when there is none. */
  const wanted = $derived(query.get("select") ?? "");
  const wantedAt = $derived(o && wanted ? o.ref.indexOf(wanted) : -1);
  /** The asset chosen, or -1: on the points, or on a phone from an address that names one. */
  const picked = $derived.by(() => {
    const ref = query.get("asset") ?? (points ? wanted : "");
    return o && ref && (points || phone.current) ? o.ref.indexOf(ref) : -1;
  });
  /** The asset whose closest content is open, and what was found. */
  let near = $state.raw<{ ref: string; found: Answer<StateResult<"/asset/related">> } | null>(null);

  const compare = (a: string, b: string) =>
    `/library/search?${new URLSearchParams([
      ["compare", a],
      ["compare", b],
      ["returnTo", `/library/map?${query}`],
    ])}`;

  /** The assets in the bundle chosen, or in all of them. */
  const bundleScope = $derived(o ? o.ref.map((_, i) => i).filter((i) => bundle < 0 || o!.bundle[i] === bundle) : []);
  const words = $derived(filter.toLowerCase().split(/\s+/).filter(Boolean));
  /** The assets of the bundle whose title, name or tags hold every word typed. */
  const found = $derived(
    o && words.length
      ? bundleScope.filter((i) => {
          const text =
            `${o!.title[i]} ${o!.ref[i]} ${(o!.tags[i] ?? []).map((t) => o!.tagNames[t]).join(" ")}`.toLowerCase();
          return words.every((w) => text.includes(w));
        })
      : bundleScope,
  );
  /** The same as a set, or null when nothing is typed. */
  const matching = $derived(o && words.length ? new Set(found) : null);
  /** The assets in scope: those of the bundle that match what is typed. */
  const scope = $derived(matching ? bundleScope.filter((i) => matching.has(i)) : bundleScope);
  const top = (list: readonly number[], by: (i: number) => number) =>
    list.filter((i) => by(i) > 0).sort((a, b) => by(b) - by(a) || a - b);
  const readsOf = (members: readonly number[]) => members.reduce((sum, i) => sum + o!.shows[i]!, 0);
  /** What the filters find in the whole of what is on the map, whatever is chosen on it; null with no filter. */
  const all = $derived(findIn(scope));
  // Without a filter each view draws the tags its question is about: the largest, or in Use the most read.
  const branches = $derived(
    o ? mindMap(o, 44, all?.assets ?? scope, view === "use" && !all && o.useKnown ? readsOf : undefined) : [],
  );
  /** The groups the points are gathered in, named by their tags (by meaning) or by the property's value. */
  const groups = $derived.by(
    steady(() =>
      og ? groupsOf(og, bundleScope).map((g) => (regrouped!.names ? { ...g, label: regrouped!.names[g.id]! } : g)) : [],
    ),
  );
  /** A key on the map taken apart: a type (`f2`), a tag under one (`f2:deploy`) or a group of points (`g:4`). */
  function partOf(key: string) {
    const [, kind, id, tag = ""] = key.match(/^([fg]):?(\d+)(?::(.+))?$/) ?? [];
    if (!kind) return null;
    const family = FAMILIES[Number(id)]?.label ?? "";
    return kind === "g"
      ? { name: groups.find((g) => g.key === key)?.label ?? "", type: "", group: true, id: Number(id) }
      : { name: tag || family, type: tag && family, group: false, id: Number(id) };
  }
  /** The assets of `pool` under a key, whether or not the drawing has it now. */
  function within(key: string, pool: readonly number[]): number[] {
    const p = partOf(key);
    if (!p) return [];
    const tag = p.type ? o!.tagNames.indexOf(p.name) : -1;
    return pool.filter((i) =>
      p.group ? og!.group[i] === p.id : o!.family[i] === p.id && (!p.type || (o!.tags[i] ?? []).includes(tag)),
    );
  }
  /** The type, tag or group chosen, as far as this drawing has it. */
  const selected = $derived.by(() => {
    const key = query.get("in") ?? "";
    if (o && key.startsWith("g:") === points && within(key, bundleScope).length) return key;
    if (points || wantedAt < 0) return "";
    const b = branches.find((x) => x.members.includes(wantedAt));
    return b?.leaves.find((l) => l.members.includes(wantedAt))?.key ?? b?.key ?? "";
  });

  /** What a type's or tag's label says and its bar is as long as: its reads in Use, else its assets; of what a filter
   * finds, its assets. */
  const byReads = $derived(view === "use" && !all && !!o?.useKnown);
  const measure = (members: readonly number[]) => (byReads ? readsOf(members) : members.length);
  function figure(members: readonly number[]): string {
    const n = measure(members);
    if (byReads) return n ? plural(n, "read") : "No reads";
    return all ? plural(n, "asset") : n.toLocaleString();
  }
  /** The bar under a tag, in its type's colour; in Problems split by what is wrong, each asset by the worst. */
  function bar(members: number[]): Segment[] {
    if (view !== "problems") return [{ n: measure(members), token: `--map-${o!.family[members[0] ?? 0]! + 1}` }];
    const p = tally(
      members,
      (i) => firstProblem(o!, i),
      PROBLEMS.map((x) => x.id),
    );
    return PROBLEMS.map((x) => ({ n: p[x.id], token: x.token }));
  }
  const longest = $derived(Math.max(1, ...branches.flatMap((b) => b.leaves.map((l) => measure(l.members)))));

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
  /** The assets read in the window, the most read first: what Use lists before anything is chosen. */
  const readIn = $derived(byReads ? top(scope, (i) => o!.shows[i]!) : []);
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
  const part = $derived(selected ? partOf(selected) : null);
  const members = $derived(selected ? within(selected, scope) : scope);
  const facts = $derived(o ? groupFacts(o, members) : null);
  // Problems draws only what makes a problem: replacement and contradiction links, and near-duplicates.
  const joined = $derived(
    !o || !selected
      ? []
      : selected.startsWith("g:")
        ? groupJoins(og!, Number(selected.slice(2)), view === "problems" ? OUTDATED_LINKS : null)
        : relations(
            o,
            // Every asset of what is drawn counts, not only those a filter finds.
            branches.map((b) => ({
              ...b,
              members: within(b.key, scope),
              leaves: b.leaves.map((l) => ({ ...l, members: within(l.key, scope) })),
            })),
            selected,
            view === "problems" ? OUTDATED_LINKS : null,
          ),
  );
  /** The usage window in words: "the last 90 days". */
  const windowText = $derived(`the last ${o?.useDays ?? 0} days`);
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
  /** The feedback given on an asset: "2 Not right, 1 Helpful", without a zero. */
  const feedbackOf = (i: number) =>
    [o!.negative[i] ? `${o!.negative[i]} Not right` : "", o!.positive[i] ? `${o!.positive[i]} Helpful` : ""]
      .filter(Boolean)
      .join(", ");
  /** The view's filters over `pool`: the bundle, or the group chosen. */
  function findingsOf(pool: readonly number[]): Finding[] {
    if (!o) return [];
    const f = groupFacts(o, pool);
    const readsOf = (i: number) => (o!.shows[i] ? plural(o!.shows[i]!, "read") : "");
    const mostReadFirst = (list: readonly number[]) => [...list].sort((a, b) => o!.shows[b]! - o!.shows[a]! || a - b);
    const readFirst = o.useKnown ? "Most read first. " : "";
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
                label: "Read, marked Not right",
                hint: "Most read first. Open one to fix what readers found wrong.",
                assets: top(f.disliked, (i) => o!.shows[i]!),
                note: feedbackOf,
              },
            ]
          : []),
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
                label: "Marked Not right",
                hint: `Marked Not right more often than Helpful${o.useKnown ? ", most read first" : ""}. Open one to fix it.`,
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
        hint: readFirst.trim(),
        assets: mostReadFirst(pool.filter((i) => o!.family[i] === k)),
        note: readsOf,
      })).filter((x) => x.assets.length),
      {
        id: "unlinked",
        label: "Not linked to anything",
        hint: `${readFirst}Open one to link it to what it belongs with.`,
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
  /** The filters ticked. */
  const chosenIds = $derived((query.get("show") ?? "").split(",").filter(Boolean));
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
  /** What the filters ticked find in `pool`. With none, Problems shows every asset that has one, for there is nothing
   * else to say of the rest; the other questions show every asset. */
  function findIn(pool: readonly number[]): Finding | null {
    if (!o) return null;
    const found = combine(findingsOf(pool), chosenIds);
    if (found || view !== "problems") return found;
    const worst = (i: number) => PROBLEMS.findIndex((p) => p.id === firstProblem(o!, i));
    return {
      id: "all",
      label: "All problems",
      hint: "Open one to fix it.",
      assets: pool
        .filter((i) => o!.problems[i]!.length)
        .sort((a, b) => worst(a) - worst(b) || o!.shows[b]! - o!.shows[a]! || a - b),
      note: (i) =>
        o!.problems[i]!.includes("outdated")
          ? outdatedNote(i)
          : o!.problems[i]!.includes("negative")
            ? feedbackOf(i)
            : `${Math.round(pairsOf(i)[0]!.cosine * 100)}% alike`,
    };
  }
  const finding = $derived(selected ? findIn(members) : all);
  /** What the map shows, in a few words. */
  const showing = $derived(chosenIds.length > 1 && all ? `${chosenIds.length} selected` : (all?.label ?? "All assets"));
  const show = (ids: string[]) => set({ show: ids.length ? ids.join(",") : null });
  let showMenu = $state<HTMLDetailsElement>();
  /** How many of what the filter finds each group holds, over the whole bundle: where to start. */
  const perGroup = $derived.by(() => {
    const found = new Set(all?.assets ?? []);
    return new Map(groups.map((g) => [g.key, g.members.filter((i) => found.has(i)).length]));
  });
  /** The figure after a group's name on the map: how many of its assets the filter finds, its reads in Use, or its size. */
  const groupFigure = (g: { key: string; members: readonly number[] }) =>
    !all ? figure(g.members) : perGroup.get(g.key) ? `${perGroup.get(g.key)} of ${g.members.length}` : "";
  /** Assets in the bundle that are not points on the 3D map: akm's stored layout has no group for them. */
  const offMap = $derived(og ? unplaced(og, bundleScope) : 0);
  const scopeName = $derived(bundle < 0 ? "All bundles" : (o?.bundles[bundle] ?? ""));
  /** Whether there is anything to say beside the map. */
  const beside = $derived(picked >= 0 || !!part || !!finding || byReads || (points && groups.length > 0));
  /** Whether something is chosen, so a phone shows it in the place of the types and tags. */
  const narrowed = $derived(picked >= 0 || !!part || (!!all && all.id !== "all"));
  const nameOf = (key: string) => {
    const p = partOf(key);
    if (!p) return key;
    return p.group || p.type ? (p.type ? `${p.name} · ${p.type}` : p.name) : `${p.name}, under no tag on the map`;
  };

  const similar = (ref: string) =>
    (near = near?.ref === ref ? null : { ref, found: ask("/asset/related", { ref, scope: "all" }) });

  // ---- The 3D map ----
  /** Contents colours a point by its type, Use by its use, Problems by its problem. */
  const colourOf = (i: number) => {
    if (view === "use" && o!.useKnown) return o!.useClasses.find((u) => u.id === o!.use[i])?.token ?? "--border";
    if (view === "problems") return PROBLEMS.find((p) => p.id === firstProblem(o!, i))?.token ?? "--border";
    return `--map-${o!.family[i]! + 1}`;
  };
  /** Whether each group is of one colour, so its name on the map says what the colour is and no key has to. */
  const named = $derived(groupBy === (view === "use" ? "use" : view === "problems" ? "problem" : "type"));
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
          : (partOf(`g:${og!.group[i]}`)?.name ?? "");
    const bySize = view !== "contents" ? reads(i) : o!.degree[i] ? plural(o!.degree[i]!, "link") : "";
    return [...new Set([colour, bySize])].filter(Boolean).join(", ");
  }

  const question = $derived(VIEWS.find((v) => v.id === view)!.question);
  /** What the picture leaves out or cannot tell, and where that is changed: one line under it. */
  const caveat = $derived.by((): { text: string; href?: string; action?: string } | null => {
    if (!o) return null;
    if (view === "use" && !o.useKnown) return { text: "akm has no record of reads yet, so use is not known." };
    if (view === "problems" && !o.duplicatesKnown)
      return semanticGap("Finding near-identical assets", workspace.semantic);
    if (points && !o.groupCount) return semanticGap("Grouping by meaning", workspace.semantic);
    if (points && offMap)
      return {
        text: `${plural(offMap, "asset is", "assets are")} not shown: the index does not hold ${offMap === 1 ? "its" : "their"} meaning yet.`,
        href: "/settings/bundles",
        action: "Refresh the index",
      };
    return null;
  });
  /** The room the mind map has beside the open panel, in pixels: it does not change with what is chosen. */
  let width = $state(0);
  const room = $derived(phone.current ? 0 : drawingRoom(width));
  const mapLabel = $derived(
    o
      ? `${question} ${showing} in ${scopeName}, ${plural((all?.assets ?? scope).length, "asset")}: asset types and the tags their assets carry most. Choosing one draws what it is linked to and lists its assets.`
      : "",
  );
</script>

{#snippet more(id: string, total: number, limit: number, one = "asset")}
  {#if total > limit}<ShowMore bind:shown={() => shown[id] ?? limit, (n) => (shown[id] = n)} {total} {one} />{/if}
{/snippet}

{#snippet asset(i: number, choice?: () => void)}{#if choice}<button
      class="btn-link name"
      onclick={choice}
      title={o!.ref[i]}
    >
      {o!.title[i]}
    </button>{:else}<a class="name" href={openAsset(o!.ref[i]!)} title={o!.ref[i]}>{o!.title[i]}</a>{/if}<span
    class="kind"
  >
    {o!.kind[i]}
  </span>{/snippet}

{#snippet assetList(list: number[], note: (i: number) => string, limit: number, id: string)}
  <ul class="rows assets">
    {#each list.slice(0, shown[id] ?? limit) as i (i)}<li>
        {@render asset(i)}{#if note(i)}<span class="count">{note(i)}</span>{/if}
      </li>{:else}<li class="muted">None</li>{/each}
  </ul>
  {@render more(id, list.length, limit)}
{/snippet}

{#snippet colourKey(rest: string)}
  {#if view !== "contents"}<ul class="colour-key">
      {#if view === "use"}{#each o?.useClasses ?? [] as u}<li>
            <span class="swatch" style={`background:var(${u.token})`}></span>{u.label}
          </li>{/each}
      {:else}{#each PROBLEMS as p}<li>
            <span class="swatch" style={`background:var(${p.token})`}></span>{p.label}
          </li>{/each}
        {#if rest}<li><span class="swatch" style={`background:var(${rest})`}></span>No problem recorded</li>{/if}{/if}
    </ul>{/if}
{/snippet}

{#snippet key()}
  {#if view === "contents"}<ul class="colour-key">
      {#each FAMILIES as family, k}{#if bundleScope.some((i) => o!.family[i] === k)}<li>
            <span class="swatch round" style={`background:var(--map-${k + 1})`}></span>{family.label}
          </li>{/if}{/each}
    </ul>{:else}{@render colourKey("--border")}{/if}
{/snippet}

{#snippet pairList(list: Pair[], id: string)}
  <ul class="pairs">
    {#each list.slice(0, shown[id] ?? 8) as d (`${d.a} ${d.b}`)}<li>
        {@render asset(d.a)}
        {@render asset(d.b)}
        <span class="pair-foot">
          <span class="count">{Math.round(d.cosine * 100)}% alike</span><a
            href={appHref(compare(o!.ref[d.a]!, o!.ref[d.b]!))}
          >
            Compare
          </a>
        </span>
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
  {#if graph.error && graph.current}<ErrorBlock
      title="The map could not load"
      error={graph.error}
      retry={() => graph.refresh()}
    />{/if}
  {#if !graph.current}<Unread answer={graph} title="The map could not load" label="Loading the map…" rows={8} />
  {:else if !graph.current.available}<p class="notice" role="status">{graph.current.note}</p>
  {:else if o}
    <!-- What is asked and of which assets, then how it is drawn: one row, every control the same height. -->
    <div class="toolbar map-tools">
      <Segmented
        label="Question"
        options={VIEWS.map((v) => ({ value: v.id, label: v.label, title: v.question }))}
        bind:value={() => view, (v) => set({ view: v === "contents" ? null : v, show: null })}
      />
      {#if o.bundles.length > 1}<select
          class="bundle-pick"
          aria-label="Bundle"
          bind:value={() => bundle, (b) => set({ bundle: o!.bundles[b] ?? null, in: null, asset: null })}
        >
          <option value={-1}>All bundles</option>{#each o.bundles as name, b}<option value={b}>{name}</option>{/each}
        </select>{/if}
      <details class="show" bind:this={showMenu}>
        <summary title={finding?.label ?? showing} aria-haspopup="true">
          <span class="sr-only">Show:</span>
          <span class="shown">
            {finding ? `${showing} (${(finding.pairs ?? finding.assets).length.toLocaleString()})` : showing}
          </span><Icon name="chevron-down" />
        </summary>
        <div class="show-menu" role="group" aria-label="Show on the map">
          {#if part}<p class="muted small">In {part.name}</p>{/if}
          {#each findings as f (f.id)}<label class={{ none: !f.assets.length }}>
              <input
                type="checkbox"
                checked={chosenIds.includes(f.id)}
                disabled={!f.assets.length}
                onchange={() =>
                  show(chosenIds.includes(f.id) ? chosenIds.filter((x) => x !== f.id) : [...chosenIds, f.id])}
              />{f.label}<span class="count">{(f.pairs ?? f.assets).length.toLocaleString()}</span>
            </label>{/each}
          <button class="btn-quiet" disabled={!chosenIds.length} onclick={() => show([])}>
            Show all {view === "problems" ? "problems" : "assets"}
          </button>
        </div>
      </details>
      <label class="map-filter">
        <span class="sr-only">Filter</span><input
          type="search"
          bind:value={filter}
          oninput={typed}
          placeholder="Find assets"
          title="Find by name or tag"
          autocomplete="off"
        />{#if matching}<span class="muted small num" role="status">
            {matching.size.toLocaleString()} of {bundleScope.length.toLocaleString()}<span class="sr-only">
              {" "}assets
            </span>
          </span>{/if}
      </label>
      {#if !phone.current}<div class="toolbar how">
          {#if points}<select
              aria-label="Group by"
              title="What the points are gathered by"
              bind:value={() => groupBy, (by) => set({ by, in: null, asset: null })}
            >
              {#each groupings as g}<option value={g.id} disabled={g.off}>By {g.label.toLowerCase()}</option>{/each}
            </select>{/if}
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
            onclick={() => (panel.open = !panel.open)}
          >
            <Icon name="panel-right" />
          </button>
        </div>{/if}
    </div>
  {/if}
  {#if o && facts}
    {#if wanted && wantedAt < 0}<p class="notice" role="status">No asset “{wanted}” is in the library.</p>{/if}
    {#if points}<p class="sr-only" role="status">
        {picked >= 0 && levelFigures
          ? `Selected ${o.title[picked]}. ${levelFigures.map((l, k) => `${LEVEL_STYLES[k]!.label}: ${plural(l.shown.length, "asset")}`).join(". ")}.`
          : ""}
      </p>{/if}
    {#if !bundleScope.length}<p class="notice" role="status">No assets in {scopeName}.</p>{/if}
    {#snippet tags()}{#if branches.length}<MindMap
          {room}
          {branches}
          rootLabel={scopeName}
          rootFigure={figure(all?.assets ?? scope)}
          {figure}
          {bar}
          scale={longest}
          {selected}
          related={joined.slice(0, 12)}
          onSelect={choose}
          label={mapLabel}
        />{:else}<Empty
          text={view === "problems" && !chosenIds.length ? "No problems recorded." : "No assets match."}
        />{/if}
    {/snippet}
    <div
      class={["map-body", { alone: phone.current || !panel.open || !beside, under: width < PANEL_BESIDE }]}
      bind:clientWidth={width}
    >
      {#if phone.current}
        {#if !narrowed}{@render tags()}{/if}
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
                legend={named ? undefined : key}
              />{/if}
          {:else}<div class="tags">{@render tags()}</div>
            {#if byReads}<p class="colour-key">Reads by people and their agents in {windowText}</p>
            {:else if view === "problems"}{@render colourKey("")}{/if}{/if}
        </div>{/if}

      {#if beside && (panel.open || phone.current)}<aside
          class="map-side"
          aria-label="Details"
          aria-live="polite"
          bind:this={side}
        >
          {#if picked >= 0}
            {const i = $derived(picked)}
            <header class="side-head">
              <div>
                <h2 title={o.ref[i]}>{o.title[i]}</h2>
                <p class="muted">{o.kind[i]}</p>
              </div>
              <button class="btn-quiet close" onclick={() => set({ asset: null })} aria-label="Close">
                <Icon name="close" />
              </button>
            </header>
            <section>
              <div class="toolbar actions">
                <a class="btn btn-secondary" href={openAsset(o.ref[i]!)}>Open</a>
                <button
                  class="btn-secondary"
                  aria-expanded={near?.ref === o.ref[i]}
                  onclick={() => similar(o!.ref[i]!)}
                  title="The assets closest to this one in meaning, with their measured similarity"
                >
                  Most similar
                </button>
              </div>
              {#if o.problems[i]!.length}<ul class="wrong">
                  {#if o.problems[i]!.includes("outdated")}<li>
                      <strong>Outdated:</strong>
                      {#each o.outdatedWhy[i]! as x, n}{n ? ", " : ""}{x.why}{#if x.by >= 0}{" by "}<a
                            href={openAsset(o.ref[x.by]!)}
                            title={o.ref[x.by]}
                          >
                            {o.title[x.by]}
                          </a>{/if}{/each}. Open it to archive it or fix the link.
                    </li>{/if}
                  {#if o.problems[i]!.includes("negative")}<li>
                      <strong>Marked Not right</strong>
                      {plural(o.negative[i]!, "time")}. Open it to fix what readers found wrong.
                    </li>{/if}
                  {#each pairsOf(i) as d}{const other = $derived(d.a === i ? d.b : d.a)}
                    <li>
                      <strong>Nearly the same as</strong>
                      <button class="btn-link" onclick={() => pick(other)} title={o.ref[other]}>
                        {o.title[other]}
                      </button>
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
                  {const matches = $derived(near.found.current?.matches.slice(0, 6))}
                  {#if near.found.error}<p class="muted">{explain(near.found.error).message}</p>
                  {:else if !matches}<p class="muted">Finding the most similar assets…</p>{/if}
                  {#if matches?.length === 0}<p class="muted">Nothing similar was found.</p>
                  {:else if matches}<ul class="rows">
                      {#each matches as m (m.ref)}<li>
                          <a class="name" href={openAsset(m.ref)} title={m.ref}>{m.title}</a><span class="count">
                            {Math.round(m.cosine * 100)}% alike
                          </span><a class="compare" href={appHref(compare(o.ref[i]!, m.ref))}>Compare</a>
                        </li>{/each}
                    </ul>{/if}
                </div>{/if}
            </section>
            {#if pickedJoins.length}<section>
                <h3>Linked to</h3>
                {#if points && levelFigures}<ul class="levels">
                    {#each LEVEL_STYLES as style, k}
                      {const f = $derived(levelFigures[k]!)}
                      {#if f.shown.length || f.off || f.cut}
                        {const colour = $derived(
                          `color-mix(in srgb, var(--map-highlight) ${Math.round(100 - 100 * style.mute)}%, var(--bg))`,
                        )}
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
                          <span>
                            {style.label}: {plural(f.shown.length, "asset")}{f.off
                              ? `, ${f.off.toLocaleString()} not on this map`
                              : ""}{f.cut
                              ? `, ${f.cut.toLocaleString()} more not shown (a level shows its ${LEVEL_CAP} most joined assets)`
                              : ""}
                          </span>
                        </li>{/if}
                    {/each}
                  </ul>{/if}
                <ul class="rows assets">
                  {#each pickedJoins.slice(0, shown[`links:${i}`] ?? 12) as j}<li>
                      {@render asset(j.i, () => pick(j.i))}<span class="count">{j.what}</span>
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
                  {:else if byReads}{readIn.length.toLocaleString()} of {plural(scope.length, "asset")} read in {windowText}
                  {:else}{plural(bundleScope.length, "asset")} in {plural(groups.length, "group")}{/if}
                </p>
                {#if !part && (finding?.hint || byReads)}<p class="muted">
                    {finding?.hint || "Most read first. Open one to check that it is still right."}
                  </p>{/if}
              </div>
              {#if part}<button class="btn-quiet close" onclick={() => choose(selected)} aria-label="Close">
                  <Icon name="close" />
                </button>{/if}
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
              </section>
            {:else if byReads}<section>
                {@render assetList(readIn, (i) => plural(o!.shows[i]!, "read"), 8, "read")}
              </section>{/if}
            {#if selected && joined.length}<section>
                <h3>Linked {selected.startsWith("g:") ? "groups" : "types and tags"}</h3>
                <ul class="rows">
                  {#each joined.slice(0, 8) as r}<li>
                      <button class="btn-link" onclick={() => choose(r.key)}>{nameOf(r.key)}</button>
                      <span class="count">
                        {[
                          r.links ? plural(r.links, "link") : "",
                          r.duplicates ? plural(r.duplicates, "near-identical pair") : "",
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                    </li>{/each}
                </ul>
              </section>{/if}
            {#if points && !part && groups.length}<section>
                <h3>{finding ? "By group" : `Groups by ${groupWord}`}</h3>
                <ul class="rows">
                  {#each [...groups]
                    .filter((g) => !finding || perGroup.get(g.key))
                    .sort((a, b) => (finding ? perGroup.get(b.key)! - perGroup.get(a.key)! : 0)) as g (g.key)}<li>
                      {#if named}<span class="swatch round" style={`background:var(${colourOf(g.members[0]!)})`}
                        ></span>{/if}<button class="btn-link name" onclick={() => choose(g.key)}>{g.label}</button><span
                        class="count"
                      >
                        {groupFigure(g)}
                      </span>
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
    /* The map takes all the window has left under the tabs and the row of controls. */
    --stage-size: max(360px, calc(100dvh - var(--frame-h) - var(--control-height-small) - 3.875rem));
  }
  .map-page:has(.caveat) {
    --stage-size: max(360px, calc(100dvh - var(--frame-h) - var(--control-height-small) - 5.625rem));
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
    grid-template-columns: minmax(0, 1fr) 17rem;
    gap: var(--space-3);
    align-items: start;
  }
  .map-body:is(.alone, .under) {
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
  /* The list in the drawing's place is as tall as it is. */
  .map-stage:has(:global(.types)) {
    min-block-size: 0;
  }
  /* It has no bars for a key to explain. */
  .map-stage:has(:global(.types)) ul.colour-key {
    display: none;
  }
  .tags ~ .colour-key {
    margin: 0;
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
  .name {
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
  .name:hover {
    text-decoration: underline;
  }
  /* An asset is its title, then what it is and what there is to say of it on a line under that. */
  .assets li:not(.muted),
  .pairs li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0 var(--space-3);
    & .name {
      grid-column: 1 / -1;
      justify-self: start;
      font-weight: var(--weight-medium);
    }
    & :is(.kind, .count) {
      color: var(--muted);
      font-size: var(--text-xs);
    }
  }
  .pairs li {
    padding-block: var(--space-2);
    & :is(.kind, .pair-foot) {
      grid-column: 1 / -1;
    }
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
  .map-body.under .map-stage {
    position: static;
  }
  @media (width < 80rem) {
    .show {
      max-inline-size: 10rem;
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
