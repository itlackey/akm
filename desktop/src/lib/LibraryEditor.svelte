<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { apiPost, ApiError, appHref, saveContent } from "./client";
  import { libraryRead, documentTitle } from "./library-model";
  import { clearDraft, draftKey, readDraft, setUnsaved, storeDraft } from "./drafts";
  import type { Bundle, FrontmatterRead, Json, Source, TextCheck } from "./types";
  import PropertiesForm from "./PropertiesForm.svelte";
  import Markdown from "./Markdown.svelte";
  import Diff from "./Diff.svelte";
  import Icon from "./Icon.svelte";
  import { navigate } from "./navigation";
  import { workspace } from "./state/workspace.svelte";
  let {
    ref = "",
    file = undefined,
    bundles = [],
    query = new URLSearchParams(),
    returnTo = "/library/search",
    cancelHref = "",
    readingHref = "",
    onSaved = undefined,
  }: {
    ref?: string;
    file?: { bundle: string; path: string };
    bundles?: Bundle[];
    query?: URLSearchParams;
    returnTo?: string;
    cancelHref?: string;
    readingHref?: string;
    onSaved?: (ref: string, unchanged: boolean, saved?: { bundle: string; file: string }) => void | Promise<void>;
  } = $props();
  /** `live` and `source` are the Markdown editor's two modes; `source` is also the plain text box. */
  type View = "live" | "source" | "preview";
  let source = $state<Source | null>(null),
    latest = $state<Source | null>(null),
    draft = $state(""),
    error = $state(""),
    busy = $state(false),
    loaded = $state(false),
    chosen = $state<View>("live");
  const tabs = $state<Partial<Record<View, HTMLButtonElement>>>({});
  let controller = new AbortController();
  let alive = true;
  let recovered = $state(false),
    retained = $state(false),
    discarding = $state(false);
  let initialDraft = "";
  let editorHeading = $state<HTMLHeadingElement>(),
    errorBox = $state<HTMLDivElement>();
  let textarea = $state<HTMLTextAreaElement>();
  // Loaded when a document opens for editing: it is larger than the rest of the Library.
  let MarkdownEditor = $state.raw<typeof import("./MarkdownEditor.svelte").default>();
  // akm's reading of the frontmatter (the form) and its check of the text that would be saved (the findings).
  let properties = $state<FrontmatterRead | null>(null),
    propertiesFailure = $state(""),
    textMode = $state(false),
    check = $state<TextCheck | null>(null),
    checkFailure = $state(""),
    blocked = $state<TextCheck | null>(null),
    analysisRun = 0;
  const sourceParams = $derived<Record<string, string>>(file ? { bundle: file.bundle, file: file.path } : { ref });
  // akm says whether this is a Markdown file (`documents.frontmatter`).
  const markdown = $derived(properties?.markdown === true);
  const documentHref = $derived(
    "/library/asset?ref=" + encodeURIComponent(ref) + "&returnTo=" + encodeURIComponent(returnTo),
  );
  const backHref = $derived(cancelHref || (returnTo.startsWith("/library/files") ? returnTo : documentHref));
  const readerHref = $derived(readingHref || query.get("readingFrom") || "");
  const bundleName = $derived(source?.bundle ?? file?.bundle ?? ref.split("//")[0]);
  // What is true of the bundle's Git, from akm's count: files a commit would take now, unknown when akm could not list them.
  const gitNote = $derived.by(() => {
    const git = bundles.find((entry) => entry.name === bundleName)?.git;
    if (!git || git.error) return "";
    return git.uncommitted === null || git.uncommitted === undefined
      ? "Uncommitted files: unknown."
      : `${git.uncommitted} ${git.uncommitted === 1 ? "file" : "files"} uncommitted.`;
  });
  const where = $derived(source?.bundle && source.file ? { bundle: source.bundle, path: source.file } : null);
  // The form edits the frontmatter through akm and the Markdown editor holds the body; Text shows the whole file in a
  // plain text box, as does a file that is not Markdown.
  const formMode = $derived(markdown && !!properties && !properties.error && !textMode);
  const shown = $derived(formMode && properties ? draft.slice(properties.bodyStart) : draft);
  const views = $derived<{ id: View; label: string }[]>([
    ...(formMode ? [{ id: "live" as const, label: "Write" }] : []),
    { id: "source", label: markdown ? "Markdown" : "Source" },
    { id: "preview", label: "Preview" },
  ]);
  const view = $derived(chosen === "live" && !formMode ? "source" : chosen);
  const systemDark = new MediaQuery("(prefers-color-scheme: dark)");
  const theme = $derived(
    workspace.theme === "dark" || (workspace.theme !== "light" && systemDark.current) ? "dark" : "light",
  );
  const key = () => draftKey({ file, ref });
  function persist() {
    retained = true;
    setUnsaved(true);
    storeDraft(key(), { draft, baseRevision: source?.revision, baseContent: source?.content });
  }
  async function initialize() {
    busy = true;
    error = "";
    setUnsaved(false);
    try {
      source = await libraryRead("/desktop/file", sourceParams, controller.signal);
      draft = source.content.replace(/\r\n?/g, "\n");
      initialDraft = draft;
      const stored = readDraft(key());
      if (stored) {
        if (typeof stored.draft === "string") {
          retained = true;
          draft = stored.draft;
          if (source && typeof stored.baseRevision === "string" && stored.baseRevision !== source.revision) {
            latest = source;
            source = {
              ...source,
              revision: stored.baseRevision,
              content: typeof stored.baseContent === "string" ? stored.baseContent : source.content,
            };
            error = "The source changed while this draft was closed. Review the newer version before saving.";
          }
          setUnsaved(true);
        }
      }
      // What the box holds (the body, or the whole file) is known before the editor opens, so it never changes under the person.
      await analyze();
      ({ default: MarkdownEditor } = await import("./MarkdownEditor.svelte"));
      loaded = true;
      recovered = retained;
      await tick();
      if (matchMedia("(width < 48rem)").matches) editorHeading?.focus();
    } catch (e) {
      if ((e as Error).name !== "AbortError") error = (e as Error).message;
    } finally {
      busy = false;
    }
  }
  async function save(reviewed = false, anyway = false) {
    if (busy || !retained || (latest && !reviewed)) return;
    const base = reviewed ? latest : source;
    if (!base) return;
    busy = true;
    error = "";
    let writeCompleted = false;
    try {
      // akm checks the text that is about to be written. A text it could not read as the asset stops here; one it could
      // not check at all is saved and said so by the findings beside the editor.
      if (where && !anyway) {
        try {
          const verdict = await apiPost("/documents/check", { ...where, content: toSave(base) });
          check = verdict;
          checkFailure = "";
          if (!verdict.readable) {
            blocked = verdict;
            return;
          }
        } catch (cause) {
          checkFailure = (cause as Error).message;
        }
      }
      blocked = null;
      const content = toSave(base);
      const result = await apiPost("/desktop/file/save", { ...sourceParams, revision: base.revision, content });
      // Leaving an in-flight writer must not redirect or clear a newer editor's unsaved state.
      if (!alive) return;
      writeCompleted = true;
      source = { ...base, content, revision: result.revision };
      latest = null;
      clearDraft(key());
      setUnsaved(false);
      retained = false;
      recovered = false;
      if (Array.isArray(result.warnings) && result.warnings.length) {
        error = "Saved. AKM reports: " + result.warnings.join(" ");
        return;
      }
      const savedRef = result.ref ?? ref;
      const savedBundle = result.bundle ?? where?.bundle,
        savedFile = result.file ?? where?.path;
      if (onSaved)
        await onSaved(
          savedRef,
          !!result.unchanged,
          savedBundle && savedFile ? { bundle: savedBundle, file: savedFile } : undefined,
        );
      else {
        const params = new URLSearchParams(returnTo.startsWith("/library/files") ? (returnTo.split("?")[1] ?? "") : "");
        params.set("ref", savedRef);
        params.set("open", "1");
        params.set("saved", result.unchanged ? "unchanged" : "1");
        if (readerHref) params.set("readingFrom", readerHref);
        await navigate(`/library/files?${params}`);
      }
    } catch (e) {
      error = writeCompleted
        ? `The write completed, but the saved document could not be opened. ${(e as Error).message}`
        : (e as Error).message;
      if (e instanceof ApiError && e.code === "ASSET_CONTENT_CHANGED") {
        try {
          latest = await libraryRead("/desktop/file", sourceParams);
        } catch (e) {
          error += ` ${(e as Error).message}`;
        }
      }
    } finally {
      busy = false;
      if (error && alive) {
        await tick();
        errorBox?.focus();
      }
    }
  }
  async function discard() {
    if (latest) {
      source = latest;
      latest = null;
      error = "";
    }
    draft = source?.content ?? initialDraft;
    clearDraft(key());
    setUnsaved(false);
    retained = false;
    recovered = false;
    discarding = false;
    await tick();
    editorHeading?.focus();
  }
  async function keepEditing() {
    discarding = false;
    await tick();
    tabs[view]?.focus();
  }
  async function tabKey(event: KeyboardEvent) {
    const at = views.findIndex((entry) => entry.id === view),
      last = views.length - 1;
    const to = { ArrowLeft: Math.max(0, at - 1), ArrowRight: Math.min(last, at + 1), Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    // The editor brings a caret it had back when its mode changes, which would take the focus from the tabs.
    getSelection()?.removeAllRanges();
    chosen = views[to].id;
    await tick();
    tabs[view]?.focus();
  }
  function setShown(value: string) {
    draft = formMode && properties ? draft.slice(0, properties.bodyStart) + value : value;
  }
  /** The text that would be written: what the check and the save are both given. */
  const toSave = (base: Source) => saveContent(base.content, draft);
  async function analyze() {
    if (!where) return;
    const run = ++analysisRun;
    const [front, checked] = await Promise.allSettled([
      apiPost("/documents/frontmatter", { ...where, content: draft }),
      apiPost("/documents/check", { ...where, content: toSave(source!) }),
    ]);
    if (run !== analysisRun || !alive) return;
    properties = front.status === "fulfilled" ? front.value : null;
    propertiesFailure = front.status === "rejected" ? front.reason.message : "";
    check = checked.status === "fulfilled" ? checked.value : null;
    checkFailure = checked.status === "rejected" ? checked.reason.message : "";
  }
  async function applyChange(change: { key: string; value?: Json; remove?: true }) {
    try {
      const result = await apiPost("/documents/apply-frontmatter", { content: draft, changes: [change] });
      draft = result.content;
      if (properties) properties = { ...properties, bodyStart: result.bodyStart };
      error = "";
      persist();
      await analyze();
    } catch (cause) {
      error = (cause as Error).message;
    }
  }
  /** Put the cursor on a line of the file: the whole file is in the box in Text. */
  async function jumpTo(line: number) {
    textMode = true;
    chosen = "source";
    await tick();
    const area = textarea;
    if (!area) return;
    const offset =
      draft
        .split("\n")
        .slice(0, line - 1)
        .join("\n").length + (line > 1 ? 1 : 0);
    area.focus();
    area.setSelectionRange(offset, offset);
  }
  function editorKey(event: KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    void save();
  }
  // The form and the findings follow the text a moment after it stops changing.
  $effect(() => {
    void draft;
    if (!loaded) return;
    const timer = setTimeout(() => void analyze(), 400);
    return () => clearTimeout(timer);
  });
  onMount(initialize);
  onDestroy(() => {
    alive = false;
    controller.abort();
  });
</script>

<div class="editor-header">
  <h1 bind:this={editorHeading} tabindex="-1">
    {file ? file.path.split("/").at(-1) : source ? documentTitle({ ref, content: source.content }) : "Opening editor…"}
  </h1>
  <div class="editor-return">
    <a href={appHref(backHref)}
      ><Icon name="arrow-left" size={16} />{backHref.startsWith("/library/files")
        ? "Back to file"
        : "Back to document"}</a
    >
  </div>
</div>
{#if error}<div class="notice notice-warn" role="alert" tabindex="-1" bind:this={errorBox}>
    {error}{loaded && retained ? " Your draft is retained." : ""}{#if !loaded && (ref || file)}<p>
        <a href={appHref(ref ? documentHref : backHref)}>Open read-only</a> · Refresh the index if the source no longer matches.
      </p>{/if}
  </div>{/if}
{#if loaded}<form
    class="editor-form"
    class:grows={formMode || !!latest}
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <fieldset class="editor-fields" disabled={busy}>
      <div class="editor-toolbar">
        <div class="editor-tabs" role="tablist" tabindex="-1" aria-label="Editor view" onkeydown={tabKey}>
          {#each views as entry (entry.id)}<button
              type="button"
              role="tab"
              id="editor-{entry.id}-tab"
              aria-controls={entry.id === "preview" ? "editor-preview" : "editor-write"}
              aria-selected={view === entry.id}
              tabindex={view === entry.id ? 0 : -1}
              bind:this={tabs[entry.id]}
              onclick={() => (chosen = entry.id)}>{entry.label}</button
            >{/each}
        </div>
        <button class="save-action" disabled={busy || !!latest || !retained}>{busy ? "Saving…" : "Save changes"}</button
        >
      </div>
      <div class="editor-status">
        <div>
          <span role="status"
            >{retained
              ? recovered
                ? "Restored unsaved draft · kept in this window"
                : "Unsaved changes · kept in this window"
              : "No unsaved changes"}</span
          ><span class="save-policy">{bundleName} · Saves to the file. {gitNote}</span>
        </div>
        {#if retained}<button type="button" class="discard-action quiet" onclick={() => (discarding = true)}
            >Discard draft…</button
          >{/if}
      </div>
      {#if discarding}<div class="notice" role="alert">
          <p>Discard this unsaved draft? Your saved asset will not change.</p>
          <div class="btn-row">
            <button type="button" class="btn-secondary" onclick={keepEditing}>Keep editing</button><button
              type="button"
              class="btn-danger"
              onclick={discard}>Discard draft</button
            >
          </div>
        </div>{/if}
      {#if blocked}<div class="notice notice-warn" role="alert">
          <p class="reason">
            <strong>Not saved.</strong> akm could not read this as an asset: {blocked.unreadable?.reason}{blocked
              .unreadable?.line
              ? ` (line ${blocked.unreadable.line})`
              : ""}
          </p>
          <div class="btn-row">
            <button type="button" class="btn-secondary" onclick={() => (blocked = null)}>Keep editing</button><button
              type="button"
              class="btn-danger"
              onclick={() => save(!!latest, true)}>Save anyway</button
            >
          </div>
        </div>{/if}
      {#if markdown}<div class="properties-switch" role="group" aria-label="Frontmatter view">
          <button
            type="button"
            class="quiet"
            aria-pressed={!textMode}
            aria-disabled={!properties || properties.error ? "true" : undefined}
            onclick={async () => {
              await analyze();
              if (properties && !properties.error) textMode = false;
            }}>Fields</button
          ><button type="button" class="quiet" aria-pressed={textMode} onclick={() => (textMode = true)}>Text</button>
          {#if propertiesFailure}<span class="muted small">Fields are not available: {propertiesFailure}</span
            >{:else if properties?.error}<span class="muted small" role="status"
              >The frontmatter cannot be read as fields: {properties.error.reason}{properties.error.line
                ? ` (line ${properties.error.line})`
                : ""}. Edit it as text.</span
            >{/if}
        </div>
        {#if formMode && properties}<PropertiesForm {properties} disabled={busy} onChange={applyChange} />{/if}{/if}
      <div class="editor-columns">
        <div
          hidden={view === "preview"}
          role="tabpanel"
          id="editor-write"
          aria-labelledby={view === "live" ? "editor-live-tab" : "editor-source-tab"}
        >
          {#if formMode}<MarkdownEditor
              value={shown}
              mode={view === "source" ? "source" : "live"}
              {theme}
              disabled={busy}
              onChange={(value) => {
                setShown(value);
                persist();
              }}
              onSave={() => void save()}
            />{:else}<label
              ><span class="sr-only"
                >{markdown ? "Markdown source, including optional frontmatter" : "Text source"}</span
              ><textarea
                bind:this={textarea}
                class="source-editor"
                name="content"
                value={shown}
                rows="24"
                spellcheck={markdown}
                oninput={(event) => {
                  setShown(event.currentTarget.value);
                  persist();
                }}
                onkeydown={editorKey}></textarea></label
            >{/if}
        </div>
        <div hidden={view !== "preview"} role="tabpanel" id="editor-preview" aria-labelledby="editor-preview-tab">
          {#if markdown}<Markdown content={draft} bodyStart={properties?.bodyStart ?? 0} {ref} />{:else}<pre
              class="code">{draft}</pre>{/if}
        </div>
        <aside class="findings" aria-label="Checks">
          {#if checkFailure}<p class="muted small">akm could not check this text: {checkFailure}</p>
          {:else if check}
            {#if check.unreadable}<p class="notice notice-warn reason">
                akm could not read this as an asset: {check.unreadable.reason}
                {#if check.unreadable.line}<button
                    type="button"
                    class="text-action"
                    onclick={() => jumpTo(check!.unreadable!.line!)}>Line {check.unreadable.line}</button
                  >{/if}
              </p>{/if}
            {#if check.findings.length || check.warnings.length}<ul class="plain">
                {#each [...check.findings, ...check.warnings] as finding}<li>
                    {#if finding.line}<button type="button" class="text-action" onclick={() => jumpTo(finding.line!)}
                        >Line {finding.line}</button
                      >{/if}
                    <strong>{finding.issue}</strong>: {finding.detail}
                  </li>{/each}
              </ul>{:else}<p class="muted small">akm found no problems.</p>{/if}
          {/if}
        </aside>
      </div>
    </fieldset>
  </form>{/if}
{#if latest}<section class="notice notice-warn conflict">
    <h3>A newer version exists</h3>
    <p>
      Your draft is retained. Compare the live source, incorporate anything needed, then save your reviewed version
      against the new revision.
    </p>
    <Diff before={latest.content} after={draft} afterLabel="Your retained draft" /><button
      disabled={busy}
      onclick={() => save(true)}>Save reviewed version</button
    >
  </section>{/if}

<style>
  .editor-header {
    display: flex;
    justify-content: space-between;
    align-items: start;
    gap: var(--space-5);
    margin-bottom: var(--space-4);
  }
  .editor-header h1 {
    font-size: var(--text-title);
    line-height: 1.25;
    letter-spacing: var(--tracking-snug);
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .editor-header h1[tabindex="-1"]:focus {
    outline: none;
  }
  /* The title wraps; the return link keeps its line and its place beside it. */
  .editor-return {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    justify-content: end;
    gap: var(--space-2) var(--space-4);
    font-size: var(--text-s);
  }
  .editor-return a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) 0;
    white-space: nowrap;
  }
  .reason {
    white-space: pre-line;
  }
  .editor-columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-4);
  }
  .findings {
    font-size: var(--text-s);
  }
  .findings ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: var(--space-2);
  }
  .properties-switch {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-2);
    margin: var(--space-3) 0 var(--space-2);
  }
  .properties-switch button[aria-pressed="true"] {
    background: var(--accent-bg);
    color: var(--accent);
  }
  @media (width >= 64rem) {
    .editor-columns {
      grid-template-columns: minmax(0, 1fr) 280px;
    }
  }
  .editor-form {
    margin: 0;
  }
  .editor-fields {
    border: 0;
    margin: 0;
    padding: 0;
    min-inline-size: 0;
  }
  .editor-toolbar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-2) var(--space-4);
  }
  .editor-tabs {
    display: flex;
    gap: var(--space-1);
    background: var(--surface-2);
    border-radius: var(--radius-xs);
    padding: var(--space-1);
  }
  .editor-tabs {
    justify-self: start;
  }
  .editor-tabs button {
    background: none;
    border: 1px solid transparent;
    color: var(--muted);
    font-size: var(--text-s);
    min-height: var(--control-height, 40px);
    padding: var(--space-1) var(--space-3);
  }
  .editor-tabs button[aria-selected="true"] {
    border-color: var(--border);
    background: var(--surface);
    color: var(--text);
  }
  .save-action {
    grid-column: 2;
    grid-row: 1;
    white-space: nowrap;
    font-size: var(--text-s);
    min-height: var(--control-height, 40px);
    padding: var(--space-2) var(--space-4);
  }
  .editor-status {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-3) 0;
    color: var(--muted);
    font-size: var(--text-xs);
    line-height: 1.5;
  }
  .editor-status > div {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-4);
  }
  .discard-action {
    background: none;
    border: 0;
    color: var(--muted);
    font-size: var(--text-xs);
    padding: var(--space-2) 0;
    font-weight: 400;
    white-space: nowrap;
  }
  .discard-action:hover {
    color: var(--text);
    text-decoration: underline;
  }
  .save-policy {
    color: var(--muted);
  }
  .editor-fields [role="tabpanel"] > label {
    display: block;
  }
  .source-editor {
    display: block;
    inline-size: 100%;
    font-family: var(--mono);
    font-size: var(--text-s);
    line-height: 1.75;
    min-height: 440px;
    height: calc(100dvh - 390px);
    padding: var(--space-2) 0;
    border: 0;
    border-radius: 0;
    resize: vertical;
    background: var(--surface);
    box-shadow: none;
  }
  .source-editor:focus-visible {
    outline: var(--focus-ring);
    outline-offset: 6px;
  }
  #editor-preview {
    max-width: 76ch;
    padding-top: var(--space-4);
    font-size: var(--text-m);
    line-height: 1.75;
  }
  #editor-preview :global(.md) {
    padding: 0;
    border: 0;
    background: none;
  }
  #editor-preview :global(blockquote) {
    border-inline-start: 2px solid var(--border-strong);
    padding: var(--space-2) var(--space-4);
    margin: var(--space-5) 0;
    color: var(--muted);
  }
  /* Beside the folder tree the editor fills the pane: the text area takes the height the header leaves and scrolls its
     own text, so the pane itself does not scroll. */
  @media (width >= 48rem) {
    .editor-form,
    .editor-fields,
    #editor-write:not([hidden]) {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-block-size: 0;
    }
    .editor-columns {
      flex: 1;
      min-block-size: 0;
      grid-template-rows: minmax(0, 1fr);
    }
    /* With the properties above it, or a newer version below, the body takes the height it needs and the pane scrolls. */
    .editor-form.grows {
      flex: none;
    }
    .editor-form.grows .editor-columns {
      flex: none;
      grid-template-rows: auto;
    }
    .findings {
      overflow: auto;
    }
    #editor-write:not([hidden]) > label {
      display: flex;
      flex: 1;
      min-block-size: 0;
    }
    .source-editor {
      flex: 1;
      height: auto;
      min-block-size: 240px;
      resize: none;
    }
    #editor-preview:not([hidden]) {
      flex: 1;
      min-block-size: 0;
      overflow: auto;
    }
  }
  @media (width < 48rem) {
    .editor-header {
      flex-direction: column;
      gap: var(--space-1);
      margin-bottom: var(--space-3);
    }
    .editor-header h1 {
      font-size: var(--text-title);
    }
    .editor-toolbar {
      gap: var(--space-2);
    }
    .editor-tabs button {
      padding-inline: var(--space-2);
      font-size: var(--text-xs);
    }
    .save-action {
      padding-inline: var(--space-3);
    }
    .source-editor {
      height: auto;
      min-height: 420px;
    }
    .editor-status {
      flex-wrap: wrap;
      gap: var(--space-1);
      padding: var(--space-2) 0;
    }
    .editor-status > div {
      gap: var(--space-1) var(--space-3);
    }
    .editor-return {
      justify-content: start;
    }
  }
  @media (width < 48rem) {
    .editor-toolbar {
      grid-template-columns: 1fr;
    }
    .save-action {
      grid-row: 2;
      grid-column: 1;
      justify-self: start;
    }
    .editor-return {
      gap: var(--space-1) var(--space-3);
    }
  }
</style>
