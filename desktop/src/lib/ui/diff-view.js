// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// @ts-nocheck -- presentation code copied from AKM: DOM string building, not type-checked here.
// The proposal diff on the proposal page: side by side or inline, built from diff.js's aligned rows.
//
// Like every page module this builds markup with `html` (so file text is escaped) and writes it with `mount`.
// The layout is Diff.svelte's choice; the controls of the unchanged runs are wired by addEventListener on the region
// this render created.

import { buildDiff, newFileRows, splitLines } from "./diff.js";
import { html, mount } from "./lib.js";

// ---- unified text (the fallback) -------------------------------------------

function unifiedLines(unified) {
  return unified.split("\n").map((line) => {
    let cls = "ctx";
    if (line.startsWith("+++") || line.startsWith("---")) cls = "meta";
    else if (line.startsWith("@@")) cls = "hunk";
    else if (line.startsWith("+")) cls = "add";
    else if (line.startsWith("-")) cls = "del";
    return html`<span class="dl ${cls}">${line === "" ? " " : line}</span>`;
  });
}

function unifiedView(unified, note) {
  return html`${note ? html`<p class="muted small">${note}</p>` : ""}<pre class="diff">${unifiedLines(unified ?? "")}</pre>`;
}

/** The lines of a file that leaves, from the unified text akm gives for one; null for any other diff. */
function leavingLines(unified) {
  const [from = "", to = "", hunk = "", ...lines] = (unified ?? "").split("\n");
  const leaves = from.startsWith("--- ") && to.startsWith("+++ /dev/null") && hunk.startsWith("@@ ");
  return leaves && lines.every((line) => line.startsWith("-")) ? lines.map((line) => line.slice(1)) : null;
}

// ---- rows ------------------------------------------------------------------

function code(cell) {
  return cell.marks
    ? cell.marks.map(([text, changed]) => (changed ? html`<mark class="w">${text}</mark>` : text))
    : cell.text;
}

const SIGN = { ctx: " ", del: "-", add: "+" };
const SPOKEN = { ctx: "", del: "Removed: ", add: "Added: " };

/** The sign drawn for the eye, and the word said for a screen reader (a lone "+" or "-" is read as nothing or "dash"). */
function sign(kind) {
  return html`<span class="sign" aria-hidden="true">${SIGN[kind]}</span>${SPOKEN[kind] ? html`<span class="sr-only">${SPOKEN[kind]}</span>` : ""}`;
}

/**
 * Parts to a flat list of `{ row }` and `{ gap, count }`; an expanded gap contributes its rows, and its first row is
 * marked `revealed` when it is the gap just opened, so focus can land on it.
 */
function items(parts, expanded, opened) {
  const out = [];
  parts.forEach((part, index) => {
    if (part.type === "gap" && !expanded.has(index)) out.push({ gap: index, count: part.rows.length });
    else {
      part.rows.forEach((row, at) => {
        out.push({ row, revealed: part.type === "gap" && index === opened && at === 0 });
      });
    }
  });
  return out;
}

function gapButton(item) {
  return html`<button type="button" class="gap-btn" data-gap="${item.gap}">Show ${item.count} unchanged lines</button>`;
}

function sideRow(cell, kind, revealed = false) {
  if (!cell)
    return html`<div class="drow fill" aria-hidden="true"><span class="ln"></span><span class="sign"></span><span class="code"></span></div>`;
  return html`<div class="drow ${kind}" ${revealed ? html`data-revealed tabindex="-1"` : ""}><span class="ln">${cell.n}</span>${sign(kind)}<span class="code">${code(cell)}</span></div>`;
}

function sidePane(title, list, side) {
  const rows = list.map((item) => {
    if (item.gap !== undefined) {
      return side === "left"
        ? html`<div class="drow gap">${gapButton(item)}</div>`
        : html`<div class="drow gap" aria-hidden="true"><span class="gap-label">${item.count} unchanged lines</span></div>`;
    }
    const { row } = item;
    const kind = row.kind === "ctx" ? "ctx" : side === "left" ? "del" : "add";
    return sideRow(row[side], kind, item.revealed && side === "left");
  });
  return html`<div class="sbs-pane" role="group" aria-label="${title}"><div class="sbs-head" aria-hidden="true">${title}</div>${rows}</div>`;
}

/** Two panes on one grid: a wrapped line makes its row as high in both, so the versions stay in step. */
function sideBySide(list, labels) {
  return html`<div class="sbs" style="--rows: ${list.length + 1}">${sidePane(labels.before, list, "left")}${sidePane(labels.after, list, "right")}</div>`;
}

/** Inline order: a changed block lists its removed lines, then its added lines. */
function inlineList(list) {
  const out = [];
  let pending = [];
  const flush = () => {
    for (const row of pending) if (row.left) out.push({ kind: "del", old: row.left.n, now: null, cell: row.left });
    for (const row of pending) if (row.right) out.push({ kind: "add", old: null, now: row.right.n, cell: row.right });
    pending = [];
  };
  for (const item of list) {
    if (item.gap !== undefined) {
      flush();
      out.push(item);
    } else if (item.row.kind === "ctx") {
      flush();
      out.push({
        kind: "ctx",
        old: item.row.left.n,
        now: item.row.right.n,
        cell: item.row.left,
        revealed: item.revealed,
      });
    } else pending.push(item.row);
  }
  flush();
  return out;
}

function inlineView(list) {
  // A file that is new or leaves has one version, so it has one column of line numbers.
  const compared = list.some((line) => line.gap !== undefined || (line.old !== null && line.now !== null));
  const numbers = (line) =>
    compared
      ? html`<span class="ln">${line.old}</span><span class="ln">${line.now}</span>`
      : html`<span class="ln">${line.now ?? line.old}</span>`;
  const rows = list.map((line) =>
    line.gap !== undefined
      ? html`<div class="drow gap">${gapButton(line)}</div>`
      : html`<div class="drow ${line.kind}" ${line.revealed ? html`data-revealed tabindex="-1"` : ""}>${numbers(line)}${sign(line.kind)}<span class="code">${code(line.cell)}</span></div>`,
  );
  return html`<div class="dcol inline">${rows}</div>`;
}

// ---- the section -----------------------------------------------------------

/**
 * The diff block for `{ before, after, unified, truncated, redacted }`: `markup`, the count of lines `added` and
 * `removed`, and `wire(root)` for the unchanged runs, once `markup` is mounted in `root`. The counts are absent where the
 * two versions could not be lined up; only a `compared` diff has two layouts. `expanded` holds the runs that are open.
 *
 * @returns {{ markup: any, compared: boolean, added?: number, removed?: number, wire?: (root: HTMLElement) => void }}
 */
export function diffSection(
  diff,
  labels = { before: "Current", after: "Suggested" },
  layout = "inline",
  expanded = new Set(),
) {
  const plain = (note) => ({ markup: unifiedView(diff.unified, note), compared: false });
  const tooLarge = "This file is too large to line up here, so the plain diff is shown.";
  if (diff.redacted) return plain("");
  const leaving = diff.truncated ? null : leavingLines(diff.unified);
  if (leaving && typeof diff.after !== "string") {
    const list = leaving.map((text, at) => ({ kind: "del", old: at + 1, now: null, cell: { text } }));
    return { markup: inlineView(list), compared: false, added: 0, removed: leaving.length };
  }
  if (typeof diff.after !== "string" || diff.truncated) return plain(diff.truncated ? tooLarge : "");
  if (typeof diff.before !== "string") {
    // A new asset: the whole file, every line added.
    const parts = [{ type: "hunk", rows: newFileRows(diff.after) }];
    const added = splitLines(diff.after).length;
    return { markup: inlineView(inlineList(items(parts, expanded))), compared: false, added, removed: 0 };
  }
  const model = buildDiff(diff.before, diff.after);
  if (model === null) return plain(tooLarge);
  if (model.same) {
    return {
      markup: html`<p class="muted">No line differs between these versions${diff.before === diff.after ? "" : ", only line endings or the final newline"}.</p>`,
      compared: false,
    };
  }
  const view = (opened) => {
    const list = items(model.parts, expanded, opened);
    return layout === "side" ? sideBySide(list, labels) : inlineView(inlineList(list));
  };
  return {
    markup: html`<div data-diffview>${view()}</div>`,
    compared: true,
    added: model.added,
    removed: model.removed,
    wire(root) {
      const region = root.querySelector("[data-diffview]");
      region.addEventListener("click", (event) => {
        const gap = event.target.closest?.("[data-gap]");
        if (!gap) return;
        const opened = Number(gap.dataset.gap);
        expanded.add(opened);
        mount(region, view(opened));
        // Focus the first line that was revealed, not the region around it.
        region.querySelector("[data-revealed]")?.focus();
      });
    },
  };
}
