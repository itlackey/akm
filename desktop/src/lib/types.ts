// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CloneResponse, documents, SensitiveWriteResult, sensitive } from "akm-cli/workspace";

// Result shapes that akm-cli/workspace types precisely come from there; the renderer's read models below are its own.
export type { CloneResponse, SensitiveWriteResult };
export type Retirement = Awaited<ReturnType<typeof documents.retire>>;
export type SensitiveInfo = ReturnType<typeof sensitive.describe>;
export type SensitiveValue = ReturnType<typeof sensitive.readValue>;

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json | undefined };
export interface AssetSummary {
  ref: string;
  name?: string;
  title?: string;
  description?: string;
  type?: string;
  origin?: string;
  metadata?: Record<string, Json>;
  frontmatter?: Record<string, Json>;
}
export interface Asset extends AssetSummary {
  content?: string;
  template?: string;
  prompt?: string;
  path?: string;
  editable?: boolean;
  links?: Json;
}
export interface AssetDetail {
  redacted: boolean;
  note?: string;
  durableRef?: string;
  bundle?: string;
  asset: Asset;
  feedback?: Json;
  feedbackRequireReason?: boolean;
  links?: Record<string, string>;
}
export interface Bundle {
  name: string;
  enabled: boolean;
  writable: boolean;
  /** The sentence akm's write path would refuse with, or null when a write to this bundle would be accepted. */
  writeBlocker: string | null;
  default?: boolean;
  source?: { kind: string; locator: string };
  /** akm's one name for where the bundle comes from; equal for the same repository however its address is written. Null for a folder or website. */
  identity: string | null;
  path?: string;
  kind: string;
  itemCount?: number;
  byType?: Record<string, number>;
  adapter: string;
  detected: boolean;
  root: string;
  /** akm's Git facts for a bundle whose root is a repository; `uncommitted` is what a commit would take now (null: akm could not list it). */
  git?: ({ uncommitted?: number | null; error?: string } & { [key: string]: Json | undefined }) | null;
  settingsSource?: string;
}
export interface Source {
  ref?: string;
  bundle?: string;
  file?: string;
  revision: string;
  content: string;
  type?: string;
  /** What akm accepts doing to the file: Edit is offered when `edit` is allowed, with akm's sentence when it is not. */
  actions: import("./library-files-model").FileActions;
}
export interface TextDiff {
  before: string | null;
  after: string | null;
  unified?: string;
  truncated?: boolean;
  redacted?: boolean;
  isNew?: boolean;
}
export interface Commit {
  sha: string;
  time: string;
  subject: string;
  paths?: string[];
  pathCount?: number;
  author?: string;
}
export interface History {
  available: boolean;
  /** Why git could not be read; `commits` is then empty because nothing was read. */
  error?: string;
  commits: Commit[];
  diff?: TextDiff;
}
export interface Proposal extends AssetSummary {
  id: string;
  source: string;
  status: string;
  waitingSince?: string;
  updatedAt?: string;
  isRetire?: boolean;
  revertable?: boolean;
  reason?: string;
  review?: Json;
  changes?: Json;
  confidence?: number;
  retirement?: Json;
}
export interface ProposalDetail {
  proposal: Proposal;
  diff?: TextDiff;
  diffError?: string;
  validation?: Json;
}
export interface ProposalQueue {
  proposals: Proposal[];
  totalCount: number;
  bySource: Record<string, number>;
}
export interface WriteResult {
  ref?: string;
  unchanged?: boolean;
  accepted?: number;
  rejected?: number;
  failed?: number;
  warnings?: string[];
  results?: Array<{ id: string; ref?: string; ok: boolean; error?: string; code?: string; warnings?: string[] }>;
  [key: string]: unknown;
}
export interface Configuration {
  path: string;
  entries: Array<{ path: string; value: Json; source: string | null }>;
  [key: string]: unknown;
}
/** What akm reads of a file's frontmatter (`documents.frontmatter`) and the keys it knows for the file's type. */
export interface FrontmatterRead {
  type: string | null;
  present: boolean;
  /** A Markdown file, which akm reads frontmatter from. */
  markdown: boolean;
  /** Where the body starts in the text. */
  bodyStart: number;
  entries: Array<{ key: string; value: Json; known: boolean }>;
  error?: { reason: string; line?: number };
  keys: Array<{
    key: string;
    required: boolean;
    kind: "text" | "list" | "flag" | "map";
    values?: string[];
    hint: string;
    stamped?: boolean;
  }>;
}
/** What akm says of text before it is saved (`documents.check`). */
export interface TextCheck {
  type: string | null;
  findings: Array<{ issue: string; detail: string; line?: number; ref?: string }>;
  warnings: Array<{ issue: string; detail: string; line?: number; ref?: string }>;
  readable: boolean;
  unreadable?: { reason: string; line?: number };
}
