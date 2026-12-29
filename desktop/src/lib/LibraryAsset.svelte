<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { page } from "$app/state";
  import { ApiError, apiPost, appHref, appPath, assetSource, STATE_UNAVAILABLE, title } from "./client";
  import { documentTitle, headerFacts, libraryRead, undoable } from "./library-model";
  import type { AssetRead, Improvement, SearchHit } from "./library-model";
  import type { FileRequest } from "./library-files-model";
  import type { Bundle, FrontmatterRead, Source } from "./types";
  import { headingId } from "./ui/markdown.js";
  import { nameTitle, plural, typeTitle } from "./format";
  import { explain } from "./messages";
  import { navigate } from "./navigation";
  import { known, reread } from "./state/answers";
  import { showToast } from "./state/toasts.svelte";
  import { nameOpened } from "./state/workspace.svelte";
  import Markdown from "./Markdown.svelte";
  import Icon from "./Icon.svelte";
  import BundleChanges from "./BundleChanges.svelte";
  import AssetHeader from "./ui/AssetHeader.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Properties from "./Properties.svelte";
  import { propertyName } from "./property-names";
  import PropertyValue from "./PropertyValue.svelte";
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
    crumbs = [],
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
    /** The way back, where the asset is a page of its own. */
    crumbs?: { label: string; href: string }[];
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
  let copyButton = $state<HTMLButtonElement>();
  let heading = $state<HTMLElement>();
  let wide = $state(false),
    outlineOpen = $state(false),
    loads = $state(0);
  let controller: AbortController | undefined,
    previous = "";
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
  nameOpened(() => (data ? name : ""));
  const facts = $derived(headerFacts(properties));
  const used = $derived(improve?.usageByWeek.reduce((sum, week) => sum + week.hits, 0) ?? 0);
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
  // The file, or what akm knows of it, turned out to be another one than what the page opened on.
  reread(() => data && load(true));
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
  /** Everything the page needs is read before any of it is drawn, so what is on screen does not move. */
  async function load(again = false) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    loads++;
    error = null;
    archiveError = null;
    if (!again) {
      data = null;
      improve = null;
      improveNote = "";
    }
    try {
      const read = await known("/asset", { ref });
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
    if (again || signal.aborted || query.get("section")) return;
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
      opened.file = await known("/desktop/file", { ref: selected });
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
      const read = await known("/asset/improve", { ref: canonical });
      if ("reason" in read) improveNote = STATE_UNAVAILABLE;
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
    copyButton?.focus();
  }
  async function changed() {
    await navigate(viewHref(""));
    await load();
    onChanged?.();
  }
  /** With room beside the document, what is known about it stands there; without, it is in the header and above the text. */
  function measure(node: HTMLElement) {
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width >= 960;
      if (next === wide) return;
      wide = next;
      outlineOpen = next;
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
  <!-- In Files the button stands above the document. The ID names the bundle before the asset is read. -->
  {#if mode === "search"}<BundleChanges
      bundle={data?.location?.bundle ?? ref.split("//")[0]}
      revision={loads}
      onDone={() => heading?.focus()}
    />{/if}
  <div class="tools">
    {#if mode === "search" && filesHref}<a
        class="btn btn-quiet icon-button"
        href={appHref(filesHref)}
        aria-label="View in folder"
        title="View in folder"><Icon name="folder" size={18} /></a
      >{/if}
    {#if onCompare}<button
        type="button"
        class="btn-quiet icon-button"
        aria-label="Compare with another asset"
        title="Compare with another asset"
        onclick={() => onCompare(canonical)}><Icon name="compare" size={18} /></button
      >{/if}
    <button
      type="button"
      class="btn-quiet icon-button"
      aria-label="Copy ID"
      title="Copy ID: {canonical}"
      onclick={copyId}><Icon name="link" size={18} /></button
    >
    {#if allowed}
      {@const refusal = allowed.copy.allowed ? "" : explain(allowed.copy.reason).message}
      <button
        type="button"
        class="btn-quiet icon-button"
        bind:this={copyButton}
        aria-label="Copy to…"
        title={refusal ? `Copy to… ${refusal}` : "Copy to…"}
        onclick={beginCopy}
        aria-disabled={refusal ? "true" : undefined}
        aria-describedby={refusal ? "copy-reason" : undefined}><Icon name="copy" size={18} /></button
      >{#if refusal}<span class="sr-only" id="copy-reason">{refusal}</span>{/if}
      {@const kept = allowed.retire.allowed ? "" : explain(allowed.retire.reason).message}
      <button
        type="button"
        class="btn-quiet icon-button"
        aria-label="Archive"
        title={kept ? `Archive. ${kept}` : "Archive: takes it out of the library. You can restore it."}
        onclick={archive}
        aria-disabled={busy || kept || !file ? "true" : undefined}
        aria-describedby={kept ? "retire-reason" : undefined}><Icon name="archive" size={18} /></button
      >{#if kept}<span class="sr-only" id="retire-reason">{kept}</span>{/if}{/if}
  </div>
{/snippet}

{#snippet contents()}
  <details class="outline" bind:open={outlineOpen}>
    <summary>On this page</summary>
    <ul class="plain">
      {#each outline as found (found.slug)}<li>
          <a href={appHref(viewHref("", { section: found.slug }))}>{found.text}</a>
        </li>{/each}
    </ul>
  </details>
{/snippet}

{#if data?.redacted}{#key canonical}<SensitiveAsset ref={canonical} {level} {onChanged} />{/key}
{:else}<div class={["asset", { wide }]} {@attach measure}>
    <div class="article">
      <AssetHeader
        title={name}
        type={wide ? undefined : data ? data.asset.type : match?.type}
        bundle={wide ? undefined : data ? data.bundle || data.asset.origin || "this library" : match?.origin}
        description={data ? facts.description || data.asset.description : match?.description}
        {level}
        id={titleHeading && headingId(titleHeading.slug)}
        {crumbs}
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
          {#if !wide && facts.updated}<span>Updated {facts.updated}</span>{/if}
          {#if !wide && facts.tags}<span>Tags: {facts.tags}</span>{/if}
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
        {#if !wide || propertiesFailure || properties?.error}<Properties
            {properties}
            failure={propertiesFailure}
          />{/if}
        {#if !wide && outline.length > 1}{@render contents()}{/if}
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
              {returnTo}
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
      {/if}
    </div>
    {#if wide && data && !error}<aside aria-label="Properties">
        <dl class="kv">
          <dt>Type</dt>
          <dd>{typeTitle(data.asset.type)}</dd>
          <dt>Bundle</dt>
          <dd>{data.bundle || data.asset.origin || "This library"}</dd>
          {#if data.location}<dt>File</dt>
            <dd><a href={appHref(filesHref)}>{data.location.path}</a></dd>{/if}
          {#if facts.updated}<dt>Updated</dt>
            <dd>{facts.updated}</dd>{/if}
          {#if facts.tags}<dt>Tags</dt>
            <dd>{facts.tags}</dd>{/if}
          {#each facts.rest as entry (entry.key)}<dt>{nameTitle(propertyName(entry.key))}</dt>
            <dd><PropertyValue value={entry.value} /></dd>{/each}
          {#if improve}<dt>Used</dt>
            <dd>{plural(used, "time")} in 90 days</dd>{/if}
        </dl>
        {#if tab === "Read" && !changing && outline.length > 1}{@render contents()}{/if}
      </aside>{/if}
  </div>{/if}
{#if copyRequest}<FileDialog
    request={copyRequest}
    bundles={bundles.filter((entry) => entry.enabled).map((entry) => entry.name)}
    onDone={(done, _result, destination) => endCopy(done, destination)}
    onCancel={() => endCopy()}
  />{/if}

<style>
  /* The small buttons stay together when the line is too short for all. */
  .tools {
    display: flex;
    /* The last icon, and not the unseen box around it, ends on the margin. */
    margin-inline-end: calc(-1 * var(--space-3));
  }
  /* The lines that arrive with the asset: its description, and what kind it is and where. A result has told those, so
     only the tags are missing, which stand beside the kind; on a phone each of the three wraps. */
  .held {
    flex: 0 0 100%;
    block-size: calc(2lh + var(--space-1));
    &.known {
      display: none;
    }
  }
  .source {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .asset {
    min-inline-size: 0;
  }
  /* The title, its buttons and the text are one column, in the middle of the room there is. */
  .article {
    max-inline-size: var(--text-max);
    margin-inline: auto;
  }
  .document-body {
    min-inline-size: 0;
    margin: 0;
  }
  .outline {
    margin-block-end: var(--space-4);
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
  .wide {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 18rem;
    gap: var(--space-6);
    & > .article {
      inline-size: 100%;
    }
  }
  aside {
    /* Its line goes to the bottom of the window also beside a short text. */
    min-block-size: calc(100dvh - var(--frame-h));
    padding-inline-start: var(--space-5);
    border-inline-start: 1px solid var(--border);
    & > .kv {
      gap: var(--space-2) var(--space-3);
      margin-block-end: var(--space-5);
    }
    & > .outline {
      position: sticky;
      inset-block-start: calc(var(--top-inset) + var(--space-4));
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
