<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { apiPost, ApiError, appHref, saveContent } from "./client";
  import { documentTitle, libraryRead } from "./library-model";
  import { parseFilesHref } from "./library-files-model";
  import { clearDraft, draftKey, readDraft, setUnsaved, storeDraft } from "./drafts";
  import type { FrontmatterRead, PropertyChange, Source, TextCheck } from "./types";
  import PropertiesForm from "./PropertiesForm.svelte";
  import Markdown from "./Markdown.svelte";
  import Diff from "./Diff.svelte";
  import { plural } from "./format";
  import { explain } from "./messages";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import AssetHeader from "./ui/AssetHeader.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import { navigate } from "./navigation";
  import { nameOpened, workspace } from "./state/workspace.svelte";
  let {
    ref = "",
    file = undefined,
    returnTo = "/library/search",
    cancelHref = "",
    readingHref = "",
    crumbs,
    name,
    onSaved = undefined,
  }: {
    ref?: string;
    file?: { bundle: string; path: string };
    returnTo?: string;
    cancelHref?: string;
    readingHref?: string;
    name: string;
    /** The way back. */
    crumbs: { label: string; href: string }[];
    onSaved?: (ref: string, unchanged: boolean, saved?: { bundle: string; file: string }) => void | Promise<void>;
  } = $props();
  /** `live`: the properties as fields and the document as it reads. `source`: the whole file as text. */
  type View = "live" | "source" | "preview";
  let source = $state<Source | null>(null),
    latest = $state<Source | null>(null),
    draft = $state(""),
    failure = $state<unknown>(null),
    // akm's remarks on a save that went through.
    remarks = $state(""),
    busy = $state(false),
    loaded = $state(false),
    chosen = $state<View>("live"),
    /** The view that is written in, also while Preview is open. */
    writing = $state<Exclude<View, "preview">>("live");
  const tabs = $state<Partial<Record<View, HTMLButtonElement>>>({});
  let controller = new AbortController();
  let alive = true;
  let recovered = $state(false),
    retained = $state(false),
    // Blank lines between the properties and the text. They are kept, and are not a line of the document.
    lead = $state(0),
    // akm's list of what the links in the saved text open, for Preview.
    links = $state<Record<string, string>>({}),
    discarding = $state(false),
    comparing = $state(false);
  let initialDraft = "";
  let editorHeading = $state<HTMLElement>(),
    messages = $state<HTMLDivElement>();
  let textarea = $state<HTMLTextAreaElement>();
  // Loaded when a document opens for editing: it is larger than the rest of the Library.
  let MarkdownEditor = $state.raw<typeof import("./MarkdownEditor.svelte").default>();
  // akm's reading of the frontmatter (the form) and its check of the text that would be saved (the findings).
  let properties = $state<FrontmatterRead | null>(null),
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
    readFrom = "";
  const sourceParams = $derived<Record<string, string>>(file ? { bundle: file.bundle, file: file.path } : { ref });
  // akm says whether this is a Markdown file (`documents.frontmatter`).
  const markdown = $derived(properties?.markdown === true);
  const documentHref = $derived(
    "/library/asset?ref=" + encodeURIComponent(ref) + "&returnTo=" + encodeURIComponent(returnTo),
  );
  const backHref = $derived(cancelHref || (returnTo.startsWith("/library/files") ? returnTo : documentHref));
  const where = $derived(source?.bundle && source.file ? { bundle: source.bundle, path: source.file } : null);
  // The form edits the frontmatter through akm and the Markdown editor holds the body. As text, the whole file is in one
  // plain box, as is a file that is not Markdown or whose properties akm cannot read.
  const readable = $derived(markdown && !!properties && !properties.error);
  const formMode = $derived(readable && writing === "live");
  const bodyStart = $derived((properties?.bodyStart ?? 0) + lead);
  // The Markdown editor stays, unseen, with the text it had while the file is open as text: it keeps its undo that way.
  let written: string | null = null;
  const body = $derived(formMode ? (written = draft.slice(bodyStart)) : written);
  const views = $derived<{ id: View; label: string }[]>([
    ...(markdown ? [{ id: "live" as const, label: "Write" }] : []),
    { id: "source", label: markdown ? "Markdown" : "Source" },
    { id: "preview", label: "Preview" },
  ]);
  const view = $derived(chosen === "live" && !formMode ? "source" : chosen);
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
  const key = () => draftKey({ file, ref });
  nameOpened(() => (source && !file ? documentTitle({ ref, content: source.content }) : ""));
  function persist() {
    retained = true;
    setUnsaved(true);
    storeDraft(key(), { draft, baseRevision: source?.revision, baseContent: source?.content });
  }
  async function initialize() {
    busy = true;
    failure = null;
    setUnsaved(false);
    try {
      const opening = libraryRead("/desktop/document", sourceParams, controller.signal);
      const code = import("./MarkdownEditor.svelte");
      const read = await opening;
      if (!read.file) throw new ApiError(read.fileError?.message ?? "", read.fileError?.code);
      source = read.file;
      links = (read.asset && !read.asset.redacted && read.asset.links) || {};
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
          }
          setUnsaved(true);
        }
      }
      // akm's reading of the text is known before the editor opens, so what the box holds never changes under the person.
      await analyze();
      countLead();
      ({ default: MarkdownEditor } = await code);
      // Together: the editor may put the caret in its text as it opens.
      loaded = true;
      busy = false;
      recovered = retained;
      await tick();
      if (matchMedia("(width < 48rem)").matches) editorHeading?.focus();
    } catch (e) {
      if ((e as Error).name !== "AbortError") failure = e;
    } finally {
      busy = false;
    }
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
      if (Array.isArray(result.warnings) && result.warnings.length) {
        remarks = result.warnings.join(" ");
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
        if (readingHref) params.set("readingFrom", readingHref);
        await navigate(`/library/files?${params}`);
      }
    } catch (e) {
      if (writeCompleted) remarks = `The saved file could not open. ${(e as Error).message}`;
      else if (e instanceof ApiError && e.code === "ASSET_CONTENT_CHANGED") {
        try {
          latest = await libraryRead("/desktop/file", sourceParams);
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
    const content = source?.content.replace(/\r\n?/g, "\n") ?? initialDraft;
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
    editorHeading?.focus();
  }
  async function tabKey(event: KeyboardEvent) {
    const at = views.findIndex((entry) => entry.id === view),
      last = views.length - 1;
    const to = { ArrowLeft: Math.max(0, at - 1), ArrowRight: Math.min(last, at + 1), Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    // The editor brings a caret it had back when its mode changes, which would take the focus from the tabs.
    getSelection()?.removeAllRanges();
    await openView(views[to].id);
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
      apiPost("/documents/check", { ...where, content: toSave(source!) }),
    ]);
    if (run !== analysisRun || !alive) return;
    // A reading that failed leaves the last one, which still says where the body starts.
    if (front.status === "fulfilled") {
      properties = front.value;
      readFrom = content;
      // As text until the person goes back to Write, so that the box never changes under the cursor.
      if (properties.error && writing === "live") {
        writing = "source";
        if (chosen === "live") chosen = "source";
      }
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
    chosen = next;
    if (next !== "preview") writing = next;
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
    controller.abort();
  });
</script>

<!-- An asset that is gone has nothing to read: its message names the search instead. -->
{#snippet toRead()}<a class="btn btn-secondary" href={appHref(ref ? documentHref : backHref)}>Open to read</a>{/snippet}

{#snippet line(at: number | null | undefined)}{#if at}<button type="button" class="btn-link" onclick={() => jumpTo(at)}
      >Line {at}</button
    >{/if}{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -- the fields inside take the focus; this only hears Ctrl+S. -->
<div class="document-page document-editor" onkeydown={editorKey}>
  <div class={["document-columns", { "with-rail": hasRail, fills: !markdown }]}>
    <div class="document-head">
      <AssetHeader
        title={name}
        type={properties?.type ?? (loaded ? "file" : null)}
        bundle={source?.bundle ?? file?.bundle ?? ref.split("//")[0]}
        {crumbs}
        bind:heading={editorHeading}
      />
      <div class="messages" tabindex="-1" bind:this={messages}>
        {#if failure}<ErrorBlock
            title={!loaded
              ? "This file could not open for editing"
              : pending.size
                ? "This property could not be set. The draft is kept."
                : "Your changes were not saved. The draft is kept."}
            error={failure}
            children={loaded || explain(failure).href ? undefined : toRead}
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
      {#if loaded}<div class="segmented" role="tablist" tabindex="-1" aria-label="Editor view" onkeydown={tabKey}>
          {#each views as entry (entry.id)}{@const refused = entry.id === "live" && !!properties?.error}<button
              type="button"
              role="tab"
              id="editor-{entry.id}-tab"
              aria-controls={entry.id === "preview" ? "editor-preview" : "editor-write"}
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
        <a class="btn btn-secondary" href={appHref(backHref)}>{retained ? "Close" : "Cancel"}</a>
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
          <div hidden={view === "preview"} role="tabpanel" id="editor-write" aria-labelledby="editor-{writing}-tab">
            {#if body !== null}<div hidden={!formMode}>
                <MarkdownEditor
                  value={body}
                  {theme}
                  disabled={busy}
                  onChange={(value, held) => {
                    if (!formMode) return;
                    draft = draft.slice(0, bodyStart) + value;
                    // A new empty line at the end, where the caret is put to write, is no change yet.
                    if (retained || held || draft.trimEnd() !== source!.content.replace(/\r\n?/g, "\n").trimEnd())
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
          <div hidden={view !== "preview"} role="tabpanel" id="editor-preview" aria-labelledby="editor-preview-tab">
            <Markdown
              content={draft}
              bodyStart={properties?.bodyStart ?? 0}
              {ref}
              bundle={where?.bundle ?? ""}
              {links}
            />
          </div>
        </fieldset>{:else if !failure}<Loading label="Opening the editor…" rows={10} />{/if}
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
  .document-head > :global(.page-header) {
    margin-block-end: var(--space-3);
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
