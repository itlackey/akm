<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick } from "svelte";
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
  let {
    value,
    mode = "live",
    theme,
    disabled = false,
    onChange,
    onSave,
  }: {
    /** The Markdown to edit. A value that differs from what the editor holds replaces the document and its undo. */
    value: string;
    /** `live` draws the document as it reads; `source` shows its Markdown markers. */
    mode?: "live" | "source";
    theme: "light" | "dark";
    disabled?: boolean;
    onChange: (value: string) => void;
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
    findBar = $state<HTMLDivElement>();
  onMount(() => editor?.on("edit", ({ doc }) => onChange(doc.text)));
  /** Only web and mail links leave the editor; a relative one names a file this page cannot open by address. */
  function follow(url: string) {
    if (/^(https?|mailto):/i.test(url)) window.open(url, "_blank", "noopener");
  }
  /** A diagram's source box holds its text until it loses the focus; what is typed there is unsaved already. */
  function sourceBox(event: Event) {
    if (event.target instanceof HTMLTextAreaElement && editor) onChange(editor.doc.text);
  }
  let arrow = false;
  /** aragonite does not scroll to a list item, or on a phone to any block, that an arrow key takes the caret to. */
  function keepInView({ target }: FocusEvent) {
    // A block taller than that is scrolled line by line as the caret moves in it.
    if (arrow && target instanceof HTMLElement && target.offsetHeight < innerHeight / 2)
      target.scrollIntoView({ block: "nearest" });
  }
  async function key(event: KeyboardEvent) {
    arrow = event.key.startsWith("Arrow");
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
  onpointerdowncapture={() => (arrow = false)}
  onfocusin={keepInView}
  oninput={sourceBox}
>
  <div class="find-bar" bind:this={findBar}></div>
  <Editor
    bind:this={editor}
    source={value}
    presentationMode={mode}
    {theme}
    {plugins}
    scrollMode="host"
    searchBarAnchor={findBar}
    imageLoadPolicy="placeholder"
    onLinkActivate={follow}
    placeholder={(block) => (block.focused && block.editable ? "Type / for blocks" : null)}
  />
</div>

<style>
  /* The editor reads its host's colours, fonts and corners under these names. */
  .markdown-editor {
    --font-editor: var(--font);
    --font-code: var(--mono);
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
  /* The page scrolls the document, so the find bar stays at the top of what is visible. */
  .find-bar {
    position: sticky;
    inset-block-start: 0;
    z-index: 3;
    block-size: 0;
  }
  /* The bar itself shows the focus. */
  .find-bar :global(.search-input) {
    box-shadow: none;
  }
  /* The accent dimmed, as the editor draws a code block's language, is too faint to read. */
  .markdown-editor :global(.md-marker.md-lang) {
    opacity: 1;
  }
  /* The gutter holds the drag handles; a click in it, or below the last line, is the editor's. */
  .markdown-editor :global(.editor) {
    padding-inline: var(--space-5);
    min-block-size: 320px;
    line-height: var(--leading);
  }
</style>
