<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy, tick, untrack } from "svelte";
  import type { Snippet } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { api, apiPost, ApiError, type PostResult, saveContent } from "./client";
  import { clearDraft, draftKey, readDraft, setUnsaved, storeDraft } from "./drafts";
  import type { FrontmatterRead, PropertyChange, Source, TextCheck } from "./types";
  import PropertiesForm from "./PropertiesForm.svelte";
  import Diff from "./Diff.svelte";
  import { plural } from "./format";
  import { explain } from "./messages";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import Unread from "./ui/Unread.svelte";
  import { editorCode } from "./state/library.svelte";
  import { workspace } from "./state/workspace.svelte";
  let {
    ref = "",
    opened,
    front,
    lost,
    href,
    header,
    onSaved,
  }: {
    /** The asset's ref; left out for a file that is not an asset. */
    ref?: string;
    /** The file as the page has read it, and akm's reading of its properties. */
    opened: Source;
    front: FrontmatterRead | null;
    /** Why the page can no longer read the file. */
    lost: unknown;
    /** The page, to read. */
    href: string;
    header: Snippet;
    /** The file was written. The page reads it again, and shows it unless akm has a remark on it. */
    onSaved: (saved: PostResult<"/desktop/file/save">) => Promise<void>;
  } = $props();
  /** `live`: the properties as fields and the document as it reads. `source`: the whole file as text. */
  type View = "live" | "source";
  let source = $state<Source>(untrack(() => opened)),
    latest = $state<Source | null>(null),
    draft = $state(untrack(() => opened.content.replace(/\r\n?/g, "\n"))),
    failure = $state<unknown>(null),
    // akm's remarks on a save that went through.
    remarks = $state(""),
    busy = $state(false),
    // A stored draft is put back, with akm's reading of it.
    restored = $state(false),
    writing = $state<View>("live");
  const tabs = $state<Partial<Record<View, HTMLButtonElement>>>({});
  let alive = true;
  let recovered = $state(false),
    retained = $state(false),
    // Blank lines between the properties and the text. They are kept, and are not a line of the document.
    lead = $state(0),
    discarding = $state(false),
    comparing = $state(false);
  let root = $state<HTMLDivElement>(),
    messages = $state<HTMLDivElement>();
  let textarea = $state<HTMLTextAreaElement>();
  const MarkdownEditor = $derived(editorCode.current?.default);
  const loaded = $derived(restored && !!MarkdownEditor);
  // akm's reading of the frontmatter (the form) and its check of the text that would be saved (the findings).
  let properties = $state<FrontmatterRead | null>(untrack(() => front)),
    propertiesFailure = $state<unknown>(null),
    check = $state<TextCheck | null>(null),
    checkFailure = $state<unknown>(null),
    blocked = $state<TextCheck | null>(null),
    analysisRun = 0;
  // Property edits that are not in the text yet. akm writes them into it, one request at a time.
  const pending = new Map<string, PropertyChange>();
  let sent: PropertyChange[] = [],
    applying = Promise.resolve(),
    applyTimer: ReturnType<typeof setTimeout> | undefined,
    discards = $state(0),
    // The text `properties` was read from, and the check is of.
    readFrom = untrack(() => draft);
  const sourceParams = $derived<Record<string, string>>(
    ref ? { ref } : { bundle: source.bundle ?? "", file: source.file ?? "" },
  );
  // akm says whether this is a Markdown file (`documents.frontmatter`).
  const markdown = $derived(properties?.markdown === true);
  const where = $derived(source.bundle && source.file ? { bundle: source.bundle, path: source.file } : null);
  // The form edits the frontmatter through akm and the Markdown editor holds the body. As text, the whole file is in one
  // plain box, as is a file that is not Markdown or whose properties akm cannot read.
  const readable = $derived(markdown && !!properties && !properties.error);
  const formMode = $derived(readable && writing === "live");
  const bodyStart = $derived((properties?.bodyStart ?? 0) + lead);
  // The Markdown editor stays, unseen, with the text it had while the file is open as text: it keeps its undo that way.
  let written: string | null = null;
  const body = $derived(formMode ? (written = draft.slice(bodyStart)) : written);
  const view = $derived<View>(formMode ? "live" : "source");
  // The date is akm's to write (`akm lint --fix` adds it), so the form does not ask for it and nobody has to solve this here.
  const findings = $derived(
    [...(check?.findings ?? []), ...(check?.warnings ?? [])].filter((finding) => finding.issue !== "missing-updated"),
  );
  // The same reason as for the properties is said once, there.
  const unreadable = $derived(
    check?.unreadable && check.unreadable.reason !== properties?.error?.reason ? check.unreadable : undefined,
  );
  const hasRail = $derived(loaded && (formMode || !!findings.length || !!unreadable || !!checkFailure));
  const phone = new MediaQuery("(width < 48rem)");
  const systemDark = new MediaQuery("(prefers-color-scheme: dark)");
  const theme = $derived(
    workspace.theme === "dark" || (workspace.theme !== "light" && systemDark.current) ? "dark" : "light",
  );
  // The page read the file again, and it has changed: an editor nobody has typed in has the text it has now. With
  // something typed both are kept, to compare.
  $effect.pre(() => {
    const now = opened,
      read = front;
    untrack(() => {
      if (busy) return;
      const changed = now.revision !== source.revision;
      if (retained) latest = changed ? now : null;
      if (retained || !changed) return;
      source = now;
      readFrom = draft = now.content.replace(/\r\n?/g, "\n");
      properties = read;
      discards++;
      countLead();
      void analyze();
    });
  });
  const key = () => draftKey(ref ? { ref } : { file: { bundle: source.bundle ?? "", path: source.file ?? "" } });
  function persist() {
    retained = true;
    setUnsaved(true);
    storeDraft(key(), { draft, baseRevision: source.revision, baseContent: source.content });
  }
  async function initialize() {
    setUnsaved(false);
    const stored = readDraft(key());
    if (typeof stored?.draft === "string") {
      retained = recovered = true;
      draft = stored.draft;
      if (typeof stored.baseRevision === "string" && stored.baseRevision !== source.revision) {
        latest = source;
        source = { ...source, revision: stored.baseRevision, content: stored.baseContent ?? source.content };
      }
      setUnsaved(true);
      // akm's reading of the text is known before the editor opens, so what the box holds never changes under the person.
      await analyze();
    } else void analyze();
    countLead();
    restored = true;
  }
  async function save(reviewed = false, anyway = false) {
    if (busy || !retained) return;
    // The other version is looked at first.
    if (latest && !reviewed) return compare();
    failure = null;
    // What was last typed into a property is part of what is saved. A change akm refuses stops the save, and says so.
    while (pending.size && !failure && alive) await applyProperties();
    if (pending.size) {
      await tick();
      messages?.focus();
    }
    if (pending.size || busy || !alive) return;
    const base = reviewed ? latest : source;
    if (!base) return;
    busy = true;
    remarks = "";
    let writeCompleted = false;
    try {
      // akm checks the text that is about to be written. A text it could not read as the asset stops here; one it could
      // not check at all is saved and said so by the findings beside the editor.
      if (where && !anyway) {
        try {
          const verdict = await apiPost("/documents/check", { ...where, content: toSave(base) });
          check = verdict;
          checkFailure = null;
          if (!verdict.readable) {
            blocked = verdict;
            return;
          }
        } catch (cause) {
          checkFailure = cause;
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
      comparing = false;
      clearDraft(key());
      setUnsaved(false);
      retained = false;
      recovered = false;
      remarks = (result.warnings ?? []).join(" ");
      await onSaved(result);
    } catch (e) {
      if (writeCompleted) remarks = `The saved file could not open. ${(e as Error).message}`;
      else if (e instanceof ApiError && e.code === "ASSET_CONTENT_CHANGED") {
        try {
          latest = await api("/desktop/file", sourceParams);
        } catch (cause) {
          failure = cause;
        }
      } else failure = e;
    } finally {
      busy = false;
      if ((failure || remarks || latest) && alive) {
        await tick();
        messages?.focus();
      }
    }
  }
  async function compare() {
    comparing = true;
    await tick();
    messages?.focus();
  }
  async function discard() {
    pending.clear();
    clearTimeout(applyTimer);
    discards++;
    failure = null;
    comparing = false;
    if (latest) {
      source = latest;
      latest = null;
    }
    // The text and akm's reading of it change together: where the body starts in one is wrong for the other.
    const content = source.content.replace(/\r\n?/g, "\n");
    const front = where && (await apiPost("/documents/frontmatter", { ...where, content }).catch(() => null));
    draft = content;
    properties = front;
    countLead();
    void analyze();
    clearDraft(key());
    setUnsaved(false);
    retained = false;
    recovered = false;
    // The page behind an open dialog cannot take focus.
    discarding = false;
    await tick();
    root?.querySelector<HTMLElement>(".page-header [tabindex]")?.focus();
  }
  async function tabKey(event: KeyboardEvent) {
    const to = ({ ArrowLeft: "live", Home: "live", ArrowRight: "source", End: "source" } as const)[event.key as "Home"];
    if (!to) return;
    event.preventDefault();
    // The editor brings a caret it had back when its mode changes, which would take the focus from the tabs.
    getSelection()?.removeAllRanges();
    await openView(to);
    tabs[view]?.focus();
  }
  function countLead() {
    lead = draft.slice(properties?.bodyStart ?? 0).match(/^\n*/)![0].length;
  }
  /** The text that would be written: what the check and the save are both given. */
  const toSave = (base: Source) => saveContent(base.content, draft);
  async function analyze() {
    if (!where) return;
    const run = ++analysisRun,
      content = draft;
    const [front, checked] = await Promise.allSettled([
      // The first reading came with the file.
      properties && content === readFrom ? properties : apiPost("/documents/frontmatter", { ...where, content }),
      apiPost("/documents/check", { ...where, content: toSave(source) }),
    ]);
    if (run !== analysisRun || !alive) return;
    // A reading that failed leaves the last one, which still says where the body starts.
    if (front.status === "fulfilled") {
      properties = front.value;
      readFrom = content;
      // As text until the person goes back to Write, so that the box never changes under the cursor.
      if (properties.error) writing = "source";
    }
    propertiesFailure = front.status === "rejected" ? front.reason : null;
    check = checked.status === "fulfilled" ? checked.value : null;
    checkFailure = checked.status === "rejected" ? checked.reason : null;
  }
  /** A property was edited. The draft is unsaved from this keystroke on; akm writes the change into the text a moment later. */
  function changeProperty(change: PropertyChange) {
    const written = [...(properties?.entries ?? []), ...sent].some((entry) => entry.key === change.key);
    // Emptied before akm wrote it: there is nothing to remove from the text.
    if (change.remove && !written) pending.delete(change.key);
    else pending.set(change.key, change);
    failure = null;
    persist();
    clearTimeout(applyTimer);
    applyTimer = setTimeout(() => void applyProperties(), 250);
  }
  function applyProperties() {
    clearTimeout(applyTimer);
    applying = applying.then(async () => {
      if (!pending.size || !properties || !alive) return;
      const run = discards,
        from = properties.bodyStart;
      sent = [...pending.values()];
      try {
        const result = await apiPost("/documents/apply-frontmatter", { content: draft, changes: sent });
        if (run !== discards || !alive) return;
        // Only the properties come from akm's answer: the text below them may have been typed in meanwhile.
        draft = result.content.slice(0, result.bodyStart) + draft.slice(from);
        properties = { ...properties, bodyStart: result.bodyStart };
        for (const change of sent) if (pending.get(change.key) === change) pending.delete(change.key);
        persist();
        await analyze();
      } catch (cause) {
        // The edit stays, so that a save cannot leave it out.
        if (run === discards && alive) failure = cause;
      } finally {
        sent = [];
      }
    });
    return applying;
  }
  async function openView(next: View) {
    if (next === "live" && writing === "source") {
      // The fields and the document are made from akm's reading of the text as it is now.
      do await analyze();
      while (alive && !propertiesFailure && readFrom !== draft);
      if (!readable || propertiesFailure) return;
      countLead();
    } else if (writing === "live") {
      await applyProperties();
      // akm refused what was typed into a property, and says so.
      if (pending.size) return;
    }
    writing = next;
    await tick();
  }
  async function asText() {
    await openView("source");
    // The properties are at its top.
    textarea?.setSelectionRange(0, 0);
    textarea?.focus();
  }
  /** Put the cursor on a line of the file, which is whole in the text box. */
  async function jumpTo(line: number) {
    await openView("source");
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
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s" || event.defaultPrevented) return;
    event.preventDefault();
    void save();
  }
  // The form and the findings follow the text a moment after it stops changing.
  $effect(() => {
    if (!loaded || draft === readFrom) return;
    const timer = setTimeout(() => void analyze(), 400);
    return () => clearTimeout(timer);
  });
  onMount(initialize);
  onDestroy(() => {
    alive = false;
    clearTimeout(applyTimer);
  });
</script>

{#snippet line(at: number | null | undefined)}{#if at}<button type="button" class="btn-link" onclick={() => jumpTo(at)}
      >Line {at}</button
    >{/if}{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -- the fields inside take the focus; this only hears Ctrl+S. -->
<div class="document-page document-editor" bind:this={root} onkeydown={editorKey}>
  <div class={["document-columns", { "with-rail": hasRail, fills: !markdown }]}>
    <div class="document-head">
      {@render header()}
      <div class="messages" tabindex="-1" bind:this={messages}>
        {#if lost}<ErrorBlock title="This file could not be read again. Your text is still here." error={lost} />{/if}
        {#if failure}<ErrorBlock
            title={pending.size
              ? "This property could not be set. The draft is kept."
              : "Your changes were not saved. The draft is kept."}
            error={failure}
          />{/if}
        {#if remarks}<div role="alert">
            <Notice tone="warn" title="Saved, with a warning"><p>{remarks}</p></Notice>
          </div>{/if}
        {#if latest}<section class="notice notice-warn conflict" aria-label="Newer version">
            <p role="alert"><strong>This file changed while you were editing. Your text is safe.</strong></p>
            {#if comparing}<div class="comparison">
                <Diff before={latest.content} after={draft} beforeLabel="The file now" afterLabel="Your draft" />
              </div>
              <div class="btn-row">
                <button type="button" class="btn-secondary" onclick={() => (comparing = false)}>Keep editing</button
                ><button type="button" disabled={busy} onclick={() => save(true)}
                  >{busy ? "Saving…" : "Save my version"}</button
                >
              </div>{:else}<div class="btn-row">
                <button type="button" onclick={compare}>Compare and save</button>
              </div>{/if}
          </section>{/if}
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
      </div>
      {#if propertiesFailure}<p class="muted" role="status">
          The properties could not load as fields. {explain(propertiesFailure).message}
        </p>{:else if properties?.error}<p class="warn" role="status" id="properties-reason">
          akm cannot read these properties: {properties.error.reason}
          {@render line(properties.error.line)}
        </p>{/if}
    </div>
    <div class="editor-bar" data-bottom-bar={phone.current ? "" : undefined}>
      {#if loaded && markdown}<div
          class="segmented"
          role="tablist"
          tabindex="-1"
          aria-label="Editor view"
          onkeydown={tabKey}
        >
          {#each [{ id: "live", label: "Write" }, { id: "source", label: "Markdown" }] as const as entry (entry.id)}{const refused =
              $derived(entry.id === "live" && !!properties?.error)}<button
              type="button"
              role="tab"
              id="editor-{entry.id}-tab"
              aria-controls="editor-write"
              aria-selected={view === entry.id}
              aria-disabled={refused ? "true" : undefined}
              aria-describedby={refused ? "properties-reason" : undefined}
              tabindex={view === entry.id ? 0 : -1}
              bind:this={tabs[entry.id]}
              onclick={() => openView(entry.id)}>{entry.label}</button
            >{/each}
        </div>{/if}
      <div class="editor-state">
        <span class="editor-status" role="status"
          >{retained ? (recovered ? "Unsaved draft restored" : "Unsaved changes") : ""}</span
        >
        {#if retained}<button
            type="button"
            class="btn-quiet"
            aria-label="Discard draft…"
            onclick={() => (discarding = true)}>Discard…</button
          >{/if}
      </div>
      <div class="editor-actions">
        <!-- Leaving keeps the draft, so there is nothing to cancel once there is one. -->
        <a class="btn btn-secondary" {href}>{retained ? "Close" : "Cancel"}</a>
        {#if !latest}<button type="button" disabled={busy || !loaded || !retained} onclick={() => save()}
            >{busy && loaded ? "Saving…" : "Save changes"}</button
          >{/if}
      </div>
    </div>
    {#if hasRail}<aside class="rail" aria-label="Properties and checks">
        {#if formMode && properties}{#key discards}<fieldset disabled={busy}>
              <PropertiesForm {properties} onChange={changeProperty} onText={asText} />
            </fieldset>{/key}{/if}
        {#if checkFailure}<p class="muted">akm could not check this text. {explain(checkFailure).message}</p>
        {:else if findings.length || unreadable}<section class="checks" aria-labelledby="editor-checks">
            <h2 id="editor-checks">{plural(findings.length + (unreadable ? 1 : 0), "problem")}</h2>
            <ul class="plain">
              {#if unreadable}<li class="reason">
                  akm could not read this as an asset: {unreadable.reason}
                  {@render line(unreadable.line)}
                </li>{/if}
              {#each findings as finding}<li>
                  {explain(finding.detail).message}
                  {@render line(finding.line)}
                </li>{/each}
            </ul>
          </section>{/if}
      </aside>{/if}
    <div class="document-text">
      {#if loaded}<fieldset disabled={busy}>
          <div
            role={markdown ? "tabpanel" : undefined}
            id="editor-write"
            aria-labelledby={markdown ? `editor-${view}-tab` : undefined}
          >
            {#if body !== null}<div hidden={!formMode}>
                <MarkdownEditor
                  value={body}
                  {theme}
                  disabled={busy}
                  onChange={(value, held) => {
                    if (!formMode) return;
                    draft = draft.slice(0, bodyStart) + value;
                    // A new empty line at the end, where the caret is put to write, is no change yet.
                    if (retained || held || draft.trimEnd() !== source.content.replace(/\r\n?/g, "\n").trimEnd())
                      persist();
                  }}
                  onSave={() => void save()}
                />
              </div>{/if}{#if !formMode}<textarea
                bind:this={textarea}
                class="source-editor"
                name="content"
                aria-label={markdown ? "Markdown, with its properties" : "Text"}
                value={draft}
                rows="24"
                spellcheck={markdown}
                oninput={(event) => {
                  draft = event.currentTarget.value;
                  persist();
                }}></textarea>{/if}
          </div>
        </fieldset>{:else if !MarkdownEditor}<Unread
          answer={editorCode}
          title="The editor could not open"
          label="Opening the editor…"
          rows={10}
        />{/if}
    </div>
  </div>
</div>
<ConfirmDialog
  bind:open={discarding}
  title="Discard this draft?"
  confirm="Discard draft"
  cancel="Keep editing"
  danger
  onconfirm={discard}
/>

<style>
  fieldset {
    min-inline-size: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  /* A file that is no document has all the width. */
  .document-columns.fills {
    max-inline-size: none;
  }
  .document-columns {
    --bar-h: calc(var(--control-height-small) + 2 * var(--space-2));
  }
  /* What is saved, and the button that saves it, stay in view as the page scrolls. */
  .editor-bar {
    --control-height: var(--control-height-small);
    position: sticky;
    inset-block-start: var(--top-inset);
    z-index: 4;
    display: flex;
    grid-area: bar;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    margin-block-end: var(--space-4);
    padding-block: var(--space-2);
    border-block-end: 1px solid var(--border);
    background: var(--bg);
  }
  .editor-state,
  .editor-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .editor-state {
    margin-inline-start: auto;
  }
  .editor-actions {
    /* As wide as "Cancel" when it says "Close". */
    & > a {
      min-inline-size: 5.25rem;
    }
  }
  .editor-status {
    color: var(--muted);
    font-size: var(--text-xs);
  }
  .messages > :global(*) {
    margin-block: 0 var(--space-4);
  }
  .comparison {
    max-block-size: 45vh;
    overflow: auto;
  }
  .reason {
    white-space: pre-line;
  }
  .warn {
    color: var(--warn);
  }
  fieldset + .checks {
    margin-block-start: var(--space-5);
  }
  .checks {
    & h2 {
      margin: 0 0 var(--space-1);
      color: var(--warn);
      font-size: var(--text-s);
    }
    & li {
      padding-block: var(--space-1);
      overflow-wrap: anywhere;
    }
  }
  .source-editor {
    display: block;
    inline-size: 100%;
    min-block-size: 420px;
    padding: 0;
    border: 0;
    border-radius: 0;
    resize: none;
    field-sizing: content;
    background: none;
    box-shadow: none;
    font-family: var(--mono);
    line-height: var(--leading-text);
  }
  .source-editor:focus-visible {
    box-shadow: none;
  }
  /* The bar other forms keep above the sections on a phone. */
  @media (width < 48rem) {
    .document-page {
      padding-block-end: calc(var(--control-height) + 2 * var(--space-3));
    }
    .editor-bar {
      flex-wrap: nowrap;
    }
    /* The lit Save button says it. */
    .editor-status {
      position: absolute;
      clip-path: inset(50%);
    }
    .editor-actions {
      position: fixed;
      inset-inline: 0;
      inset-block-end: var(--bottom-inset);
      z-index: 2;
      padding: var(--space-3) var(--page-inset);
      border-block-start: 1px solid var(--border);
      background: var(--bg);
      box-shadow: var(--shadow-sticky);
      & > :is(a, button) {
        flex: 1;
      }
    }
  }
</style>
