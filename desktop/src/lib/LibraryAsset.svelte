<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import { ApiError, apiPost, appHref, appPath, assetSource, stateUnavailableText, title } from "./client";
  import { documentTitle, headerFacts, libraryRead, undoable } from "./library-model";
  import type { AssetRead, Improvement, SearchHit } from "./library-model";
  import type { FileRequest } from "./library-files-model";
  import type { Bundle, FrontmatterRead, Source } from "./types";
  import { headingId } from "./ui/markdown.js";
  import { nameTitle, plural } from "./format";
  import { explain } from "./messages";
  import { navigate } from "./navigation";
  import { showToast } from "./state/toasts.svelte";
  import Markdown from "./Markdown.svelte";
  import Icon from "./Icon.svelte";
  import AssetHeader from "./ui/AssetHeader.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Properties from "./Properties.svelte";
  import FileDialog from "./FileDialog.svelte";
  import AssetChange from "./AssetChange.svelte";
  import AssetDetails from "./AssetDetails.svelte";
  import AssetFeedback from "./AssetFeedback.svelte";
  import AssetHistory from "./AssetHistory.svelte";
  import AssetRelated from "./AssetRelated.svelte";
  import SensitiveAsset from "./SensitiveAsset.svelte";
  let {
    ref,
    returnTo = "/library/search",
    bundles = [],
    match = null,
    mode = "search",
    filesHref = "",
    editHref = "",
    readingHref = "",
    onLoaded,
    onCompare,
    onComparePair,
    onChanged,
  }: {
    ref: string;
    returnTo?: string;
    bundles?: Bundle[];
    match?: SearchHit | null;
    mode?: "search" | "files";
    /** Another view supplies the way back (project crumbs), so the reader's own link is left out. */
    filesHref?: string;
    editHref?: string;
    readingHref?: string;
    /** The asset was read. */
    onLoaded?: (read: AssetRead) => void;
    /** Compare this asset with one still to be chosen. */
    onCompare?: (ref: string) => void;
    /** Compare these two assets. */
    onComparePair?: (refs: string[]) => void;
    /** The asset was archived, restored, changed or (a sensitive file) rewritten. */
    onChanged?: () => void;
  } = $props();
  // The asset, its own file as it is on disk, and akm's reading of its frontmatter. A failed read is kept with its reason.
  let data = $state<AssetRead | null>(null),
    file = $state<Source | null>(null),
    fileError = $state<unknown>(null),
    properties = $state<FrontmatterRead | null>(null),
    propertiesFailure = $state("");
  let improve = $state<Improvement | null>(null),
    improveNote = $state("");
  let error = $state<unknown>(null),
    archiveError = $state<unknown>(null),
    busy = $state(false);
  let copyRequest = $state<FileRequest | null>(null);
  let more = $state<HTMLElement>(),
    moreTrigger = $state<HTMLButtonElement>();
  let heading = $state<HTMLElement>();
  let outlineOpen = $state(false);
  let controller: AbortController | undefined,
    previous = "";
  // Library stays mounted when another primary section is selected. A top-layer
  // popover must not outlive its route, even when its ancestor becomes hidden.
  afterNavigate(() => {
    if (more?.isConnected && more.matches(":popover-open")) more.hidePopover();
  });
  const query = $derived(page.url.searchParams);
  const canonical = $derived(data?.durableRef ?? ref);
  const level = $derived(mode === "files" ? 2 : 1);
  const below = $derived(level === 1 ? 2 : 3);
  // The view is in the address. `history=1` is how it was asked for before.
  const VIEWS: Record<string, string> = {
    related: "Related",
    history: "History",
    source: "Source",
    details: "Details",
  };
  const view = $derived(query.get("history") === "1" ? "history" : (query.get("view") ?? ""));
  const changing = $derived(view === "change" && Boolean(data?.durableRef && data.actions?.edit.allowed));
  const tab = $derived(changing ? "" : (VIEWS[view] ?? "Read"));
  const tabs = $derived([
    { name: "Read", href: appHref(viewHref("")) },
    ...Object.entries(VIEWS).map(([key, name]) => ({ name, href: appHref(viewHref(key)) })),
  ]);
  /** What akm accepts doing to the asset's file. */
  const allowed = $derived(data?.redacted ? null : data?.actions);
  const pending = $derived(improve?.proposals.filter((p) => p.status === "pending") ?? []);
  const wayBack = $derived(mode === "search" ? [{ label: "Search results", href: appHref(returnTo) }] : []);
  const editorHref = $derived(
    editHref ||
      `/library/edit?ref=${encodeURIComponent(canonical)}&returnTo=${encodeURIComponent(filesHref || returnTo)}&readingFrom=${encodeURIComponent(readingHref || `/library/asset?ref=${encodeURIComponent(canonical)}&returnTo=${encodeURIComponent(returnTo)}`)}`,
  );
  // The page shows the file itself; only an asset with no file in a bundle shows what akm's renderer returned.
  const source = $derived(file ? file.content : data?.location ? "" : assetSource(data?.asset));
  // Where the body starts: akm's reading of the file, or of the text akm's renderer returned for an asset with no file.
  const bodyStart = $derived(file ? (properties?.bodyStart ?? 0) : (data?.bodyStart ?? 0));
  const body = $derived(source.slice(bodyStart));
  const name = $derived(data?.asset ? documentTitle(data.asset) : match ? title(match) : nameTitle(ref));
  const facts = $derived(headerFacts(properties));
  // Until the asset is read, its header keeps the lines and the buttons it will have, so the tabs under it do not move.
  const loading = $derived(!data && !error);
  const linesIn = (text: string) => text.split(/\r\n?|\n/).length;
  // akm counts a heading's line in the text it returned. The file can have more above it: a skill's frontmatter.
  const headings = $derived.by(() => {
    const above = file && data?.asset ? linesIn(source) - linesIn(assetSource(data.asset)) : 0;
    return (data?.headings ?? []).map((found) => ({ ...found, line: found.line + above }));
  });
  // The document's first heading is the title above it, which the page does not say twice.
  const openingTitle = $derived(body.match(/^\s*#[ \t]+([^\n]+)(?:\n|$)/)?.[1]?.trim());
  const titleHeading = $derived(openingTitle === name && headings[0]?.text === openingTitle ? headings[0] : undefined);
  const outline = $derived(headings.filter((found) => found !== titleHeading));
  // A new reference is read before the page updates, so the asset before it is never drawn under the new address.
  $effect.pre(() => {
    if (!ref || ref === previous) return;
    previous = ref;
    untrack(() => void load());
  });
  // The section the address names is scrolled to once the asset is on screen.
  $effect(() => {
    const section = query.get("section");
    if (section && data) void tick().then(() => document.getElementById(headingId(section))?.scrollIntoView());
  });
  /** The address of a view of this asset, on the page it is on now. */
  function viewHref(next: string, params: Record<string, string> = {}) {
    const search = new URLSearchParams(page.url.search);
    for (const key of ["view", "show", "history", "revision", "section", "saved"]) search.delete(key);
    for (const [key, value] of Object.entries({ view: next, ...params })) if (value) search.set(key, value);
    return `${appPath(page.url.pathname)}?${search}`;
  }
  /** Focus that moves out of the open menu closes it, so it is not left open over the control that has focus. */
  function leaveMore(event: FocusEvent) {
    if (!(event.relatedTarget instanceof Node) || more?.contains(event.relatedTarget)) return;
    if (more?.matches(":popover-open")) more.hidePopover();
  }
  /** Everything the page needs is read before any of it is drawn, so what is on screen does not move. */
  async function load() {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    error = null;
    archiveError = null;
    data = null;
    improve = null;
    improveNote = "";
    try {
      const read = await libraryRead("/asset", { ref }, signal);
      const opened = read.redacted || !read.location ? null : await readFile(read.durableRef ?? ref, read.location);
      if (signal.aborted) return;
      file = opened?.file ?? null;
      fileError = opened?.failure ?? null;
      properties = opened?.properties ?? null;
      propertiesFailure = opened?.propertiesFailure ?? "";
      data = read;
      onLoaded?.(read);
      if (!read.redacted) void readImprovement(signal);
    } catch (cause) {
      if (signal.aborted) return;
      error = cause;
    }
    await tick();
    if (signal.aborted || query.get("section")) return;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "nearest" });
  }
  async function readFile(selected: string, { bundle, path }: { bundle: string; path: string }) {
    const opened = { file: null, failure: null, properties: null, propertiesFailure: "" } as {
      file: Source | null;
      failure: unknown;
      properties: FrontmatterRead | null;
      propertiesFailure: string;
    };
    try {
      opened.file = await libraryRead("/desktop/file", { ref: selected });
    } catch (cause) {
      return { ...opened, failure: cause };
    }
    try {
      opened.properties = await apiPost("/documents/frontmatter", { bundle, path, content: opened.file.content });
    } catch (cause) {
      opened.propertiesFailure = (cause as Error).message;
    }
    return opened;
  }
  async function readImprovement(signal: AbortSignal) {
    try {
      const read = await libraryRead("/asset/improve", { ref: canonical }, signal);
      if ("reason" in read) improveNote = stateUnavailableText(read);
      else improve = read;
    } catch (cause) {
      if (!signal.aborted) improveNote = (cause as Error).message;
    }
  }
  /** An answer was recorded: the counts are read again, and the page stays as it is. */
  async function refreshFeedback() {
    const signal = controller?.signal;
    const read = await libraryRead("/asset", { ref: canonical }, signal).catch(() => null);
    if (read && !signal?.aborted) data = read;
  }
  async function copyId() {
    more?.hidePopover();
    try {
      await navigator.clipboard.writeText(canonical);
      showToast({ title: "ID copied" });
    } catch {
      showToast({ kind: "error", title: "The ID could not be copied" });
    }
  }
  /** Archives at once and goes back to where the asset was found, with Undo. */
  async function archive() {
    if (busy || !file || !data?.actions?.retire.allowed) return;
    more?.hidePopover();
    busy = true;
    archiveError = null;
    try {
      const archived = name;
      const { proposalId, warnings } = await apiPost("/asset/retire", { ref: canonical, revision: file.revision });
      const changed = () => onChanged?.();
      undoable(`${archived} archived`, `${archived} restored`, proposalId, changed, warnings.join(" "));
      changed();
      await navigate(returnTo);
    } catch (cause) {
      archiveError = cause;
    } finally {
      busy = false;
    }
  }
  /** The same Copy to… as the tree's: akm's copy into a folder chosen in the folder picker. */
  function beginCopy() {
    const location = data?.location;
    if (!location || !data?.actions?.copy.allowed) return;
    more?.hidePopover();
    copyRequest = {
      kind: "copy",
      bundle: location.bundle,
      path: location.path,
      name: location.path.split("/").at(-1) ?? "",
      actions: data.actions,
      destination: { bundle: location.bundle, path: location.parent },
    };
  }
  async function endCopy(done?: FileRequest, destination?: { bundle: string; path: string }) {
    copyRequest = null;
    if (done && destination) showToast({ title: `${done.name} copied to ${destination.path || destination.bundle}` });
    await tick();
    moreTrigger?.focus();
  }
  async function changed() {
    await navigate(viewHref(""));
    await load();
    onChanged?.();
  }
  /** Beside the document the outline is open; above it, it waits to be asked for. */
  function measureReader(node: HTMLElement) {
    let wide: boolean | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width >= 960;
      if (next !== wide) {
        wide = next;
        outlineOpen = next;
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }
  function assetHref(selected: string) {
    if (mode === "files") {
      const params = new URLSearchParams({ ref: selected, open: "1" });
      if (readingHref) params.set("readingFrom", readingHref);
      return `/library/files?${params}`;
    }
    return `/library/asset?ref=${encodeURIComponent(selected)}&returnTo=${encodeURIComponent(returnTo)}`;
  }
  onDestroy(() => controller?.abort());
</script>

{#snippet menu()}
  <div class="more-actions">
    <button type="button" class="btn-quiet" bind:this={moreTrigger} popovertarget="asset-actions"
      ><Icon name="more" />More</button
    >
    <div
      id="asset-actions"
      class="action-menu"
      popover="auto"
      role="group"
      aria-label="Asset actions"
      bind:this={more}
      onfocusout={leaveMore}
    >
      {#if mode === "search" && filesHref}<a class="btn" href={appHref(filesHref)}
          ><Icon name="folder" />View in folder</a
        >{/if}
      {#if onCompare}<button type="button" onclick={() => onCompare(canonical)}
          ><Icon name="compare" />Compare with another asset</button
        >{/if}
      <button type="button" onclick={copyId}><Icon name="link" />Copy ID</button>
      {#if allowed}
        <button
          type="button"
          onclick={beginCopy}
          aria-disabled={allowed.copy.allowed ? undefined : "true"}
          aria-describedby={allowed.copy.allowed ? undefined : "copy-reason"}><Icon name="copy" />Copy to…</button
        >{#if !allowed.copy.allowed}<span class="menu-reason" id="copy-reason"
            >{explain(allowed.copy.reason).message}</span
          >{/if}
        <button
          type="button"
          onclick={archive}
          aria-disabled={busy || !allowed.retire.allowed || !file ? "true" : undefined}
          aria-describedby={allowed.retire.allowed ? undefined : "retire-reason"}
          title="Takes it out of the library. You can restore it."><Icon name="archive" />Archive</button
        >{#if !allowed.retire.allowed}<span class="menu-reason" id="retire-reason"
            >{explain(allowed.retire.reason).message}</span
          >{/if}{/if}
    </div>
  </div>
{/snippet}

{#if data?.redacted}{#key canonical}<SensitiveAsset ref={canonical} {level} {onChanged} />{/key}
{:else}
  <AssetHeader
    title={name}
    type={data ? data.asset.type : match?.type}
    bundle={data ? data.bundle || data.asset.origin || "this library" : match?.origin}
    description={data ? facts.description || data.asset.description : match?.description}
    {level}
    id={titleHeading && headingId(titleHeading.slug)}
    crumbs={wayBack}
    edit={data?.actions
      ? {
          href: appHref(editorHref),
          allowed: data.actions.edit.allowed,
          ...(data.actions.edit.allowed ? {} : { reason: explain(data.actions.edit.reason).message }),
        }
      : loading
        ? { href: "", allowed: false }
        : undefined}
    actions={error ? undefined : menu}
    tabs={error ? undefined : tabs}
    tabsLabel="Asset views"
    current={tab}
    bind:heading
  >
    {#if data}
      {#if facts.updated}<span>Updated {facts.updated}</span>{/if}
      {#if facts.tags}<span>Tags: {facts.tags}</span>{/if}
      {#if pending.length}<a href={appHref("/review/" + encodeURIComponent(pending[0].id))}
          >{plural(pending.length, "suggested change")}</a
        >{/if}
    {:else if loading}<span class={["held", { known: match }]}></span>{/if}
  </AssetHeader>
  {#if archiveError}<ErrorBlock title="The asset was not archived" error={archiveError} />{/if}
  {#if error instanceof ApiError && error.status === 404}<Empty text={explain(error).message}
      ><a class="btn btn-secondary" href={appHref("/library/search")}>Search the library</a></Empty
    >
  {:else if error}<ErrorBlock title="This asset could not open" {error} retry={load} />
  {:else if !data}<Loading label="Loading the asset…" rows={10} />
  {:else if changing}<AssetChange
      ref={canonical}
      {name}
      content={source}
      level={below}
      onSaved={changed}
      onUndone={() => {
        void load();
        onChanged?.();
      }}
      onCancel={() => navigate(viewHref(""))}
    />
  {:else if tab === "Related"}{#key canonical}<AssetRelated
        ref={canonical}
        {name}
        level={below}
        map={query.get("show") === "map"}
        onMap={(map) => navigate(viewHref("related", { show: map ? "map" : "" }), true)}
        href={assetHref}
        onCompare={onComparePair}
      />{/key}
  {:else if tab === "History"}<AssetHistory
      ref={canonical}
      revision={query.get("revision") ?? ""}
      href={(revision) => appHref(viewHref("history", { revision }))}
    />
  {:else if tab === "Details"}<AssetDetails
      {data}
      {improve}
      unavailable={improveNote}
      level={below}
      onCopyId={copyId}
    />
  {:else if fileError}<ErrorBlock title="The file could not load" error={fileError} retry={load} />
  {:else if tab === "Source"}<pre class="code source" role="group" aria-label="Source">{source}</pre>
  {:else}
    <Properties {properties} failure={propertiesFailure} />
    <div class="reader" {@attach measureReader}>
      <div class={{ "has-outline": outline.length > 1 }}>
        {#if outline.length > 1}<details class="outline" bind:open={outlineOpen}>
            <summary>On this page</summary>
            <ul class="plain">
              {#each outline as found (found.slug)}<li>
                  <a href={appHref(viewHref("", { section: found.slug }))}>{found.text}</a>
                </li>{/each}
            </ul>
          </details>{/if}
        <section class="document-body" aria-label="Content">
          {#if file && !properties?.markdown}<pre class="code">{file.content}</pre>
          {:else if body.trim()}<Markdown
              content={source}
              {bodyStart}
              omitHeading={name}
              ref={canonical}
              bundle={data.bundle ?? ""}
              links={data.links ?? {}}
              brokenLinks={data.brokenLinks}
              {headings}
            />
          {:else if !source.trim()}<Empty text="This file is empty." />{/if}
          <AssetFeedback
            ref={canonical}
            requireReason={data.feedbackRequireReason}
            historyHref={appHref(viewHref("details"))}
            changeHref={data.durableRef && data.actions?.edit.allowed ? appHref(viewHref("change")) : ""}
            onSaved={refreshFeedback}
          />
        </section>
      </div>
    </div>
  {/if}
{/if}
{#if copyRequest}<FileDialog
    request={copyRequest}
    bundles={bundles.filter((entry) => entry.enabled).map((entry) => entry.name)}
    onDone={(done, _result, destination) => endCopy(done, destination)}
    onCancel={() => endCopy()}
  />{/if}

<style>
  /* The lines that arrive with the asset: its description, and what kind it is and where. A result has told those, so
     only the tags are missing, which stand beside the kind; on a phone each of the three wraps. */
  .held {
    flex: 0 0 100%;
    block-size: calc(2lh + var(--space-1));
    &.known {
      display: none;
    }
  }
  /* Its words, and not its unseen box, end on the margin. */
  .more-actions {
    margin-inline-end: calc(-1 * var(--space-4));
  }
  .more-actions > button {
    anchor-name: --asset-actions;
  }
  .action-menu {
    position: fixed;
    position-anchor: --asset-actions;
    position-area: bottom span-left;
    position-try-fallbacks: flip-block, flip-inline;
    inset: auto;
    justify-self: end;
    margin: var(--space-2) 0;
    width: 260px;
    max-width: calc(100vw - 24px);
    max-height: min(calc(100% - 16px), calc(100dvh - 24px));
    overflow: auto;
    padding: var(--space-1);
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow-menu);
  }
  .menu-reason {
    display: block;
    padding: 0 var(--space-3) var(--space-2);
    font-size: var(--text-xs);
    color: var(--muted);
  }
  .action-menu :is(a, button) {
    --control-height: var(--control-height-small);
    display: flex;
    justify-content: start;
    inline-size: 100%;
    padding: var(--space-1) var(--space-3);
    border: 0;
    background: none;
    color: var(--text);
    font-weight: normal;
    &:hover {
      background: var(--surface-2);
    }
    &[aria-disabled="true"] {
      color: var(--faint);
    }
  }
  .source {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .reader {
    min-width: 0;
    container-type: inline-size;
  }
  .document-body {
    max-width: 76ch;
    margin: 0;
    min-width: 0;
  }
  .outline {
    margin: 0 0 var(--space-4);
  }
  .outline a {
    display: block;
    padding: var(--space-1) 0;
    color: var(--muted);
    text-decoration: none;
    &:hover {
      color: var(--text);
      text-decoration: underline;
    }
  }
  @container (inline-size >= 60rem) {
    .has-outline {
      display: grid;
      grid-template-columns: minmax(0, 76ch) minmax(10rem, 1fr);
      gap: var(--space-7);
    }
    .document-body {
      grid-row: 1;
      grid-column: 1;
    }
    .outline {
      grid-row: 1;
      grid-column: 2;
      align-self: start;
      position: sticky;
      top: calc(var(--top-inset) + var(--space-5));
    }
    .outline > summary {
      padding-block-start: 0;
    }
  }
  @media (width < 48rem) {
    .held {
      block-size: calc(4lh + 2 * var(--space-1));
      &.known {
        display: block;
        block-size: 1lh;
      }
    }
  }
</style>
