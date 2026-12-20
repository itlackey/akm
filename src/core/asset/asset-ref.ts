// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { UsageError } from "../errors";

/** Stable bundle name (workspace identity); the optional ref prefix. */
export type BundleId = string;

/** `"[<bundle>//]<concept-id>"` — the ref grammar. */
export type ItemRef = string;

// ── Validation ──────────────────────────────────────────────────────────────

const REF_FORM_HINT =
  "Refs use the form [bundle//]conceptId, e.g. `akm show knowledge/guide.md` or `akm show skills/deploy`.";

function validateName(name: string): void {
  if (!name) throw new UsageError("Empty asset name.", "MISSING_REQUIRED_ARGUMENT");
  if (name.includes("\0")) throw new UsageError("Null byte in asset name.", "PATH_ESCAPE_VIOLATION", REF_FORM_HINT);
  if (/^[A-Za-z]:/.test(name))
    throw new UsageError("Windows drive path in asset name.", "PATH_ESCAPE_VIOLATION", REF_FORM_HINT);

  const slashName = name.replace(/\\/g, "/");
  if (slashName === ".." || slashName.startsWith("../")) {
    throw new UsageError("Path traversal in asset name.", "PATH_ESCAPE_VIOLATION", REF_FORM_HINT);
  }
  if (slashName.split("/").some((seg) => seg === "." || seg === "..")) {
    throw new UsageError("Asset name cannot contain relative path segments.", "PATH_ESCAPE_VIOLATION", REF_FORM_HINT);
  }
  const normalized = path.posix.normalize(slashName);
  if (path.posix.isAbsolute(normalized))
    throw new UsageError("Absolute path in asset name.", "PATH_ESCAPE_VIOLATION", REF_FORM_HINT);
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new UsageError("Path traversal in asset name.", "PATH_ESCAPE_VIOLATION", REF_FORM_HINT);
  }
}

function normalizeName(name: string): string {
  return path.posix.normalize(name.replace(/\\/g, "/"));
}

// ── Bundle-scoped ref grammar ──────────────────────────────────────────────────
//
// The identity is `[<bundle>//]<concept-id>[#<fragment>]` (path identity;
// `type` is not part of identity). This is the only ref grammar.
//
//   - `bundle`   — workspace bundle slug; the OPTIONAL prefix. Short refs
//                  (no `bundle//`) resolve to the containing bundle.
//                  Charset excludes `:`/`.`/`#`/`/` and whitespace so a
//                  `bundle//conceptId` token is lexically distinct from a URL
//                  (whose scheme carries a `:` before `//`) and so the
//                  first `//` unambiguously bounds the bundle.
//   - `conceptId`— OKF concept id = path within the bundle − ext;
//                  `/`-separated, NFC-normalized, byte-wise case-sensitive
//                  Reuses `validateName`'s traversal/null-byte/
//                  drive-letter guards. `#` is reserved for the fragment.
//   - `fragment` — the export `#fragment` selector (optional).

export interface BundleRef {
  /** Workspace bundle slug; `undefined` = short form (resolves to the containing bundle). */
  bundle?: string;
  /** OKF concept id = path within bundle − ext; `/`-separated, NFC, byte-wise case-sensitive. */
  conceptId: string;
  /** Export `#fragment` selector (optional). */
  fragment?: string;
}

/**
 * Bundle slug charset: non-empty, and excluding `:`/`.`/`#`/`/`
 * plus whitespace. Excluding `:`/`.` is what keeps `bundle//conceptId` lexically
 * distinguishable from a URL in prose; excluding `/` is what makes the first
 * `//` an unambiguous bundle boundary; excluding `#` reserves it for fragments.
 */
const BUNDLE_SLUG_RE = /^[^\s:.#/]+$/;

/**
 * True when `s` is a legal bundle slug (charset: non-empty,
 * no `:`/`.`/`#`/`/` or whitespace). Exported for input boundaries that need
 * to distinguish bundle-qualified refs from source locators.
 */
export function isBundleSlug(s: string): boolean {
  return BUNDLE_SLUG_RE.test(s);
}

/**
 * Body-ref recognition (prose): the FULLY-QUALIFIED anchored form ONLY
 * (`<bundle>//<concept-id>[#<fragment>]` — the short form is never
 * recognized in prose). `g`/`m` for scanning; group 1 = the whole ref token.
 *
 * The leading `//` must be preceded by a bundle slug, so a URL (`https://…`,
 * `//cdn.example.com/…`) never matches: a scheme carries a `:` before `//`
 * (excluded from the slug), and a scheme-relative `//host` has no slug before
 * its `//` at all. The bundle-slug charset here additionally excludes the prose
 * boundary punctuation (brackets/parens/quotes/backtick/comma/angle) so a
 * leading boundary char (e.g. the `[` of a markdown link) is not absorbed into
 * the slug. The concept segment reuses the same terminator charset as the
 * body-ref scan (whitespace/quotes/brackets/comma/nl), and admits `/`,
 * `.`, and a trailing `#fragment`. Its last character is never sentence
 * punctuation (`.;:!?`), so a ref that ends a sentence stops before the period.
 */
export const BUNDLE_REF_RE = /(?:^|[\s`"'(,[])([^\s:.#/`"'()[\],<>]+\/\/[^\s"'`)\]>,\n]*[^\s"'`)\]>,\n.;:!?])/gm;

/** NFC-normalize + traversal/null-byte/drive-letter guard + path-normalize a concept id. */
function normalizeConceptId(raw: string): string {
  const nfc = raw.normalize("NFC");
  if (nfc.includes("#")) {
    throw new UsageError("`#` is reserved for the export fragment in a concept id.", "MISSING_REQUIRED_ARGUMENT");
  }
  validateName(nfc);
  return normalizeName(nfc);
}

/**
 * Build a fully-qualified (or short) bundle ref string from its components.
 *
 * Examples:
 *   makeBundleRef(undefined, "knowledge/http-caching")   → "knowledge/http-caching"
 *   makeBundleRef("core", "knowledge/http-caching")      → "core//knowledge/http-caching"
 *   makeBundleRef("core", "skills/review", "usage")      → "core//skills/review#usage"
 */
export function makeBundleRef(bundle: string | undefined, conceptId: string, fragment?: string): string {
  const normalized = normalizeConceptId(conceptId);
  let out = normalized;
  if (bundle) {
    if (!BUNDLE_SLUG_RE.test(bundle)) {
      throw new UsageError(
        `Invalid bundle slug "${bundle}". A bundle slug may not contain ':', '.', '#', '/', or whitespace.`,
        "MISSING_REQUIRED_ARGUMENT",
      );
    }
    out = `${bundle}//${normalized}`;
  }
  if (fragment) out = `${out}#${fragment}`;
  return out;
}

/**
 * The ref of an asset an adapter holds: `<bundle>//<conceptId>`, with the concept id its adapter gave. It is formatted,
 * not checked as input, so a file whose name is no valid concept id (`guide#section.md`) still lists, indexes and lints
 * under it and never stops a walk of its bundle.
 */
export function heldAssetRef(bundle: string, conceptId: string): string {
  return `${bundle}//${conceptId}`;
}

/**
 * Serialize a parsed {@link BundleRef} back to its canonical
 * `[bundle//]conceptId[#fragment]` string form — the single formatter for the
 * 0.9.0 grammar (call this instead of hand-building `${bundle}//${conceptId}`).
 * `bundleRefToString(parseBundleRef(s))` round-trips for any `s` that
 * `parseBundleRef` accepts.
 */
export function bundleRefToString(ref: BundleRef): string {
  return makeBundleRef(ref.bundle, ref.conceptId, ref.fragment);
}

/**
 * Parse a ref string in the 0.9.0 format `[<bundle>//]<concept-id>[#<fragment>]`.
 * The bundle prefix and the export fragment are both optional; the short form
 * (no `bundle//`) leaves `bundle` undefined for the caller to resolve against
 * the containing bundle (§11.1).
 */
export function parseBundleRef(ref: string): BundleRef {
  const trimmed = ref.trim();
  if (!trimmed) throw new UsageError("Empty ref.", "MISSING_REQUIRED_ARGUMENT");

  let bundle: string | undefined;
  let body = trimmed;

  const boundary = trimmed.indexOf("//");
  if (boundary >= 0) {
    bundle = trimmed.slice(0, boundary);
    body = trimmed.slice(boundary + 2);
    if (!bundle) throw new UsageError("Empty bundle in ref.", "MISSING_REQUIRED_ARGUMENT");
    if (!BUNDLE_SLUG_RE.test(bundle)) {
      throw new UsageError(
        `Invalid bundle slug "${bundle}" in ref "${trimmed}". A bundle slug may not contain ':', '.', '#', '/', or whitespace.`,
        "MISSING_REQUIRED_ARGUMENT",
      );
    }
  }

  // Export fragment: everything after the first `#` in the concept body.
  let fragment: string | undefined;
  const hash = body.indexOf("#");
  if (hash >= 0) {
    fragment = body.slice(hash + 1) || undefined;
    body = body.slice(0, hash);
  }

  if (!body) {
    throw new UsageError(
      `Invalid ref "${trimmed}". Expected [bundle//]conceptId, e.g. knowledge/guide or core//skills/review`,
      "MISSING_REQUIRED_ARGUMENT",
    );
  }

  const conceptId = normalizeConceptId(body);
  return { bundle: bundle || undefined, conceptId, fragment };
}
