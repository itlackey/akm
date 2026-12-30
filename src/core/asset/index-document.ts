// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { BundleId, ItemRef } from "./asset-ref";
import type { TocHeading } from "./markdown";
import type { StashEntryScope } from "./scope";

export interface StashIntent {
  when?: string;
  input?: string;
  output?: string;
}

export interface AssetParameter {
  name: string;
  type?: string;
  description?: string;
  required?: boolean;
  default?: string;
}

/** Allowed keys in the `--filter k=v` flag (used by `akm search` and `akm curate`). */
export type ScopeKey = keyof StashEntryScope;

/**
 * Scope filters: per key one value or a list. A list matches any of its values
 * (OR within a key); different keys must all match (AND across keys).
 */
export type ScopeFilters = Partial<Record<string, string | string[]>>;

// ── IndexDocument (IS IndexDocument + provenance) ─────
//
// The scan engine drains `IndexDocument`s; the durable `document_json` column is a
// faithful `IndexDocument`. To let a metadata-pipeline entry literal
// (`{ name, type, … }`, no provenance) satisfy the type, the seven provenance
// fields are OPTIONAL here; `recognize` and the scan writer fill them in, and
// they are never serialized onto `document_json`.

export interface IndexDocument {
  // ── Provenance ──
  /** Fully-qualified "<bundle>//<concept-id>" (canonical stored spelling). */
  ref?: ItemRef;
  bundle?: BundleId;
  /** OKF concept ID = path within bundle − ext; opaque to the core. */
  conceptId?: string;
  /** Absolute local path (the read path). Absent when no file holds the asset (a secret manager's). */
  path?: string;
  /**
   * `hashContent(entry.content())` of the asset's entry: what a directory adapter's `recognize` gives and what
   * `assetTypeFresh` compares with the file's bytes to know a row is current. A hash of anything else makes every
   * gate that runs the asset describe it again.
   */
  hash?: string;
  adapterId?: string;
  /**
   * The owning adapter provides the complete generic presentation projection.
   * When true, `show` must not reinterpret the open `type` through AKM's native
   * renderer table. Omitted means the core may apply its type renderer.
   */
  ownsPresentation?: boolean;

  // ── Identity + FTS surface ──
  /** = OKF `type`; open; frontmatter (native) or adapter-derived (foreign). Presents/ranks/filters; NEVER executes or identifies. Required — the durable IndexDocument contract. */
  type: string;
  /** FTS 10 ← OKF `title` (fallback filename). */
  name: string;
  /** FTS 5 ← OKF `description`. */
  description?: string;
  /** FTS 3 ← OKF `tags`. */
  tags?: string[];
  /** FTS 2 — IndexDocument-native (IndexDocument uses `searchHints`). */
  hints?: string[];
  /** FTS 1 (bounded) — IndexDocument-native. */
  content?: string;
  /**
   * True when `content` was cut to fit `MARKDOWN_CONTENT_MAX_CHARS`
   * (src/indexer/passes/metadata.ts) — the projection was longer than the
   * bound before truncation. Omitted (not `false`) when no truncation
   * occurred. Surfaces the otherwise-silent cut so a caller can tell indexed
   * content was cut short.
   */
  contentTruncated?: boolean;

  // ── IndexDocument durable fields (the M1 decision's durable truth) ──
  examples?: string[];
  searchHints?: string[];
  intent?: StashIntent;
  filename?: string;
  /**
   * The entry's `locator` as its adapter listed it when it was indexed: a JSON value only that adapter reads.
   */
  locator?: unknown;
  /**
   * Asset quality marker. Four values are well-known:
   * `"generated"` and `"curated"` are included in default search;
   * `"enriched"` marks entries the now-retired LLM metadata-enhancement pass
   * rewrote (also included in default search; nothing sets
   * it anymore); `"proposed"` is excluded from default search and surfaced
   * only with `--include-proposed`. Unknown string values parse with a
   * one-time `console.warn` and remain searchable (treated as
   * included-by-default).
   */
  quality?: "generated" | "curated" | "enriched" | "proposed" | (string & {});
  confidence?: number;
  source?: "package" | "frontmatter" | "comments" | "filename" | "manual" | "llm";
  aliases?: string[];
  toc?: TocHeading[];
  usage?: string[];
  /** How to run this asset (e.g. "bash deploy.sh", "bun run.ts") */
  run?: string;
  /** Setup command to run before execution (e.g. "bun install") */
  setup?: string;
  /** Working directory for execution */
  cwd?: string;
  /** File size in bytes for output sizing hints */
  fileSize?: number;
  /** When the file was last changed (ISO), as it was when it was indexed */
  fileModified?: string;
  /** Structured parameter definitions extracted from the asset content */
  parameters?: AssetParameter[];
  /**
   * Multi-tenant / multi-agent scope. Populated from the canonical
   * `scope_user`, `scope_agent`, `scope_run`, `scope_channel`
   * frontmatter keys. Used by `akm search --filter` and `akm curate --filter`.
   */
  scope?: StashEntryScope;
  /**
   * The other scalar frontmatter keys, as string lists. Read by `--filter` /
   * `--prefer`, and `title` by `entryTitle`; never ranked text.
   */
  frontmatter?: Record<string, string[]>;
  /**
   * Wiki role for knowledge pages following the LLM Wiki pattern.
   * `schema` / `index` / `log` are the special files at the top of the wiki;
   * `raw` marks immutable ingested sources; `page` (default) is an LLM-authored page.
   */
  wikiRole?: "schema" | "index" | "log" | "raw" | "page";
  /**
   * Page archetype for wiki pages. Any non-empty string is accepted so users
   * can introduce categories freely (e.g. `entity`, `concept`, `question`,
   * `note`, `decision-record`). Wiki conventions live in `schema.md`.
   */
  pageKind?: string;
  /** Cross-references to other knowledge entries by ref (e.g. "knowledge/auth-design"). */
  xrefs?: string[];
  /** Source identifiers this page was distilled from (typically `raw/<slug>` files). */
  sources?: string[];
  /**
   * Asset category, surfaced from the `category:` frontmatter key. Primarily
   * used by fact assets: `convention` marks house-rule facts delivered via
   * resolveStashStandards prompt injection; `meta` marks stash-about-itself
   * canon (e.g. active-projects slug lists). Any non-empty string is accepted
   * — this is descriptive metadata, not a validated enum. Captured into
   * document_json so category-keyed policies (SPEC-6) are implementable.
   */
  category?: string;
  beliefState?: "active" | "asserted" | "deprecated" | "superseded" | "contradicted" | "archived" | (string & {});
  supersededBy?: string[];
  contradictedBy?: string[];
  currentBeliefRefs?: string[];
  /**
   * How the memory was captured. `hot` indicates a user-driven write
   * (the `akm remember` CLI path); `background` indicates an
   * agent/derived write (e.g. memory-inference). Optional when capture mode is unknown.
   * Surfaced from the `captureMode:` frontmatter key.
   */
  captureMode?: "hot" | "background";
  /**
   * Free-form guidance describing when this asset should be applied.
   * Surfaced from the `when_to_use:` frontmatter key. Indexed into the
   * `hints` FTS column so retrieval can match query intent.
   */
  whenToUse?: string;
  /**
   * Strength signal for lessons: count of refs that have credited this
   * lesson via `akm feedback --applied-to`. Extracted from frontmatter:
   * an array stores its length here, a number stores directly.
   */
  lessonStrength?: number;
  /**
   * Source refs that this asset is derived from. Surfaced from the
   * `evidenceSources:` frontmatter key.
   */
  evidenceSources?: string[];
  /** Captured claim support, without implying independent verification. */
  evidence?: string;
  /**
   * For derived memories (Phase 5A / Advantage D5), the parent ref that this
   * entry was distilled from. Surfaced from the `source:` frontmatter key
   * (form: `"memories/<parent-name>"`) when the entry is recognized as a
   * derived child. The indexer mirrors this value into the dedicated
   * `entries.derived_from` column so `getDerivedForParent()` can resolve the
   * child by parent ref without a full table scan.
   */
  derivedFrom?: string;
  // ── IndexDocument-native extras (no IndexDocument equivalent) ──
  pinned?: boolean;
  /** ← OKF `timestamp` (v0.1) — v0.2 prefers `generated.at` when present; see `updated`'s derivation note below. AKM-native assets: the frontmatter `updated:`. */
  updated?: string;
  /** ← frontmatter `created`, `observed` (legacy `observed_at`) and `expires`: ISO dates as written, kept only when they start with a calendar day. `observed` is when the fact was seen; `created`/`updated` describe the file. */
  created?: string;
  observed?: string;
  expires?: string;
  /** Resolved native links = relationships; navigation/lint, NOT graph boost. */
  links?: string[];
  /** The assets a workflow's steps or a task target (`uses:` refs, stored `akm/command` refs), in authored order. */
  uses?: string[];
  /**
   * OKF v0.2 trust/provenance family ← frontmatter `generated`/`verified`/`sources`.
   * This TypeScript field is NAMESPACED to avoid colliding with the
   * pre-existing `sources?: string[]` (wiki citations) and
   * `quality: "generated"` (enum value) fields
   * above — see the file-level note ahead of {@link OkfProvenance}. The
   * ON-DISK spelling is a separate, deliberately hybrid decision (#730
   * review): `okf` (D1) parses third-party OKF v0.2 bundles' bare top-level
   * `generated:`/`verified:`/`sources:`; `promoteProposal` (D2) additionally
   * *writes* AKM-native assets it promotes, stamping `generated:`/`verified:`
   * bare at the top level (matching OKF v0.2's own spelling exactly — neither
   * key collides with an existing AKM field) while keeping only `sources`
   * namespaced under `provenance:` (a bare `sources:` would collide with the
   * wiki-citation convention). Both read paths fold onto this SAME TypeScript
   * shape, and the `akm` adapter rereads what it wrote.
   */
  provenance?: OkfProvenance;
  /** OKF v0.2 lifecycle ← frontmatter `status`. Upstream defaults absence to "stable"; left `undefined` here (not defaulted) so callers can distinguish "undeclared" from "explicitly stable." */
  lifecycleStatus?: "draft" | "stable" | "deprecated";
  /** OKF v0.2 lifecycle ← frontmatter `stale_after` (nominally `YYYY-MM-DD`, read verbatim/untyped). Read-only — no re-verification or trust-tier ranking is driven off it. */
  staleAfter?: string;
  /** ← frontmatter `okf_version`. Upstream declares this only on the bundle-root reserved structural listing file (itself never indexed as a concept, §5); read defensively from ANY concept's frontmatter, best-effort (conformance Rule 9 — an unknown/foreign value is never rejected). */
  okfVersion?: string;
  /** Opaque adapter extras ONLY (arbitrary OKF frontmatter keys); not FTS, never parsed by core. */
  documentJson?: unknown;
  /**
   * `documentJson` holds the adapter's own keys, none of them a member of this document: the row keeps the bag whole
   * and does not read it for members (an OKF concept's frontmatter key `usage` is not the member `usage`).
   */
  opaqueExtras?: boolean;
}

// ── OKF v0.2 trust/provenance/lifecycle family (okf-support.md v0.2 note) ───
//
// Landed under NEW, NAMESPACED names — never overloading the three AKM-native
// fields that already occupy adjacent names on this interface:
//   - `sources?: string[]`   (above) — wiki citation strings (llm-wiki adapter,
//     `indexer/passes/metadata.ts#applyWikiFrontmatter`); a v0.2 `sources:`
//     frontmatter block is a list of OBJECTS (`{resource, id?, title?, …}`),
//     an incompatible shape that would silently drop to `[]` if folded onto
//     this field (the exact collision this namespacing avoids).
//   - `quality: "generated"` (above) — an existing enum VALUE, unrelated.
// See `docs/architecture/specs/okf-support.md`'s v0.2 note.

/** One `sources:` entry (OKF v0.2). Only `resource` is required upstream; the rest are optional credibility signals, read verbatim and never validated/scored. */
export interface OkfSourceEntry {
  resource: string;
  id?: string;
  title?: string;
  author?: string;
  usage_count?: number;
  last_modified?: string;
}

/** One `verified:` entry (OKF v0.2). `at` is optional — a bare `by` is tolerated. */
export interface OkfVerifiedEntry {
  by: string;
  at?: string;
}

/**
 * OKF v0.2 trust/provenance family, parsed from the frontmatter `generated:`
 * (`{by, at}`) / `verified:` (a list, OR — v0.2's permitted shorthand — a
 * single mapping without the list dash) / `sources:` (object list) keys.
 * Present only when at least one sub-field parsed; every sub-field is
 * independently optional (never rejects a document for a missing/malformed
 * one — OKF conformance leniency).
 */
export interface OkfProvenance {
  sources?: OkfSourceEntry[];
  generatedBy?: string;
  generatedAt?: string;
  verified?: OkfVerifiedEntry[];
}

export interface StashFile {
  entries: IndexDocument[];
  warnings?: string[];
}

/** What the asset calls itself: its frontmatter `title`, else its first top-level heading. */
export function entryTitle(entry: Pick<IndexDocument, "frontmatter" | "toc">): string | undefined {
  return entry.frontmatter?.title?.[0] ?? entry.toc?.find((heading) => heading.level === 1)?.text;
}
