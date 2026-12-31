// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The library as a whole, for three questions: what is in it, what is used, and what is wrong or duplicated. It is
 * drawn as a mind map: the library, its asset types, and under each type the tags its assets carry most. Everything
 * here is the payload of `assets.graph` reshaped; nothing is measured that akm did not record. The page draws it
 * (`LibraryMap.svelte`) and lists the same figures as text beside the picture.
 */

import type { GetResult } from "./client";
import { nameTitle, typeTitle } from "./format.ts";
import { FAMILIES, familyOf } from "./graph-model.ts";

type OverviewPayload = GetResult<"/graph">;

export type View = "contents" | "use" | "problems";
export const VIEWS: Array<{ id: View; label: string; question: string }> = [
  { id: "contents", label: "Contents", question: "What is in the library?" },
  { id: "use", label: "Use", question: "What is used, and what is dead weight?" },
  { id: "problems", label: "Problems", question: "What is wrong or duplicated?" },
];

export const DAY = 86_400_000;

/** Narrower than this, in pixels, a drawing has its panel under it and not beside it, so that it stays a drawing. */
export const PANEL_BESIDE = 1060;
/** The width of the panel beside a drawing, with the gap, and of the drawing's own border and padding, in pixels. */
const PANEL = 284;
const FRAME = 28;
/** The room a drawing has in a page this wide, whether its panel is open or not. A phone lists the tags instead. */
export const drawingRoom = (width: number) => (width < 640 ? 0 : width - FRAME - (width < PANEL_BESIDE ? 0 : PANEL));

export type UseClass = NonNullable<OverviewPayload["nodes"]["useClass"][number]>;
const USE_CLASSES = [
  { id: "recent", token: "--use-2" },
  { id: "earlier", token: "--use-1" },
  { id: "new", token: "--use-0" },
  { id: "unread", token: "--warn" },
] as const;

/** `windowDays` is how far back akm keeps reads, when it reported any. */
function useClasses(policy: OverviewPayload["usePolicy"], windowDays: number | null) {
  const labels: Record<UseClass, string> = {
    recent: policy ? `Read in the last ${policy.recentDays} days` : "Read recently",
    earlier: policy && windowDays ? `Last read ${policy.recentDays + 1} to ${windowDays} days ago` : "Read earlier",
    new: policy ? `Not read, edited in the last ${policy.oldDays} days` : "Not read, edited recently",
    unread: policy ? `Not read, last edited over ${policy.oldDays} days ago` : "Not read, last edited earlier",
  };
  return USE_CLASSES.map((item) => ({ ...item, label: labels[item.id] }));
}

/** What is wrong with an asset, most serious first. */
export type Problem = "outdated" | "negative" | "duplicate";
export const PROBLEMS: Array<{ id: Problem; label: string; token: string }> = [
  { id: "outdated", label: "Superseded, contradicted or deprecated", token: "--map-highlight" },
  { id: "negative", label: "Marked Not right more often than Helpful", token: "--fail" },
  { id: "duplicate", label: "Nearly the same as another asset", token: "--warn" },
];
const OUTDATED_BELIEFS = ["superseded", "contradicted", "deprecated"];
export const OUTDATED_LINKS = ["superseded_by", "contradicted_by"];

export interface Overview {
  count: number;
  ref: string[];
  /** What each asset is called: the title it gives itself, else its name as words. */
  title: string[];
  /** What each asset is, and its bundle: "Knowledge in personal". */
  kind: string[];
  types: string[];
  type: number[];
  family: Uint8Array;
  bundles: string[];
  bundle: number[];
  shows: number[];
  /** How many declared links each asset has, either way. */
  degree: number[];
  /** When each asset was last read in the window (ISO), or null. */
  lastShown: Array<string | null>;
  /** When the overview was built: ages are measured from it. */
  at: number;
  /** When each asset's file was last changed (ISO), or null. */
  modified: Array<string | null>;
  /** Positive and negative feedback each asset has had in the window. */
  positive: number[];
  negative: number[];
  tagNames: string[];
  /** Each asset's tags, as indexes into `tagNames`. */
  tags: number[][];
  use: Array<UseClass | null>;
  useClasses: ReturnType<typeof useClasses>;
  problems: Array<Problem[]>;
  /** For an outdated asset, why: its recorded state ("superseded", "deprecated"), or the asset it says replaced or
   * contradicts it (`by`, else -1). */
  outdatedWhy: Array<Array<{ why: string; by: number }>>;
  /** Each declared link: from asset, to asset, and its kind's name. */
  links: Array<{ from: number; to: number; kind: string }>;
  /** Each asset's group by meaning (-1: no embedding) and the place akm gave it in 3D, three numbers per asset. */
  group: Int32Array;
  place: Float32Array;
  groupCount: number;
  /** Duplicate pairs by asset index, most alike first. */
  duplicates: Array<{ a: number; b: number; cosine: number }>;
  duplicatesTruncated: boolean;
  duplicateThreshold: number;
  /** Whether akm reported the window's use; when not, no asset is classed by use. */
  useKnown: boolean;
  /** Whether akm reported feedback counts; when not, the counts above are zeros, not measurements. */
  feedbackKnown: boolean;
  /** Whether akm stored the layout that holds near-duplicates; when not, `duplicates` is empty, not "none". */
  duplicatesKnown: boolean;
  /** How many days of use akm keeps, or null when it reported none. */
  useDays: number | null;
  note: string;
}

/** What the map can gather assets by: akm's groups by meaning, or one group for each value of a property. */
export const GROUPINGS = [
  { id: "meaning", label: "Meaning" },
  { id: "type", label: "Type" },
  { id: "bundle", label: "Bundle" },
  { id: "edited", label: "Last edited" },
  { id: "use", label: "Use" },
  { id: "problem", label: "Problem" },
] as const;
export type Grouping = (typeof GROUPINGS)[number]["id"];

/** The ages an asset's last edit is sorted into, the newest first. */
const EDITED = [
  { under: 30, label: "Edited in the last 30 days" },
  { under: 182, label: "1 to 6 months ago" },
  { under: 365, label: "6 to 12 months ago" },
  { under: 730, label: "1 to 2 years ago" },
  { under: Infinity, label: "Over 2 years ago" },
];

/**
 * The overview with its assets grouped by a property instead of by meaning, and the name of each group; by meaning
 * it is the overview as it is, its groups named by `groupsOf`. Everything that reads an overview's groups then works
 * on whichever grouping is chosen.
 */
export function regroup(o: Overview, by: Grouping): { o: Overview; names: string[] | null } {
  if (by === "meaning") return { o, names: null };
  const [of, names]: [(i: number) => number, string[]] =
    by === "type"
      ? [(i) => o.family[i]!, FAMILIES.map((f) => f.label)]
      : by === "bundle"
        ? [(i) => o.bundle[i]!, o.bundles]
        : by === "edited"
          ? [
              (i) => {
                const days = o.modified[i] ? (o.at - Date.parse(o.modified[i]!)) / DAY : Number.NaN;
                const k = EDITED.findIndex((e) => days < e.under);
                return Number.isNaN(days) ? EDITED.length : k;
              },
              [...EDITED.map((e) => e.label), "Edit time not known"],
            ]
          : by === "use"
            ? [
                (i) => (o.use[i] ? o.useClasses.findIndex((u) => u.id === o.use[i]) : o.useClasses.length),
                [...o.useClasses.map((u) => u.label), "Use not known"],
              ]
            : [
                (i) => {
                  const first = firstProblem(o, i);
                  return first ? PROBLEMS.findIndex((p) => p.id === first) : PROBLEMS.length;
                },
                [...PROBLEMS.map((p) => p.label), "No problem recorded"],
              ];
  return { o: { ...o, group: Int32Array.from({ length: o.count }, (_, i) => of(i)), groupCount: names.length }, names };
}

/** How far apart, in the map's units, neighbouring assets of a group stand: in the plane about a point's drawn
 * width, in space farther, since there one point stands in front of another. */
export const FLAT_STEP = 5;
const SPACE_STEP = 16;

/**
 * The assets laid out by their groups, in the plane (`dims` 2) or in space (3): each group is a disc, or a ball, of
 * its assets. The clusters do not overlap, stay as near where their assets stand in akm's layout as room allows, and
 * hold their assets a step apart, the ones nearest the group's middle at the cluster's middle. Dropping the depth of
 * akm's places instead would lay the groups that stand behind one another on top of each other. An asset with no
 * group keeps akm's place (flattened, in the plane).
 */
export function clusterPlace(o: Overview, dims: 2 | 3): Float32Array {
  const place = Float32Array.from(o.place);
  if (dims === 2) for (let i = 0; i < o.count; i++) place[i * 3 + 2] = 0;
  const lists = Array.from({ length: o.groupCount }, () => [] as number[]);
  for (let i = 0; i < o.count; i++) if (o.group[i]! >= 0) lists[o.group[i]!]!.push(i);
  const step = dims === 2 ? FLAT_STEP : SPACE_STEP;
  /** A cluster's radius per root of its assets: its points then stand about a step apart. */
  const spread = 0.6 * step;
  const root = (n: number) => (dims === 2 ? Math.sqrt(n) : Math.cbrt(n));
  const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
  const clusters = lists
    .filter((list) => list.length)
    .map((list) => {
      const at = [0, 0, 0];
      for (const i of list) for (let d = 0; d < dims; d++) at[d]! += o.place[i * 3 + d]! / list.length;
      return { at, middle: [...at], r: spread * root(list.length) + step, list };
    });
  // Without places of akm's (an index with no embeddings) every group is in one spot: they start round a spiral.
  if (clusters.every((c) => far(c.at, clusters[0]!.at) === 0))
    clusters.forEach((c, k) => {
      const turn = k * 2.399963;
      c.at = [Math.cos(turn), Math.sin(turn), dims === 2 ? 0 : Math.cos(k * 1.7)].map((d) => d * Math.sqrt(k));
    });
  // Start the clusters where their groups are, spread out to about the room they need, then push apart any that touch.
  const extent = Math.max(1, ...clusters.map((c) => far(c.at, [0, 0, 0])));
  const room = root(clusters.reduce((sum, c) => sum + c.r ** dims, 0) / 0.6);
  for (const c of clusters) for (let d = 0; d < dims; d++) c.at[d]! *= room / extent;
  for (let pass = 0; pass < 300; pass++) {
    let touching = false;
    for (let a = 0; a < clusters.length; a++)
      for (let b = a + 1; b < clusters.length; b++) {
        const A = clusters[a]!;
        const B = clusters[b]!;
        const gap = far(A.at, B.at);
        if (gap >= A.r + B.r) continue;
        touching = true;
        // Two clusters in the same spot part along a direction of their own, so the layout is the same every time.
        const away = gap
          ? [0, 1, 2].map((d) => (B.at[d]! - A.at[d]!) / gap)
          : [Math.cos(a * 2.4 + b), Math.sin(a * 2.4 + b), 0];
        const push = (A.r + B.r - gap) / 2 + 0.01;
        for (let d = 0; d < dims; d++) {
          A.at[d]! -= away[d]! * push;
          B.at[d]! += away[d]! * push;
        }
      }
    if (!touching) break;
  }
  for (const c of clusters) {
    c.list
      .map((i) => ({
        i,
        out: far([o.place[i * 3]!, o.place[i * 3 + 1]!, dims === 2 ? 0 : o.place[i * 3 + 2]!], c.middle),
      }))
      .sort((p, q) => p.out - q.out || p.i - q.i)
      .forEach(({ i }, k) => {
        // Each next asset a little farther out, so the disc or the ball fills evenly: round the disc by the golden
        // angle; over the ball by two steps that never fall into step with each other.
        const r = spread * root(k + 0.5);
        const turn = dims === 2 ? k * 2.399963 : 2 * Math.PI * ((k * 0.7548776662) % 1);
        const up = dims === 2 ? 0 : 1 - 2 * ((k * 0.569840291) % 1);
        const across = Math.sqrt(1 - up * up);
        place[i * 3] = c.at[0]! + r * across * Math.cos(turn);
        place[i * 3 + 1] = c.at[1]! + r * across * Math.sin(turn);
        place[i * 3 + 2] = c.at[2]! + r * up;
      });
  }
  return place;
}

const made = new WeakMap<OverviewPayload, Overview>();
/** The overview of an answer, made once: a page that opens again on the answer it had does not make it again. */
export function overviewOf(payload: OverviewPayload): Overview {
  const o = made.get(payload) ?? buildOverview(payload);
  made.set(payload, o);
  return o;
}

export function buildOverview(payload: OverviewPayload, now = Date.now()): Overview {
  const n = payload.nodes.ref.length;
  const useDays = payload.use ? Math.round((now - Date.parse(payload.use.since)) / DAY) : null;
  const useKnown = payload.use !== null;
  const feedbackKnown = payload.feedback !== null;
  const use = Array.from({ length: n }, (_, i) => (useKnown ? (payload.nodes.useClass?.[i] ?? null) : null));

  const problems: Problem[][] = Array.from({ length: n }, () => []);
  const outdated = new Uint8Array(n);
  /** Why each outdated asset is outdated: its recorded state, and what it says replaced or contradicts it. */
  const outdatedWhy: Overview["outdatedWhy"] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const belief = payload.beliefs[payload.nodes.belief[i] ?? -1] ?? "";
    if (!OUTDATED_BELIEFS.includes(belief)) continue;
    outdated[i] = 1;
    outdatedWhy[i]!.push({ why: belief, by: -1 });
  }
  for (let e = 0; e < payload.links.from.length; e++) {
    const kind = payload.kinds[payload.links.kind[e]!] ?? "";
    if (!OUTDATED_LINKS.includes(kind)) continue;
    outdated[payload.links.from[e]!] = 1;
    outdatedWhy[payload.links.from[e]!]!.push({ why: kind.replace("_by", ""), by: payload.links.to[e]! });
  }
  const degree = new Array<number>(n).fill(0);
  for (let e = 0; e < payload.links.from.length; e++) {
    degree[payload.links.from[e]!]!++;
    degree[payload.links.to[e]!]!++;
  }
  const duplicates = (payload.duplicates?.a ?? []).map((a, k) => ({
    a,
    b: payload.duplicates!.b[k]!,
    cosine: payload.duplicates!.cosine[k]!,
  }));
  const duplicated = new Uint8Array(n);
  for (const d of duplicates) duplicated[d.a] = duplicated[d.b] = 1;
  for (let i = 0; i < n; i++) {
    if (outdated[i]) problems[i]!.push("outdated");
    if (feedbackKnown && (payload.nodes.negative?.[i] ?? 0) > (payload.nodes.positive?.[i] ?? 0))
      problems[i]!.push("negative");
    if (duplicated[i]) problems[i]!.push("duplicate");
  }

  return {
    count: n,
    ref: payload.nodes.ref,
    title: payload.nodes.ref.map((ref, i) => payload.nodes.title?.[i] || nameTitle(ref)),
    kind: payload.nodes.type.map(
      (type, i) => `${typeTitle(payload.types[type] ?? "")} in ${payload.bundles[payload.nodes.bundle[i]!]}`,
    ),
    types: payload.types,
    type: payload.nodes.type,
    family: Uint8Array.from(payload.nodes.type, (t) => familyOf(payload.types[t] ?? "")),
    bundles: payload.bundles,
    bundle: payload.nodes.bundle,
    shows: payload.nodes.shows,
    degree,
    lastShown: payload.nodes.lastShownAt ?? payload.nodes.ref.map(() => null),
    at: now,
    modified: payload.nodes.modifiedAt ?? payload.nodes.ref.map(() => null),
    positive: payload.nodes.positive ?? payload.nodes.ref.map(() => 0),
    negative: payload.nodes.negative ?? payload.nodes.ref.map(() => 0),
    tagNames: payload.tags ?? [],
    tags: payload.nodes.tags ?? payload.nodes.ref.map(() => []),
    use,
    useClasses: useClasses(payload.usePolicy, useDays),
    problems,
    outdatedWhy,
    links: payload.links.from.map((from, e) => ({
      from,
      to: payload.links.to[e]!,
      kind: payload.kinds[payload.links.kind[e]!] ?? "",
    })),
    group: payload.groups ? Int32Array.from(payload.groups.group) : new Int32Array(n).fill(-1),
    place: Float32Array.from({ length: n * 3 }, (_, k) => {
      const g = payload.groups;
      return (g ? [g.x, g.y, g.z][k % 3]![Math.floor(k / 3)] : 0) ?? 0;
    }),
    groupCount: payload.groups?.count ?? 0,
    duplicates,
    duplicatesTruncated: payload.duplicates?.truncated ?? false,
    duplicateThreshold: payload.duplicates?.threshold ?? 0,
    useKnown,
    feedbackKnown,
    duplicatesKnown: payload.duplicates != null,
    useDays,
    note: payload.note,
  };
}

// ---- Counting ----

/** How many of `indices` fall in each class `classOf` gives, in the order of `ids`. */
export function tally<T extends string>(indices: readonly number[], classOf: (i: number) => T | null, ids: T[]) {
  const counts = Object.fromEntries(ids.map((id) => [id, 0])) as Record<T, number>;
  for (const i of indices) {
    const c = classOf(i);
    if (c !== null) counts[c]++;
  }
  return counts;
}

// ---- What a group of assets is, and how it relates to the rest ----

/** A duplicate pair by asset index. */
export type Pair = { a: number; b: number; cosine: number };

/** The questions the side column answers for a group of assets (a type, a tag, a bundle or the whole library). */
export interface GroupFacts {
  count: number;
  use: Record<UseClass, number>;
  /** Not read in the window, with no edit time akm could report: not classed in `use`. */
  useUnclassed: number;
  /** Superseded, contradicted or deprecated, and still in the library. */
  outdated: number[];
  /** More negative feedback than positive. */
  disliked: number[];
  /** Near-duplicate pairs with both assets in the group. */
  duplicatesInside: Pair[];
  /** Near-duplicate pairs with one asset in the group and one outside it. */
  duplicatesOutside: Pair[];
  /** Assets of the group with a declared link to or from another asset. */
  linked: number;
  /** Links between the group and assets outside it. */
  linksOut: number;
  /** For each other bundle, how many near-duplicate pairs the group shares with it. */
  overlap: Array<{ bundle: string; pairs: number }>;
}

export function groupFacts(o: Overview, members: readonly number[]): GroupFacts {
  const inside = new Uint8Array(o.count);
  for (const i of members) inside[i] = 1;
  const linked = new Uint8Array(o.count);
  let linksOut = 0;
  for (const l of o.links) {
    if (inside[l.from]) linked[l.from] = 1;
    if (inside[l.to]) linked[l.to] = 1;
    if (inside[l.from] !== inside[l.to]) linksOut++;
  }
  const duplicatesInside: Pair[] = [];
  const duplicatesOutside: Pair[] = [];
  const overlap = new Map<number, number>();
  for (const d of o.duplicates) {
    if (inside[d.a] && inside[d.b]) duplicatesInside.push(d);
    else if (inside[d.a] || inside[d.b]) {
      duplicatesOutside.push(d);
      const mine = inside[d.a] ? d.a : d.b;
      const theirs = inside[d.a] ? d.b : d.a;
      if (o.bundle[theirs] !== o.bundle[mine])
        overlap.set(o.bundle[theirs]!, (overlap.get(o.bundle[theirs]!) ?? 0) + 1);
    }
  }
  return {
    count: members.length,
    use: tally(
      members,
      (i) => o.use[i] ?? null,
      USE_CLASSES.map((u) => u.id),
    ),
    useUnclassed: o.useKnown ? members.filter((i) => o.use[i] === null).length : 0,
    outdated: members.filter((i) => o.problems[i]!.includes("outdated")),
    disliked: members.filter((i) => o.problems[i]!.includes("negative")),
    duplicatesInside,
    duplicatesOutside,
    linked: members.filter((i) => linked[i]).length,
    linksOut,
    overlap: [...overlap]
      .map(([b, pairs]) => ({ bundle: o.bundles[b]!, pairs }))
      .sort((x, y) => y.pairs - x.pairs || (x.bundle < y.bundle ? -1 : 1)),
  };
}

/** A group on the map related to the chosen one: how many links and near-duplicate pairs join them. */
export interface Relation {
  key: string;
  links: number;
  duplicates: number;
}

/**
 * The groups on the map joined to the one at `key` by declared links (either way; only of `linkKinds` when given) or
 * near-duplicate pairs, most joined first. An asset counts under each drawn tag it carries, or under its type when it carries none of them.
 */
export function relations(
  o: Overview,
  branches: readonly Branch[],
  key: string,
  linkKinds: readonly string[] | null = null,
): Relation[] {
  const groupsOf = new Map<number, string[]>();
  for (const b of branches) {
    const tagged = new Set<number>();
    for (const leaf of b.leaves)
      for (const i of leaf.members) {
        tagged.add(i);
        groupsOf.set(i, [...(groupsOf.get(i) ?? []), leaf.key]);
      }
    for (const i of b.members) if (!tagged.has(i)) groupsOf.set(i, [b.key]);
  }
  const chosen = branches.find((b) => b.key === key) ?? branches.flatMap((b) => b.leaves).find((l) => l.key === key);
  if (!chosen) return [];
  const inside = new Set(chosen.members);
  const found = new Map<string, Relation>();
  const add = (i: number, field: "links" | "duplicates") => {
    for (const k of groupsOf.get(i) ?? []) {
      if (k === key || (k.startsWith(`${key}:`) && key.indexOf(":") < 0)) continue;
      const r = found.get(k) ?? { key: k, links: 0, duplicates: 0 };
      r[field]++;
      found.set(k, r);
    }
  };
  for (const l of o.links) {
    if (linkKinds && !linkKinds.includes(l.kind)) continue;
    if (inside.has(l.from) && !inside.has(l.to)) add(l.to, "links");
    else if (inside.has(l.to) && !inside.has(l.from)) add(l.from, "links");
  }
  for (const d of o.duplicates) {
    if (inside.has(d.a) && !inside.has(d.b)) add(d.b, "duplicates");
    else if (inside.has(d.b) && !inside.has(d.a)) add(d.a, "duplicates");
  }
  return [...found.values()].sort(
    (x, y) => y.links + y.duplicates - (x.links + x.duplicates) || (x.key < y.key ? -1 : 1),
  );
}

/** The first problem of an asset (the one it is coloured by), or null. */
export const firstProblem = (o: Overview, i: number): Problem | null => o.problems[i]![0] ?? null;

// ---- The mind map ----

/**
 * Tags that name no subject, left off the map (an asset keeps them): filler words; words of akm's own layout (types,
 * folders, derived copies, ingested pages and sessions); the verbs skill names start with; years; web domains; and hashes.
 */
const NOT_SUBJECTS = new Set(
  (
    "a an and are as at be by for from in into is it of on or the to with without " +
    "agent agents article articles asset assets command commands derived fact facts instruction instructions knowledge " +
    "lesson lessons memory memories process raw reference references rule rules script scripts session sessions skill " +
    "skills task tasks template templates website wiki wikis workflow workflows " +
    "analyzing building conducting configuring creating detecting implementing performing using"
  ).split(" "),
);
const isSubject = (tag: string) =>
  tag.length > 1 && !NOT_SUBJECTS.has(tag) && !/^\d+$/.test(tag) && !/\.[a-z]{2,}$/.test(tag) && !isHash(tag);
/** A commit or content hash used as a tag: hex, with a digit. */
const isHash = (tag: string) => /^[0-9a-f]{6,}$/.test(tag) && /\d/.test(tag);

/** A tag under one asset type: the type's assets that carry it. */
export interface Leaf {
  key: string;
  label: string;
  members: number[];
}
/** An asset type, its assets, and the tags most of them carry. */
export interface Branch {
  key: string;
  family: number;
  label: string;
  members: number[];
  leaves: Leaf[];
  /** Its assets that carry none of the tags drawn. */
  untagged: number;
}

/**
 * The library as a mind map: one branch per asset type that has assets, largest first, and under each the tags its
 * assets carry most, up to `leaves` across the whole map (shared by the square root of each type's size, at least one
 * and at most ten each). An asset with several drawn tags is under each of them, as tags are. `only` maps just those
 * assets (those a filter finds, or a replay's events touched). `rank` orders the tags (by default, how many assets carry them); a tag
 * it ranks at zero is not drawn.
 */
export function mindMap(
  o: Overview,
  leaves = 44,
  only?: Iterable<number>,
  rank: (members: number[]) => number = (members) => members.length,
): Branch[] {
  const byFamily = FAMILIES.map(() => [] as number[]);
  for (const i of only ?? o.ref.keys()) byFamily[o.family[i]!]!.push(i);
  const families = byFamily
    .map((members, family) => ({ family, members }))
    .filter((f) => f.members.length)
    .sort((x, y) => y.members.length - x.members.length);
  const weight = families.reduce((sum, f) => sum + Math.sqrt(f.members.length), 0);
  const subject = o.tagNames.map(isSubject);
  return families.map(({ family, members }) => {
    const carriers = new Map<number, number[]>();
    for (const i of members)
      for (const t of o.tags[i] ?? [])
        if (subject[t]) {
          if (!carriers.has(t)) carriers.set(t, []);
          carriers.get(t)!.push(i);
        }
    const budget = Math.max(1, Math.min(10, Math.round((leaves * Math.sqrt(members.length)) / weight)));
    const top = [...carriers]
      .filter(([, m]) => m.length >= 2 || members.length < 10)
      .map(([t, m]) => ({ t, m, r: rank(m) }))
      .filter((x) => x.r > 0)
      .sort((x, y) => y.r - x.r || y.m.length - x.m.length || (o.tagNames[x.t]! < o.tagNames[y.t]! ? -1 : 1))
      .slice(0, budget)
      .map((x) => [x.t, x.m] as const);
    const drawn = new Set(top.flatMap(([, m]) => m));
    return {
      key: `f${family}`,
      family,
      label: FAMILIES[family]!.label,
      members,
      leaves: top.map(([t, m]) => ({ key: `f${family}:${o.tagNames[t]}`, label: o.tagNames[t]!, members: m })),
      untagged: members.length - drawn.size,
    };
  });
}

// ---- Groups by meaning ----

export interface Group {
  key: string;
  id: number;
  /** Its two most particular tags, or its largest asset type when its assets carry none. */
  label: string;
  members: number[];
}

/** How many of `scope` have no group by meaning, so are not points on the 3D map. */
export const unplaced = (o: Overview, scope: readonly number[]): number => scope.filter((i) => o.group[i]! < 0).length;

/**
 * The groups by meaning among `scope`, largest first. A group is named by the tags its assets carry far more than the
 * rest of the scope does (count in the group times the log of how rare the tag is in the scope), so a tag every asset
 * carries names nothing; a third tag is added where two groups would share a name.
 */
export function groupsOf(o: Overview, scope: readonly number[]): Group[] {
  const members = Array.from({ length: o.groupCount }, () => [] as number[]);
  for (const i of scope) if (o.group[i]! >= 0) members[o.group[i]!]!.push(i);
  const everywhere = new Map<number, number>();
  for (const i of scope) for (const t of o.tags[i] ?? []) everywhere.set(t, (everywhere.get(t) ?? 0) + 1);
  const subject = o.tagNames.map(isSubject);
  const found = members
    .map((list, id) => {
      const here = new Map<number, number>();
      for (const i of list) for (const t of o.tags[i] ?? []) if (subject[t]) here.set(t, (here.get(t) ?? 0) + 1);
      const named = [...here]
        .filter(([, n]) => n >= Math.max(2, list.length * 0.05))
        .map(([t, n]) => ({ t, score: n * Math.log(scope.length / everywhere.get(t)!) }))
        .sort((x, y) => y.score - x.score || x.t - y.t)
        .slice(0, 3)
        .map((x) => o.tagNames[x.t]!);
      const types = tally(list, (i) => o.types[o.type[i]!]!, o.types);
      const largest = o.types.slice().sort((x, y) => types[y]! - types[x]!)[0] ?? "";
      return { key: `g:${id}`, id, named, label: `${largest}, untagged`, members: list };
    })
    .filter((g) => g.members.length)
    .sort((x, y) => y.members.length - x.members.length || x.id - y.id);
  // Two tags each; a third where two groups would otherwise share a name.
  const twice = new Map<string, number>();
  for (const g of found)
    if (g.named.length) twice.set(g.named.slice(0, 2).join(", "), (twice.get(g.named.slice(0, 2).join(", ")) ?? 0) + 1);
  return found.map(({ named, ...g }) => ({
    ...g,
    label: named.length ? named.slice(0, twice.get(named.slice(0, 2).join(", "))! > 1 ? 3 : 2).join(", ") : g.label,
  }));
}

/** The other groups the chosen one is joined to by declared links (of `linkKinds`, or any) and near-duplicates. */
export function groupJoins(o: Overview, id: number, linkKinds: readonly string[] | null = null): Relation[] {
  const counts = new Map<number, Relation>();
  const add = (a: number, b: number, what: "links" | "duplicates") => {
    const ga = o.group[a]!;
    const gb = o.group[b]!;
    if (ga < 0 || gb < 0 || ga === gb || (ga !== id && gb !== id)) return;
    const other = ga === id ? gb : ga;
    if (!counts.has(other)) counts.set(other, { key: `g:${other}`, links: 0, duplicates: 0 });
    counts.get(other)![what]++;
  };
  for (const l of o.links) if (!linkKinds || linkKinds.includes(l.kind)) add(l.from, l.to, "links");
  for (const d of o.duplicates) add(d.a, d.b, "duplicates");
  return [...counts.values()].sort(
    (x, y) => y.links + y.duplicates - (x.links + x.duplicates) || (x.key < y.key ? -1 : 1),
  );
}
