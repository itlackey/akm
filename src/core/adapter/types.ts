// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Supporting type family for the `BundleAdapter` interface
 * (`./bundle-adapter.ts`):
 *
 *  - `BundleId` / `ItemRef` / `Bundle` and `IndexDocument` — the full
 *    shapes, each documented at its declaration.
 *
 *  - `ValidateContext` — the read-only context `validate` receives.
 *
 *  - `Diagnostic` — `validate`'s `Promise<Diagnostic[]>` return type, modeled
 *    on the existing `LintIssue` (`src/core/lint/types.ts`:
 *    `{ file, issue, detail, fixed }`), with one deliberate generalization:
 *    `issue` is an open `string` here rather than `LintIssueType` (a closed
 *    union of 12 lint-command-specific codes) — `Diagnostic` is produced by
 *    arbitrary adapters' `validate()`, not scoped to the lint command's
 *    vocabulary.
 *
 * Not declared here: the OPTIONAL authoring, export, and memory facet methods
 * reference a type family
 * (`AuthoringTarget`/`AuthoringContext`/`CreateRequest`/`BundleExport`/
 * `BindingRequest`/`BindingPlan`/`MemoryRecord`/`MemorySemanticPlan`) that is
 * shaped nowhere. No adapter implements those facets; rather than commit 8
 * meaningless `Record<string, unknown>` placeholders on the foundational
 * contract, both the facet methods (on `BundleAdapter`) and these types are
 * left out — the owning facet adds its method + a REAL type shape when it is
 * built.
 */

import type fs from "node:fs";
import type { BundleId } from "../asset/asset-ref";
import type { IndexDocument } from "../asset/index-document";
import type { MarkdownDocument } from "../asset/markdown-document";
import type { AkmConfig } from "../config/config-types";
import type { EventEnvelope } from "../events-types";
import type { AssetEntry } from "./bundle-adapter";

export type { BundleId, ItemRef } from "../asset/asset-ref";
export type {
  AssetParameter,
  IndexDocument,
  OkfProvenance,
  OkfSourceEntry,
  OkfVerifiedEntry,
  ScopeFilters,
  ScopeKey,
  StashIntent,
} from "../asset/index-document";
export type { StashEntryScope } from "../asset/scope";
export type { Diagnostic } from "../lint/diagnostic";

// ── §1.1 — bundle model ─────────────────────────────────────────────────────

/**
 * A rich context object built once per file during walking.
 *
 * Eager fields (absPath, relPath, ext, etc.) are computed up-front from the
 * path alone. Expensive operations (content, frontmatter, stat) are exposed
 * as lazy-loading getters that read from disk on first call and cache the
 * result for subsequent accesses.
 */
export interface FileContext extends AssetEntry {
  /** Absolute path to the file */
  absPath: string;
  /** The same file, as an asset entry names it. */
  file: string;
  /** Path relative to the stash root (POSIX separators) */
  relPath: string;
  /** The same path, as the entry's storage key. */
  key: string;
  /** File extension including the dot, e.g. ".ts", ".md" */
  ext: string;
  /** File name including extension, e.g. "deploy.sh" */
  fileName: string;
  /** Absolute path to the immediate parent directory */
  parentDirAbs: string;
  /**
   * Directory segments from stash root to the file's parent directory.
   * For a relPath of "scripts/azure/deploy/run.sh", this would be
   * ["scripts", "azure", "deploy"].
   */
  ancestorDirs: string[];
  /** Absolute path to the stash root this file belongs to */
  stashRoot: string;

  /** Reads and caches the file content on first call */
  content: () => string;
  /** Reads and caches the file's bytes on first call */
  bytes: () => Buffer;
  /** Parses frontmatter from content(); returns data or null if none found */
  frontmatter: () => Record<string, unknown> | null;
  /** Reads the file as Markdown on first call */
  markdown: () => MarkdownDocument;
  /** Returns and caches fs.Stats for the file */
  stat: () => fs.Stats;
}

/**
 * Describes the result of a successful asset match.
 */
export interface MatchResult {
  /**
   * Classified asset type.
   * Standard types: "skill", "agent", "knowledge", "command", "script".
   * Custom types are also allowed.
   */
  type: string;
  /**
   * Match specificity score. Higher values indicate a more specific (and
   * therefore higher-priority) match. When two matchers produce the same
   * specificity, the one registered later wins.
   */
  specificity: number;
  /** Name of the renderer to use for show/search operations */
  renderer: string;
  /** Optional pass-through data forwarded to the renderer */
  meta?: Record<string, unknown>;
}

/** A bundle as its adapter is handed it. */
export interface Bundle {
  /** The bundle's id: the prefix of every ref its adapter emits. */
  id: BundleId;
  /** Absolute content root, for a bundle kept in a directory; absent for a store. Workspace state is NEVER written here. */
  root?: string;
  /**
   * Where the adapter finds a bundle that is not a directory (a keyring's name,
   * a vault's name): the bundle's configured `location`. It has no `root`.
   */
  location?: string;
  /** The password that unlocks a store bundle, read only when its adapter must unlock it: a `secret-tool` bundle's `credential`. */
  credential?: () => string;
  /**
   * Whether the caller already knows that a full listing reaches the file at a path, so a directory adapter does not ask
   * git again, in a process of its own, whether it is ignored. Absent: the caller knows of none.
   */
  reached?: (file: string) => boolean;
}

/** The directory a directory bundle is kept in. A directory adapter is only handed a bundle that has one. */
export function rootOf(b: Bundle): string {
  if (b.root === undefined) throw new Error(`Bundle "${b.id}" is not kept in a directory.`);
  return b.root;
}

/**
 * What an adapter says about an asset for the index: everything of an {@link IndexDocument} but its identity, which is
 * the storage key's (`ref`, `bundle`, `conceptId`, `adapterId`, `path`) and which `recognize` sets last.
 */
export type IndexMetadata = Omit<IndexDocument, "ref" | "bundle" | "conceptId" | "adapterId" | "path"> & {
  type: string;
};

// ── ValidateContext ─────────────────────────────────────────────────────────

/**
 * What the run gives `validate` besides the edits: the settings and the recorded moves. The configured bundles a ref
 * resolves against come from the settings.
 */
export interface ValidateContext {
  /** How the recorded `moved` events are read, when a ref does not resolve; absent when the caller has none to offer. */
  readonly readMoves?: () => readonly EventEnvelope[];
  /** The settings this run was given; the base checks read stale-path roots, `lint.skip` and the configured bundles from them. */
  readonly config?: AkmConfig;
  /** The concepts whose text the caller has checked itself: only how they are stored is checked. */
  readonly textChecked?: ReadonlySet<string>;
}

/** A pending change `validate` checks: the asset by its concept id, with the content it would hold. */
export interface AssetEdit {
  conceptId: string;
  op: "create" | "update" | "delete";
  /** The content the asset would hold. Absent for `delete`; absent for an `update` that checks what is stored. */
  content?: string | Buffer;
}
