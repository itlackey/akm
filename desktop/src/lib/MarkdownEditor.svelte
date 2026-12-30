<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick, type ComponentProps } from "svelte";
  import { Editor } from "@voithos-labs/aragonite/svelte";
  import type { EditorInstance } from "@voithos-labs/aragonite";
  import "@voithos-labs/aragonite/styles/editor-theme.css";
  import { admonitions } from "@voithos-labs/aragonite-admonitions";
  import { details } from "@voithos-labs/aragonite-details";
  import { footnotes } from "@voithos-labs/aragonite-footnotes";
  import { highlight } from "@voithos-labs/aragonite-highlight";
  import { highlightJs } from "@voithos-labs/aragonite-highlight/renderer";
  import { mermaid } from "@voithos-labs/aragonite-mermaid";
  import { mermaidRenderer } from "@voithos-labs/aragonite-mermaid/renderer";
  import { slashCommands } from "@voithos-labs/aragonite-slash-commands";
  import Icon from "./Icon.svelte";
  import MoreMenu from "./ui/MoreMenu.svelte";
  let {
    value,
    theme,
    disabled = false,
    onChange,
    onSave,
  }: {
    /** The Markdown to edit. A value that differs from what the editor holds replaces the document and its undo. */
    value: string;
    theme: "light" | "dark";
    disabled?: boolean;
    /** `held`: a box in the editor holds text that `value` does not have yet. */
    onChange: (value: string, held?: boolean) => void;
    /** Ctrl/⌘ S inside the editor. */
    onSave: () => void;
  } = $props();
  // Two of aragonite's plugins would misread akm documents and are left out: `latex` draws "$HOME/$USER" as maths, and
  // `toc` writes "[[toc]]", a wikilink to akm.
  const plugins = [
    highlight({ renderer: highlightJs() }),
    mermaid({ renderer: mermaidRenderer }),
    admonitions,
    details,
    footnotes,
    slashCommands,
  ];
  let editor = $state<EditorInstance>(),
    findBar = $state<HTMLDivElement>(),
    end = $state<HTMLSpanElement>();
  onMount(() => {
    if (/^\s*(#.*)?\s*$/.test(value)) void startWriting();
    const stops = [
      editor?.on("edit", ({ doc }) => onChange(doc.text)),
      editor?.on("selection", ({ selection }) => (caret = selection?.head ?? caret)),
    ];
    return () => stops.forEach((stop) => stop?.());
  });
  /** A document that is only its title is about to be written: the caret starts on a line under it. */
  async function startWriting() {
    if (value.trim() && (await editor?.select(value.trimEnd().length))) editor?.run("block.split");
    else lastBlock()?.focus();
  }
  const lastBlock = () => editor?.element.querySelector<HTMLElement>(".block-host:last-child > [contenteditable]");
  /** aragonite adds an empty line under the text for a click there, also when the last line is an empty one. */
  function below(event: MouseEvent) {
    const last = lastBlock();
    if (!last || last.textContent || !(event.target as Element).matches(".editor-tail-row")) return;
    event.stopPropagation();
    last.focus();
  }
  /** Only web and mail links leave the editor; a relative one names a file this page cannot open by address. */
  function follow(url: string) {
    if (/^(https?|mailto):/i.test(url)) window.open(url, "_blank", "noopener");
  }
  /** A diagram's source box holds its text until it loses the focus; what is typed there is unsaved already. */
  function sourceBox(event: Event) {
    if (event.target instanceof HTMLTextAreaElement && editor) onChange(editor.doc.text, true);
  }
  const PREFIX = { bullet: /^[-*+] (?:\[[ x]\] )?/i, number: /^\d+[.)] /, quote: /^> ?/ };
  /** Makes each selected block a list item or a quote; a line that is one already goes back to plain text. */
  async function prefix(kind: keyof typeof PREFIX) {
    const at = editor?.selection;
    if (!editor || !at) return;
    const text = editor.doc.text,
      starts = new Set<number>();
    for (let from = at.from; ; ) {
      const block = editor.blockAt(from);
      starts.add(text.lastIndexOf("\n", (block?.from ?? from) - 1) + 1);
      const next = text.indexOf("\n", Math.max(from, (block?.to ?? from) - 1)) + 1;
      if (!next || next >= at.to) break;
      from = next;
    }
    const lines = [...starts]
      .map((from) => ({ from, line: text.slice(from, text.indexOf("\n", from) >>> 0) }))
      .filter(({ line }) => line.trim() || starts.size === 1)
      .map(({ from, line }) => ({ from: from + line.length - line.trimStart().length, line: line.trimStart() }));
    const off = lines.every(({ line }) => PREFIX[kind].test(line));
    if (off && kind !== "quote" && editor.run("list.unindent")) return;
    const draft = editor.edit();
    let caret = at.head;
    lines.forEach(({ from, line }, index) => {
      const old =
        (kind === "quote" ? PREFIX.quote : /^(?:[-*+] (?:\[[ x]\] )?|\d+[.)] |#{1,6} )/i).exec(line)?.[0] ?? "";
      const now = off ? "" : { bullet: "- ", number: `${index + 1}. `, quote: "> " }[kind];
      draft.replace({ from, to: from + old.length }, now);
      if (from <= at.head) caret += now.length - old.length;
    });
    await draft.commit({ caret });
    // What was selected still is, so another button can follow.
    if (!at.empty) await editor.select({ anchor: lines[0].from, head: editor.doc.text.length - (text.length - at.to) });
  }
  /** A heading of this level goes back to plain text. */
  function heading(level: number) {
    const at = editor?.selection?.block?.from ?? 0;
    editor?.run("heading.cycle", editor.doc.text.startsWith(`${"#".repeat(level)} `, at) ? 0 : level);
  }
  /** Where the caret was last: the open menu has the focus, and the text has none. */
  let caret = 0;
  /** A block of the menu goes where the caret is, or after the block it is in. */
  async function insert(row: EditorInstance["inserts"][number]) {
    const markdown = typeof row.insert === "string" ? row.insert : row.insert("").markdown;
    if (await editor?.select(caret)) await editor?.edit().insertBelow(markdown).commit();
  }
  /** What has a button of its own is not in the menu as well. */
  const inserts = $derived(
    (editor?.inserts ?? []).filter((row) => !/^(Bulleted list|Numbered list|Quote)$/.test(row.label)),
  );
  const FORMATS: { icon?: ComponentProps<typeof Icon>["name"]; text?: string; label: string; run: () => unknown }[] = [
    { text: "H2", label: "Heading", run: () => heading(2) },
    { text: "H3", label: "Smaller heading", run: () => heading(3) },
    { text: "B", label: "Bold", run: () => editor?.run("format.toggleStrong") },
    { text: "I", label: "Italic", run: () => editor?.run("format.toggleEmphasis") },
    { icon: "code", label: "Code", run: () => editor?.run("format.toggleCode") },
    { icon: "link", label: "Link", run: () => editor?.run("link.openCard") },
    { icon: "bullets", label: "Bulleted list", run: () => prefix("bullet") },
    { icon: "numbers", label: "Numbered list", run: () => prefix("number") },
    { icon: "quote", label: "Quote", run: () => prefix("quote") },
  ];
  let arrow = false;
  /** aragonite does not scroll to a list item, or on a phone to any block, that an arrow key takes the caret to. */
  function keepInView({ target }: FocusEvent) {
    // A block taller than that is scrolled line by line as the caret moves in it.
    if (arrow && target instanceof HTMLElement && target.offsetHeight < innerHeight / 2)
      target.scrollIntoView({ block: "nearest" });
  }
  // The caret is in a list item or a code block, where Tab indents.
  let indents = $state(false),
    // Escape was the last key.
    leaving = false;
  const inIndented = (target: EventTarget | null) =>
    target instanceof Element && target.closest(".list-item-block, .code-block") !== null;
  /**
   * Tab goes on to the next block or control, as in any page. aragonite would write a tab into the text, or add a row to a
   * table. In a list item and a code block it indents, as people expect there; Escape, then Tab, leaves the text from anywhere.
   */
  function tab(event: KeyboardEvent) {
    const { target } = event;
    // An open menu picks its row with Tab, and a field (a link's address, a diagram's source) has its own use for it.
    if (!(target instanceof HTMLElement) || !target.isContentEditable || document.querySelector(".md-menu")) return;
    // The browser then moves on from there.
    if (leaving) (event.shiftKey ? findBar : end)?.focus();
    else if (inIndented(target)) return;
    event.stopPropagation();
  }
  async function key(event: KeyboardEvent) {
    arrow = event.key.startsWith("Arrow");
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) tab(event);
    leaving = event.key === "Escape" || (leaving && event.key === "Shift");
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    // Losing the focus is what writes a diagram's source to the document.
    if (event.target instanceof HTMLTextAreaElement) event.target.blur();
    await tick();
    onSave();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -- the editor inside takes the focus; this only hears its keys. -->
<div
  class="markdown-editor"
  inert={disabled}
  onkeydowncapture={key}
  onpointerdowncapture={() => (arrow = leaving = false)}
  onclickcapture={below}
  onfocusin={(event) => {
    indents = inIndented(event.target);
    keepInView(event);
  }}
  onfocusout={() => (indents = false)}
  oninput={sourceBox}
>
  <div class="formats" role="toolbar" aria-label="Formatting">
    {#each FORMATS as format (format.label)}<button
        type="button"
        class="btn-quiet icon-button"
        aria-label={format.label}
        title={format.label}
        onmousedown={(event) => event.preventDefault()}
        onclick={format.run}
        >{#if format.icon}<Icon name={format.icon} />{:else}<span class={format.text}>{format.text}</span>{/if}</button
      >{/each}
    <MoreMenu label="Insert a block" text="Insert" icon="plus" start>
      {#each inserts as row (row.id)}<button type="button" onclick={() => insert(row)}>{row.label}</button>{/each}
    </MoreMenu>
  </div>
  <div class="find-bar" tabindex="-1" bind:this={findBar}></div>
  <Editor
    bind:this={editor}
    source={value}
    presentationMode="live"
    selectionToolbar={false}
    {theme}
    {plugins}
    scrollMode="host"
    searchBarAnchor={findBar}
    imageLoadPolicy="placeholder"
    onLinkActivate={follow}
    placeholder={(block) => (block.focused && block.editable ? "Type / for blocks" : null)}
  />
  <span tabindex="-1" bind:this={end}></span>
  <div class="help" role="status">
    {#if indents}<p>Tab indents here. To leave the text, press Escape, then Tab.</p>{/if}
  </div>
</div>

<style>
  /* The editor reads its host's colours, fonts and corners under these names. */
  .markdown-editor {
    --font-editor: var(--font);
    --font-code: var(--mono);
    /* What is typed is what is shown: "=>" is no arrow. */
    font-variant-ligatures: none;
    --font-ui: var(--font);
    --editor-font-size: var(--text-m);
    --radius-ui: var(--radius-small);
    --radius-surface: var(--radius);
    --color-bg: var(--surface);
    --color-surface: var(--surface-2);
    --color-text-primary: var(--text);
    --color-text-secondary: var(--text);
    --color-ui-muted: var(--muted);
    --color-ui-dulled: var(--muted);
    --color-accent: var(--accent);
    --color-selection: var(--accent);
    --color-border: var(--border);
    --color-error: var(--fail);
  }
  /* An alert's name is written in its colour, so each is one this page's text is readable in. */
  .markdown-editor :global(.admonition[data-kind="note"]) {
    --adm-accent: var(--accent);
  }
  .markdown-editor :global(.admonition[data-kind="tip"]) {
    --adm-accent: var(--ok);
  }
  .markdown-editor :global(.admonition[data-kind="important"]) {
    --adm-accent: var(--s4);
  }
  .markdown-editor :global(.admonition[data-kind="warning"]) {
    --adm-accent: var(--warn);
  }
  .markdown-editor :global(.admonition[data-kind="caution"]) {
    --adm-accent: var(--fail);
  }
  .formats {
    --control-height: var(--control-height-small);
    display: flex;
    align-items: center;
    gap: var(--space-1);
    margin-block-end: var(--space-3);
    margin-inline: var(--gutter);
    padding-block-end: var(--space-1);
    border-block-end: 1px solid var(--border);
    background: var(--bg);
    & .B {
      font-weight: var(--weight-strong);
    }
    & .I {
      font-style: italic;
    }
  }
  /* The page scrolls the document, so the find bar stays at the top of what is visible. */
  .find-bar {
    position: sticky;
    inset-block-start: 0;
    z-index: 3;
    block-size: 0;
  }
  /* In the corner of what is visible, over the page: it comes and goes with the caret, and nothing moves. */
  .help {
    position: sticky;
    inset-block-end: 0;
    z-index: 2;
    block-size: 0;
    & p {
      position: absolute;
      inset-block-end: 0;
      inset-inline-end: var(--gutter);
      margin: 0;
      padding: var(--space-1) var(--space-2);
      border: 1px solid var(--border);
      border-radius: var(--radius-small);
      background: var(--surface);
      color: var(--muted);
      font-size: var(--text-xs);
    }
  }
  /* No Tab key. */
  @media (hover: none) {
    .help {
      display: none;
    }
  }
  /* The bar itself shows the focus. */
  .find-bar :global(.search-input) {
    box-shadow: none;
  }
  /* The accent dimmed, as the editor draws a code block's language, is too faint to read. */
  .markdown-editor :global(.md-marker.md-lang) {
    opacity: 1;
  }
  /* Its 13px is not a size of the type scale. */
  .markdown-editor :global(:is(.code-rail, .code-lang-search input)) {
    font-size: var(--text-s);
  }
  /* aragonite's own menus look as the application's do (`MoreMenu`). */
  .markdown-editor :global(.md-menu) {
    min-inline-size: 14rem;
    padding: var(--space-1);
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: var(--shadow-menu);
    font: var(--text-s) / var(--leading) var(--font);
    --menu-item-hover: var(--surface-2);
  }
  .markdown-editor :global(.md-menu-item) {
    gap: var(--space-3);
    min-block-size: var(--control-height-small);
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-small);
  }
  .markdown-editor :global(.md-menu-icon > svg) {
    inline-size: 16px;
    block-size: 16px;
  }
  /* The gutter holds the drag handles; a click in it, or below the last line, is the editor's. */
  .markdown-editor {
    --gutter: var(--space-5);
    max-inline-size: calc(var(--text-max) + 2 * var(--gutter));
    margin-inline: calc(-1 * var(--gutter));
  }
  .markdown-editor :global(.editor) {
    display: flex;
    flex-direction: column;
    padding-inline: var(--gutter);
    min-block-size: 320px;
    line-height: var(--leading-text);
  }
  /* The empty page under the text is aragonite's "Add a line below", so a click there starts a new line and does not write
     into the last block. */
  .markdown-editor :global(.editor-tail) {
    flex: 1 0 auto;
    align-items: stretch;
    min-block-size: 34px;
    block-size: auto;
  }
  @media (width < 48rem) {
    .markdown-editor {
      --gutter: var(--space-4);
    }
    /* A block that the caret goes to stops above the bar with Save. */
    .markdown-editor :global([contenteditable]) {
      scroll-margin-block-end: 5rem;
    }
    .markdown-editor :global(.block-drag-handle) {
      inset-inline-start: calc(-1 * var(--gutter));
      inline-size: var(--gutter);
    }
  }
  /* The document looks as it does where it is read (`.md` in ui/components.css). The spaces are padding on each block's
     host, whose border box is what aragonite measures. */
  .markdown-editor :global(.editor) {
    --md-heading-1-size: var(--text-title);
    --md-heading-2-size: var(--text-l);
    --md-heading-3-size: var(--text-m);
    --md-heading-4-size: var(--text-s);
    --md-heading-5-size: var(--text-s);
    --md-heading-6-size: var(--text-s);
    --md-heading-weight: var(--weight-strong);
    --md-inline-code-bg: var(--surface-2);
    --color-bg-secondary: var(--surface-2);
    --syntax-link: var(--link);
    --syntax-url: var(--link);
    --syntax-task-done: var(--muted);
  }
  .markdown-editor :global {
    .block-host[data-block-kind] {
      padding-block: 0 var(--space-3);
    }
    .block-host[data-block-kind="heading"] {
      padding-block: var(--space-3) var(--space-2);
    }
    .block-host[data-block-kind="list"] {
      padding-block-end: calc(var(--space-3) - 2px);
    }
    /* Room for the Add row button. */
    .block-host[data-block-kind="table"] {
      padding-block-end: var(--space-5);
    }
    .block-host:first-child {
      padding-block-start: 0;
    }
    .block-host:last-child,
    .list-item-content .block-host {
      padding-block-end: 0;
    }
    .text-editable-block {
      padding-block: 0;
    }
    .list-item-content .text-editable-block {
      padding-block: 2px;
    }
    .text-editable-block[class*="heading-"] {
      min-block-size: 1lh;
      line-height: var(--leading-tight);
    }
    .heading-1 {
      letter-spacing: var(--tracking-snug);
    }
    strong {
      font-weight: var(--weight-strong);
    }
    .md-link-content,
    .md-autolink {
      text-underline-offset: 2px;
    }
    .inline-code-content {
      padding-block: 1px;
    }
    .paragraph-block .inline-code-content,
    .table-cell .inline-code-content {
      font-size: var(--text-s);
    }
    [class*="heading-"] .inline-code-content {
      font-size: var(--text-s);
    }
    .list-block,
    .blockquote-block {
      margin-block: 0;
    }
    /* A number ends at its text, as the browser sets it in the read document. */
    [data-list-marker="ordered"] > .list-item-marker {
      text-align: end;
    }
    /* Hidden, it would stand on the line's baseline and make a task's line taller than the text's. */
    .task-list-marker {
      vertical-align: top;
    }
    .blockquote-block {
      border-inline-start: 2px solid var(--border-strong);
      color: var(--muted);
    }
    .code-block {
      /* Its border is as wide as the reader's padding is wider. */
      padding: calc(var(--space-3) - 1px) calc(var(--space-4) - 1px);
      font-size: var(--text-s);
      line-height: var(--leading);
    }
    .table-block {
      border: 0;
    }
    .table-cell {
      padding: var(--space-2) var(--space-3);
      border-inline-end: 0;
    }
    .table-row:not(:has(~ .table-row)) .table-cell {
      border-block-end: 0;
    }
    .table-cell:first-of-type {
      padding-inline-start: 0;
    }
    .table-cell:last-of-type {
      padding-inline-end: 0;
    }
    .table-cell[role="columnheader"] {
      color: var(--muted);
      font-weight: var(--weight-medium);
    }
  }
</style>
