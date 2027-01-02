<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick, untrack } from "svelte";
  import { page } from "$app/state";
  import type { Answer } from "./answers.svelte";
  import { ApiError, apiPost, appHref, appPath, assetSource, type PostResult, type StateResult, title } from "./client";
  import { type AssetViewAnswers, type DocumentAnswer, heldOpen, viewOf, whyLost } from "./library-load";
  import { documentTitle, headerFacts, undoable } from "./library-model";
  import type { SearchHit } from "./library-model";
  import type { FileRequest } from "./library-files-model";
  import { headingId } from "./ui/markdown.js";
  import { nameTitle, plural } from "./format";
  import { explain } from "./messages";
  import { navigate } from "./navigation";
  import { filesChanged } from "./state/library.svelte";
  import { showToast } from "./state/toasts.svelte";
  import { fileName } from "./page-title";
  import { nameOpened, workspace } from "./state/workspace.svelte";
  import Markdown from "./Markdown.svelte";
  import Icon from "./Icon.svelte";
  import AssetHeader from "./ui/AssetHeader.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import Unread from "./ui/Unread.svelte";
  import Properties from "./Properties.svelte";
  import FileDialog from "./FileDialog.svelte";
  import AssetChange from "./AssetChange.svelte";
  import AssetDetails from "./AssetDetails.svelte";
  import AssetFeedback from "./AssetFeedback.svelte";
  import AssetHistory from "./AssetHistory.svelte";
  import AssetRelated from "./AssetRelated.svelte";
  import LibraryEditor from "./LibraryEditor.svelte";
  import SensitiveAsset from "./SensitiveAsset.svelte";
  let {
    ref,
    document: answer,
    improve,
    view: shownView,
    returnTo = "/library/search",
    crumbs = [],
    match = null,
    mode = "search",
    filesHref = "",
    readingHref = "",
    onCompare,
    onSaved,
  }: {
    ref: string;
    /** The asset, its own file as it is on disk, and akm's reading of its frontmatter. */
    document: DocumentAnswer;
    improve: Answer<StateResult<"/asset/improve">>;
    /** What the open view shows beside them. */
    view: AssetViewAnswers;
    returnTo?: string;
    /** The way back, where the asset is a page of its own. */
    crumbs?: { label: string; href: string }[];
    match?: SearchHit | null;
    mode?: "search" | "files";
    /** Another view supplies the way back (project crumbs), so the reader's own link is left out. */
    filesHref?: string;
    readingHref?: string;
    /** Compare these assets: one waits for the second. */
    onCompare: (refs: string[]) => void;
    /** Its file was saved. `became` is there when akm now reads another asset from it, or none. */
    onSaved: (at: { bundle: string; file: string }, unchanged: boolean, became?: { ref: string | null }) => void;
  } = $props();
  const query = $derived(page.url.searchParams);
  const view = $derived(viewOf(query));
  const missing = $derived(answer.error instanceof ApiError && answer.error.status === 404);
  const held = heldOpen();
  /** The editor of a protected file is open, which has no address. */
  let editingProtected = $derived.by(() => (void ref, false));
  const writing = $derived(view === "edit" || view === "change" || editingProtected);
  const read = $derived(held(ref, writing, missing ? undefined : answer.current));
  const gone = $derived(missing && !read);
  const data = $derived(read?.asset ?? null);
  const file = $derived(read?.file ?? null);
  // An asset with no file here shows what akm's own reader returns.
  const fileError = $derived((data?.location && read?.fileError?.message) || "");
  const properties = $derived(read?.properties ?? null);
  const propertiesFailure = $derived((read && "propertiesError" in read && read.propertiesError) || "");
  // What went wrong with one asset is not said of the next.
  let archiveError = $derived.by<unknown>(() => (void ref, null)),
    busy = $state(false);
  let copyRequest = $state<FileRequest | null>(null);
  let copyButton = $state<HTMLButtonElement>();
  let heading = $state<HTMLElement>();
  const canonical = $derived(data?.durableRef ?? ref);
  const level = $derived(mode === "files" ? 2 : 1);
  const below = $derived(level === 1 ? 2 : 3);
  const VIEWS: Record<string, string> = {
    related: "Related",
    history: "History",
    source: "Source",
    details: "Details",
  };
  const changing = $derived(view === "change" && Boolean(data?.durableRef && data.actions?.edit.allowed));
  /** The asset is written in where it is read. */
  const editing = $derived(view === "edit" && !!file && !!data?.actions?.edit.allowed);
  /** The editor's header is there while the document is on its way. */
  const compact = $derived(editing || (view === "edit" && !read));
  const tab = $derived(changing ? "" : (VIEWS[view] ?? "Read"));
  const tabs = $derived([
    { name: "Read", href: appHref(viewHref("")) },
    ...Object.entries(VIEWS).map(([key, name]) => ({ name, href: appHref(viewHref(key)) })),
  ]);
  /** What akm accepts doing to the asset's file. */
  const allowed = $derived(data?.redacted ? null : data?.actions);
  const pending = $derived(improve.current?.proposals.filter((p) => p.status === "pending") ?? []);
  // The page shows the file itself; only an asset with no file in a bundle shows what akm's renderer returned.
  const source = $derived(file ? file.content : data?.location ? "" : assetSource(data?.asset));
  // Where the body starts: akm's reading of the file, or of the text akm's renderer returned for an asset with no file.
  const bodyStart = $derived(file ? (properties?.bodyStart ?? 0) : (data?.bodyStart ?? 0));
  const body = $derived(source.slice(bodyStart));
  const name = $derived(data?.asset ? documentTitle(data.asset) : match ? title(match) : nameTitle(ref));
  nameOpened(() => (data ? name : ""));
  const facts = $derived(headerFacts(properties));
  /** What the header does not say and a reader can use: what akm keeps for itself is under Details. */
  const known = $derived(facts.rest.filter((entry) => !entry.automatic));
  const ready = $derived(!!data);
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
  const hasRail = $derived(ready && tab === "Read" && !changing && (known.length > 0 || outline.length > 1));
  // An asset that opens has the focus on its title, and is read from there.
  $effect(() => {
    void ref;
    if (untrack(() => query.get("section"))) return;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "nearest" });
  });
  // The section the address names is scrolled to once the asset is on screen.
  $effect(() => {
    const section = query.get("section");
    if (section && ready) void tick().then(() => document.getElementById(headingId(section))?.scrollIntoView());
  });
  /** The address of a view of this asset, on the page it is on now. */
  function viewHref(next: string, params: Record<string, string> = {}) {
    const search = new URLSearchParams(page.url.search);
    for (const key of ["view", "show", "history", "revision", "section"]) search.delete(key);
    for (const [key, value] of Object.entries({ view: next, ...params })) if (value) search.set(key, value);
    return `${appPath(page.url.pathname)}?${search}`;
  }
  /** The file was saved: the page has it as it is now, and shows it unless akm has a remark, which the editor shows. */
  async function saved(result: PostResult<"/desktop/file/save">) {
    const at = { bundle: file?.bundle ?? "", file: file?.file ?? "" };
    const same = result.refs.includes(canonical);
    if (same) await answer.refresh();
    if (result.warnings?.length) return void filesChanged(at.bundle);
    if (same) await navigate(viewHref(""), true);
    onSaved(at, result.unchanged, same ? undefined : { ref: result.refs[0] ?? null });
    await tick();
    heading?.focus({ preventScroll: true });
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
      const { bundle } = file;
      const { proposalId, warnings } = await apiPost("/asset/retire", { ref: canonical, revision: file.revision });
      const changed = () => filesChanged(bundle);
      undoable(`${archived} archived`, `${archived} restored`, proposalId, changed, warnings.join(" "));
      // The list it goes back to is without it from the start.
      await changed();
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
  /** The asset's text was corrected, or put back. */
  async function reread() {
    void filesChanged(file?.bundle);
    await Promise.all([answer.refresh(), improve.refresh()]);
  }
  function assetHref(selected: string) {
    if (mode === "files") {
      const params = new URLSearchParams({ ref: selected, open: "1" });
      if (readingHref) params.set("readingFrom", readingHref);
      return `/library/files?${params}`;
    }
    return `/library/asset?ref=${encodeURIComponent(selected)}&returnTo=${encodeURIComponent(returnTo)}`;
  }
</script>

{#snippet menu()}
  <div class="tools">
    {#if mode === "search" && filesHref}<a
        class="btn btn-quiet icon-button"
        href={appHref(filesHref)}
        aria-label="View in folder"
        title="View in folder"
      >
        <Icon name="folder" size={18} />
      </a>{/if}
    <button
      type="button"
      class="btn-quiet icon-button"
      aria-label="Compare with another asset"
      title="Compare with another asset"
      onclick={() => onCompare([canonical])}
    >
      <Icon name="compare" size={18} />
    </button>
    <button
      type="button"
      class="btn-quiet icon-button"
      aria-label="Copy ID"
      title="Copy ID: {canonical}"
      onclick={copyId}
    >
      <Icon name="link" size={18} />
    </button>
    {#if allowed}
      {const refusal = $derived(allowed.copy.allowed ? "" : explain(allowed.copy.reason).message)}
      <button
        type="button"
        class="btn-quiet icon-button"
        bind:this={copyButton}
        aria-label="Copy to…"
        title={refusal ? `Copy to… ${refusal}` : "Copy to…"}
        onclick={beginCopy}
        aria-disabled={refusal ? "true" : undefined}
        aria-describedby={refusal ? "copy-reason" : undefined}
      >
        <Icon name="copy" size={18} />
      </button>{#if refusal}<span class="sr-only" id="copy-reason">{refusal}</span>{/if}
      {const kept = $derived(allowed.retire.allowed ? "" : explain(allowed.retire.reason).message)}
      <button
        type="button"
        class="btn-quiet icon-button"
        aria-label="Archive"
        title={kept ? `Archive. ${kept}` : "Archive: takes it out of the library. You can restore it."}
        onclick={archive}
        aria-disabled={busy || kept || !file ? "true" : undefined}
        aria-describedby={kept ? "retire-reason" : undefined}
      >
        <Icon name="archive" size={18} />
      </button>{#if kept}<span class="sr-only" id="retire-reason">{kept}</span>{/if}{/if}
  </div>
{/snippet}

{#snippet header()}
  <AssetHeader
    title={compact ? fileName(canonical) : name}
    type={data ? data.asset?.type : match?.type}
    bundle={data ? data.bundle || data.asset?.origin || "this library" : match?.origin}
    description={compact ? undefined : data ? facts.description || data.asset?.description : match?.description}
    {level}
    id={titleHeading && headingId(titleHeading.slug)}
    {crumbs}
    {compact}
    edit={compact
      ? undefined
      : data?.actions
        ? {
            href: appHref(viewHref("edit")),
            allowed: data.actions.edit.allowed,
            ...(data.actions.edit.allowed ? {} : { reason: explain(data.actions.edit.reason).message }),
          }
        : ready || answer.error
          ? undefined
          : { href: "", allowed: false }}
    actions={(answer.error && !data) || compact ? undefined : menu}
    tabs={(answer.error && !data) || compact ? undefined : tabs}
    tabsLabel="Asset views"
    current={tab}
    bind:heading
  >
    {#if compact}{:else if data}
      {#if facts.updated}<span>Updated {facts.updated}</span>{/if}
      {#if facts.tags}<span>Tags: {facts.tags}</span>{/if}
      {#if pending.length}<a href={appHref("/review/" + encodeURIComponent(pending[0].id))}>
          {plural(pending.length, "suggested change")}
        </a>{/if}
    {/if}
  </AssetHeader>
{/snippet}

{#if data?.redacted}{#key canonical}<SensitiveAsset
      ref={canonical}
      {level}
      bind:editing={editingProtected}
      lost={whyLost(answer)}
    />{/key}
{:else if editing && file}{#key canonical}<LibraryEditor
      ref={canonical}
      opened={file}
      front={properties}
      lost={whyLost(answer)}
      href={appHref(viewHref(""))}
      {header}
      onSaved={saved}
    />{/key}
{:else}<div class="document-page">
    <div class={["document-columns", { "with-rail": hasRail }]}>
      <div class="document-head">
        {@render header()}
      </div>
      {#key ref}<div class="document-text">
          {#if archiveError}<ErrorBlock title="The asset was not archived" error={archiveError} />{/if}
          {#if data && answer.error}<ErrorBlock
              title="This asset could not be read again"
              error={answer.error}
              retry={() => answer.refresh()}
            />{/if}
          {#if gone}<Empty text={explain(answer.error).message}>
              <a class="btn btn-secondary" href={appHref("/library/search")}>Search the library</a>
            </Empty>
          {:else if !data}<Unread {answer} title="This asset could not open" label="Loading the asset…" rows={10} />
          {:else if changing}<AssetChange
              ref={canonical}
              {name}
              content={source}
              level={below}
              onSaved={async () => {
                await reread();
                await navigate(viewHref(""));
              }}
              onUndone={reread}
              onCancel={() => navigate(viewHref(""))}
            />
          {:else if tab === "Related"}{#if shownView.links && shownView.related}<AssetRelated
                ref={canonical}
                links={shownView.links}
                related={shownView.related}
                {name}
                level={below}
                map={query.get("show") === "map"}
                onMap={(map) => navigate(viewHref("related", { show: map ? "map" : "" }), true)}
                href={assetHref}
                {onCompare}
              />{/if}
          {:else if tab === "History"}{#if shownView.history}<AssetHistory
                answer={shownView.history}
                revision={query.get("revision") ?? ""}
                href={(revision) => appHref(viewHref("history", { revision }))}
              />{/if}
          {:else if tab === "Details"}<AssetDetails
              {data}
              improve={improve.current ?? null}
              properties={facts.rest.filter((entry) => entry.key !== "type")}
              href={(selected) => appHref(assetHref(selected))}
              unavailable={improve.error ? (improve.error as Error).message : ""}
              level={below}
              onCopyId={copyId}
            />
          {:else if fileError}<ErrorBlock
              title="The file could not load"
              error={fileError}
              retry={() => answer.refresh()}
            />
          {:else if tab === "Source"}<pre class="code source" role="group" aria-label="Source">{source}</pre>
          {:else}
            {#if propertiesFailure}<Notice><p>Properties are not shown. {propertiesFailure}</p></Notice>
            {:else if properties?.error}<Notice tone="warn" title="The properties cannot be read">
                <p>{properties.error.reason}{properties.error.line ? ` (line ${properties.error.line})` : ""}</p>
              </Notice>{/if}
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
                onSaved={() => answer.refresh()}
              />
            </section>
          {/if}
        </div>{/key}
      {#if hasRail}<aside class="rail rail-if-room" aria-label="About this asset">
          {#if outline.length > 1}<nav aria-labelledby="outline-title">
              <h2 id="outline-title">On this page</h2>
              <ul class="plain">
                {#each outline as found (found.slug)}<li>
                    <a href={appHref(viewHref("", { section: found.slug }))}>{found.text.replaceAll("`", "")}</a>
                  </li>{/each}
              </ul>
            </nav>{/if}
          {#if known.length}<dl class="kv">
              <Properties entries={known} href={(selected) => appHref(assetHref(selected))} />
            </dl>{/if}
        </aside>{/if}
    </div>
  </div>{/if}
{#if copyRequest}<FileDialog
    request={copyRequest}
    bundles={workspace.bundles.filter((entry) => entry.enabled).map((entry) => entry.name)}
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
  .source {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .document-body {
    min-inline-size: 0;
    margin: 0;
  }
  .rail {
    & h2 {
      margin: 0 0 var(--space-1);
      font-size: var(--text-s);
    }
    & nav {
      margin-block-end: var(--space-5);
      padding-block-end: var(--space-4);
      border-block-end: 1px solid var(--border);
    }
    & a {
      color: var(--muted);
      text-decoration: none;
      &:hover {
        color: var(--text);
        text-decoration: underline;
      }
    }
    & nav a {
      display: block;
      padding-block: var(--space-1);
    }
  }
</style>
