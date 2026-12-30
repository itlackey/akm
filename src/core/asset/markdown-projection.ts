// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { IndexDocument } from "./index-document";

// ── Native Markdown search projection ──────────────────────────────────────

/**
 * Maximum native Markdown prose carried by the low-weight `content` field.
 *
 * Set far past any real authored document, so ordinary long-form
 * skills/knowledge docs never lose their tail from FTS or the embedding
 * input. The bound exists only to
 * stop a truly pathological single file (a committed data dump, a decompressed
 * log) from ballooning index size — not to shave real content — so a caller
 * that hits it is always told, unconditionally.
 */
export const MARKDOWN_CONTENT_MAX_CHARS = 1_000_000;

/**
 * Locate a leading nested frontmatter block in a body: up to three blank
 * lines, then a `---` line, closed by a later `---` line. Mirrors the
 * base-linter's `parseInnerFrontmatterBlock` recognition — when `akm
 * remember` wraps a session-capture hook's file in its own frontmatter, the
 * hook's `---\nakm_memory_kind: …\n---` block survives at the top of the
 * body. Returns the open/close line indexes, or `null` when no block opens.
 * Location only — callers apply their own interior checks (marker scan in
 * {@link hasSessionMemoryMarker}, shape test in {@link isFrontmatterShaped}).
 */
function findInnerFrontmatterBlock(lines: string[]): { open: number; close: number } | null {
  let i = 0;
  while (i < lines.length && i < 3 && lines[i]!.trim() === "") i += 1;
  if (lines[i] !== "---") return null;
  for (let j = i + 1; j < lines.length; j += 1) {
    if (lines[j] === "---") return { open: i, close: j };
  }
  return null;
}

/**
 * True when the document carries the session-capture `akm_memory_kind`
 * marker — in the outer frontmatter data OR in a nested inner block at the
 * top of the body (both producer layouts exist; see base-linter's
 * `extractFrontmatterRefs`). Session bodies are raw transcripts, never a
 * searchable content projection.
 */
export function hasSessionMemoryMarker(fmData: Record<string, unknown>, body: string): boolean {
  if (typeof fmData.akm_memory_kind === "string") return true;
  const lines = body.split(/\r?\n/);
  const block = findInnerFrontmatterBlock(lines);
  if (!block) return false;
  for (let i = block.open + 1; i < block.close; i += 1) {
    if (/^akm_memory_kind:\s*\S/.test(lines[i]!)) return true;
  }
  return false;
}

/**
 * True when the interior of a candidate inner block (located by
 * {@link findInnerFrontmatterBlock}) actually reads as YAML frontmatter:
 * every line is blank, indented (a continuation or nested value), or shaped
 * like a top-level `key:` mapping entry. Ordinary prose bracketed by two
 * thematic-break `---` lines fails this test, so a decorative opening
 * callout is treated as the paragraph it is instead of being discarded
 * (the block finder alone accepts ANY content up
 * to an arbitrarily distant closing `---`).
 */
function isFrontmatterShaped(lines: string[], block: { open: number; close: number }): boolean {
  for (let i = block.open + 1; i < block.close; i += 1) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    if (/^\s/.test(line)) continue; // indented continuation / nested value
    if (/^[A-Za-z0-9_.-]+:(\s|$)/.test(line)) continue; // top-level key
    return false;
  }
  return true;
}

/** The line after a nested frontmatter block that opens at the top of the body (`from`), or `from` when there is none. */
export function innerFrontmatterEnd(lines: string[], from: number): number {
  const body = lines.slice(from);
  const block = findInnerFrontmatterBlock(body);
  return block && isFrontmatterShaped(body, block) ? from + block.close + 1 : from;
}

export function truncateUnicodeSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let cut = text.slice(0, maxChars);
  const lastCode = cut.charCodeAt(cut.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut = cut.slice(0, -1);
  const boundary = cut.lastIndexOf(" ");
  if (boundary >= Math.floor(maxChars * 0.9)) cut = cut.slice(0, boundary);
  return cut.trimEnd();
}

/**
 * Version of what `readMarkdown` (markdown-document.ts) gives the index. It is part of every directory's index
 * fingerprint, so an index another version wrote is read again, every directory once. 3: count each fenced identifier
 * once per document (akm#1284). It stays as published while an older akm may share the index (`AkmAdapter.version`
 * says why): since 0.10.261214 documents are read by a Markdown parser and the links in their text are indexed, and
 * `INDEX_FILING` (indexer/index-filing.ts) has the index of unchanged files rebuilt for it.
 */
export const CONTENT_PROJECTION_VERSION = 3;

/** At or above this length a token with a digit reads as a key or hash, not a name. */
const TOKEN_LIKE_MIN_LENGTH = 20;

/**
 * The searchable identifiers of one line of a code block, without its literal
 * values (akm#1260). Code holds the names agents look for (functions,
 * classes, CLI flags, config keys, environment variable names, paths) and
 * also example secrets, so it keeps names and drops values:
 *
 * - a quoted string survives only as a key (`"name":`) or an absolute path;
 *   every other quoted literal is dropped;
 * - the value of an assignment (`KEY=value`, `key: value`, `"key": value`,
 *   `Authorization: Bearer token`) is dropped unless it is a dotted code
 *   reference (`process.env.CI`); the name stays;
 * - long token-like strings with digits (keys, hashes) are dropped, base64
 *   included: its `/`, `+` and `=` do not cut it into short kept pieces;
 * - camelCase, snake_case, dotted and dashed names also add their parts.
 *
 * Numbers, punctuation and operators never reach the result.
 */
export function fencedCodeIdentifiers(line: string): string {
  const cleaned = line
    .replace(
      /(["'`])((?:\\.|(?!\1).)*)\1(\s*:)?/g,
      (match: string, _quote: string, body: string, colon: string | undefined, offset: number) => {
        // Keep a key's colon when an unquoted value follows, so the assignment rule below drops that value.
        if (colon) return /^\s*["'`]/.test(line.slice(offset + match.length)) ? ` ${body} ` : ` ${body}: `;
        return /^\/[\w./-]+$/.test(body) ? ` ${body} ` : " ";
      },
    )
    .replace(
      /([A-Za-z_][A-Za-z0-9_.-]*\s*[:=]\s*)((?:[Bb]earer|[Bb]asic|[Tt]oken|[Dd]igest)\s+\S+|\S+)/g,
      (_match, name: string, value: string) =>
        /^[!(]*[A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*)+[()\]}]*[,;]?$/.test(value) ? `${name} ${value}` : name,
    )
    // Base64 is one token: its `/`, `+` and `=` would otherwise cut a key body into short pieces that are kept.
    .replace(/(?<![\w.-])[A-Za-z0-9+/=]{20,}(?![\w.-])/g, (run) =>
      /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run) ? " " : run,
    );
  const words: string[] = [];
  for (let token of cleaned.match(/--?[A-Za-z][A-Za-z0-9-]*|[A-Za-z_][A-Za-z0-9_.-]*/g) ?? []) {
    token = token.replace(/[.-]+$/, "");
    const bare = token.replace(/^-+/, "");
    if (bare.length < 2) continue;
    if (bare.length >= TOKEN_LIKE_MIN_LENGTH && /\d/.test(bare)) continue;
    words.push(token);
    const parts = bare.split(/[_.-]|(?<=[a-z0-9])(?=[A-Z])/).filter((part) => part.length > 1);
    if (parts.length > 1) words.push(...parts);
  }
  return words.join(" ");
}

// Fragment text is intentionally not an IndexDocument field. IndexDocument is
// an adapter/search payload boundary; this is an internal, derived index input
// that is persisted separately by the entries repository for deterministic FTS
// rebuilds. The WeakMap follows the already-read document through recognition
// without making safe body bytes observable through public payloads.
const markdownFragmentContentByEntry = new WeakMap<IndexDocument, string>();
const markdownFragmentProjectionEntries = new WeakSet<IndexDocument>();

export function setMarkdownFragmentContent(entry: IndexDocument, content: string | undefined): void {
  markdownFragmentProjectionEntries.add(entry);
  if (content) markdownFragmentContentByEntry.set(entry, content);
}

export function getMarkdownFragmentContent(entry: IndexDocument): string | undefined {
  return markdownFragmentContentByEntry.get(entry);
}

export function hasMarkdownFragmentContent(entry: IndexDocument): boolean {
  return markdownFragmentProjectionEntries.has(entry);
}
