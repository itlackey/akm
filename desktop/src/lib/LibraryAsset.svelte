<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import { apiPost, appHref, assetSource, type StateUnavailable, stateUnavailableText } from "./client";
  import { documentTitle, libraryRead, typedLinks } from "./library-model";
  import type { AssetRead, Improvement, SearchHit } from "./library-model";
  import type { FileRequest } from "./library-files-model";
  import type { Bundle, FrontmatterRead, History, Retirement, Source } from "./types";
  import { headingId } from "./ui/markdown.js";
  import { sparkline } from "./ui/lib.js";
  import { plural } from "./format";
  import { showToast } from "./state/toasts.svelte";
  import Markdown from "./Markdown.svelte";
  import Diff from "./Diff.svelte";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";
  import Properties from "./Properties.svelte";
  import FileDialog from "./FileDialog.svelte";
  import AssetRelated from "./AssetRelated.svelte";
  import SensitiveAsset from "./SensitiveAsset.svelte";
  let {
    ref,
    query = new URLSearchParams(),
    returnTo = "/library/search",
    bundles = [],
    match = null,
    mode = "search",
    hideBack = false,
    filesHref = "",
    editHref = "",
    readingHref = "",
    onLoaded,
    onCompare,
    onComparePair,
    onChanged,
  }: {
    ref: string;
    query?: URLSearchParams;
    returnTo?: string;
    bundles?: Bundle[];
    match?: SearchHit | null;
    mode?: "search" | "files";
    /** Another view supplies the way back (project crumbs), so the reader's own link is left out. */
    hideBack?: boolean;
    filesHref?: string;
    editHref?: string;
    readingHref?: string;
    /** The asset was read. */
    onLoaded?: (read: AssetRead) => void;
    /** Compare this asset with one still to be chosen. */
    onCompare?: (ref: string) => void;
    /** Compare these two assets. */
    onComparePair?: (refs: string[]) => void;
    /** The asset was archived, restored, moved or (a sensitive file) rewritten. */
    onChanged?: () => void;
  } = $props();
  let retired = $state<Retirement | null>(null),
    retireRevision = $state("");
  // The asset's own file as it is on disk, and akm's reading of its frontmatter. A failed read is kept with its reason.
  let file = $state<Source | null>(null),
    fileError = $state(""),
    properties = $state<FrontmatterRead | null>(null),
    propertiesFailure = $state("");
  let data = $state<AssetRead | null>(null),
    improve = $state<Improvement | null>(null),
    improveNote = $state(""),
    history = $state<History | null>(null);
  let error = $state(""),
    loading = $state(false),
    tab = $state("Read"),
    busy = $state(false);
  let signal = $state("positive"),
    reason = $state(""),
    tags = $state(""),
    replace = $state(""),
    replacement = $state(""),
    fixReason = $state(""),
    fixSource = $state("");
  let copyRequest = $state<FileRequest | null>(null);
  let more = $state<HTMLElement>(),
    moreTrigger = $state<HTMLButtonElement>();
  let heading = $state<HTMLElement>(),
    viewHeading = $state<HTMLHeadingElement>();
  let outlineOpen = $state(false);
  let controller: AbortController,
    previous = "",
    generation = 0;
  // Library stays mounted when another primary section is selected. A top-layer
  // popover must not outlive its route, even when its ancestor becomes hidden.
  afterNavigate(() => {
    if (more?.isConnected && more.matches(":popover-open")) more.hidePopover();
  });
  const canonical = $derived(data?.durableRef ?? ref);
  const pending = $derived(improve?.proposals.filter((p) => p.status === "pending") ?? []);
  const viewTitle = $derived(
    (
      {
        Related: "Related assets",
        Source: "Source",
        History: "History",
        Details: "Details",
        Feedback: "Give feedback",
        Fix: "Suggest a change",
      } as Record<string, string>
    )[tab] ?? "",
  );
  const wayBack = $derived(
    mode === "search" && !hideBack ? [{ label: "Search results", href: appHref(returnTo) }] : [],
  );
  const editorHref = $derived(
    editHref ||
      `/library/edit?ref=${encodeURIComponent(canonical)}&returnTo=${encodeURIComponent(filesHref || returnTo)}&readingFrom=${encodeURIComponent(readingHref || `/library/asset?ref=${encodeURIComponent(canonical)}&returnTo=${encodeURIComponent(returnTo)}`)}`,
  );
  // The page shows the file itself; only an asset with no file in a bundle shows what akm's renderer returned.
  const source = $derived(file ? file.content : data?.location ? "" : assetSource(data?.asset));
  // Where the body starts: akm's reading of the file, or of the text akm's renderer returned for an asset with no file.
  const bodyStart = $derived(file ? properties?.bodyStart : (data?.bodyStart ?? 0));
  const body = $derived(source.slice(bodyStart ?? 0));
  const openingTitle = $derived(body.match(/^#[ \t]+([^\n]+)(?:\n|$)/)?.[1]?.trim());
  const titleAnchor = $derived(
    openingTitle === documentTitle(data?.asset) && data?.headings?.[0]?.text === openingTitle
      ? headingId(data.headings[0].slug)
      : undefined,
  );
  const links = $derived(typedLinks(data?.asset?.links));
  const usageSpark = $derived(
    sparkline(
      (improve?.usageByWeek ?? []).map((week) => week.hits),
      "Weekly finds and opens, last 90 days",
    ),
  );
  // A new reference is read before the page updates, so the asset before it is never drawn under the new address.
  $effect.pre(() => {
    if (!ref || ref === previous) return;
    previous = ref;
    untrack(() => void load(ref));
  });
  // The section the address names is scrolled to once the asset is on screen.
  $effect(() => {
    if (query.get("section") && data) void revealHeading(query.get("section")!);
  });
  const level = $derived(mode === "files" ? 2 : 1);
  /** Focus that moves out of the open menu closes it, so it is not left open over the control that has focus. */
  function leaveMore(event: FocusEvent) {
    if (!(event.relatedTarget instanceof Node) || more?.contains(event.relatedTarget)) return;
    if (more?.matches(":popover-open")) more.hidePopover();
  }
  async function revealHeading(slug: string) {
    await tick();
    document.getElementById(headingId(slug))?.scrollIntoView({ block: "start" });
  }
  async function load(selected: string) {
    retired = null;
    retireRevision = "";
    file = null;
    fileError = "";
    properties = null;
    propertiesFailure = "";
    controller?.abort();
    controller = new AbortController();
    const request = ++generation;
    loading = true;
    error = "";
    data = null;
    improve = null;
    improveNote = "";
    history = null;
    tab = query.get("history") === "1" ? "History" : "Read";
    reason = "";
    tags = "";
    replace = "";
    replacement = "";
    fixReason = "";
    fixSource = "";
    try {
      const read = await libraryRead("/asset", { ref: selected }, controller.signal);
      if (request !== generation) return;
      data = read;
      onLoaded?.(read);
      if (!read.redacted) {
        if (read.location) void loadFile(read, request);
        libraryRead("/asset/improve", { ref: read.durableRef ?? selected }, controller.signal)
          .then((next) => {
            if (request !== generation) return;
            if ("reason" in next) improveNote = stateUnavailableText(next);
            else improve = next;
          })
          .catch((cause: Error) => {
            if (cause.name !== "AbortError" && request === generation) improveNote = cause.message;
          });
        if (tab === "History") await loadHistory();
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError" && request === generation) error = (e as Error).message;
    } finally {
      if (request === generation) {
        loading = false;
        await tick();
        if (request === generation && !query.get("section")) {
          heading?.focus({ preventScroll: true });
          heading?.scrollIntoView({ block: "nearest" });
        }
      }
    }
  }
  async function loadFile(read: AssetRead, request: number) {
    const location = read.location!;
    try {
      const text = await libraryRead("/desktop/file", { ref: read.durableRef ?? ref }, controller.signal);
      if (request !== generation) return;
      file = text;
      if (read.actions?.retire.allowed) retireRevision = text.revision;
      try {
        const found = await apiPost("/documents/frontmatter", {
          bundle: location.bundle,
          path: location.path,
          content: text.content,
        });
        if (request === generation) properties = found;
      } catch (cause) {
        if (request === generation) propertiesFailure = (cause as Error).message;
      }
    } catch (cause) {
      if ((cause as Error).name !== "AbortError" && request === generation) fileError = (cause as Error).message;
    }
  }
  async function loadHistory(revision = "") {
    const request = generation;
    try {
      const read = await libraryRead("/asset/history", { ref: canonical, revision }, controller?.signal);
      if (request === generation) history = read;
    } catch (e) {
      if ((e as Error).name !== "AbortError" && request === generation) error = (e as Error).message;
    }
  }
  async function copyRef() {
    more?.hidePopover();
    try {
      await navigator.clipboard.writeText(canonical);
      showToast({ title: "Ref copied" });
    } catch {
      showToast({ kind: "error", title: "The ref could not be copied" });
    }
    await tick();
    moreTrigger?.focus();
  }
  async function retire() {
    if (busy || !retireRevision || !data?.actions?.retire.allowed) return;
    more?.hidePopover();
    busy = true;
    error = "";
    const request = generation,
      selected = canonical;
    try {
      const result = await apiPost("/asset/retire", { ref: selected, revision: retireRevision });
      if (request === generation) retired = result;
      onChanged?.();
    } catch (cause) {
      error = (cause as Error).message;
    } finally {
      busy = false;
    }
  }
  async function undoRetirement() {
    if (!retired || busy) return;
    busy = true;
    error = "";
    try {
      await apiPost(`/proposals/${encodeURIComponent(retired.proposalId)}/revert`, {});
      await load(ref);
      showToast({ title: "Asset restored" });
      onChanged?.();
    } catch (cause) {
      error = (cause as Error).message;
    } finally {
      busy = false;
    }
  }
  async function feedback(fix = false) {
    const selected = canonical,
      request = generation;
    busy = true;
    error = "";
    try {
      await apiPost(
        "/feedback",
        fix
          ? {
              ref: canonical,
              signal: "negative",
              reason: fixReason,
              replace: [replace],
              with: [replacement],
              source: fixSource,
            }
          : {
              ref: canonical,
              signal,
              reason,
              tags: tags
                .split(",")
                .map((tag) => tag.trim())
                .filter(Boolean),
            },
      );
      if (request !== generation) return;
      showToast({ title: fix ? "Change suggested. It is waiting in Review" : "Feedback saved" });
      if (!fix) reason = "";
      const refreshed = await libraryRead("/asset", { ref: selected });
      if (request === generation) data = refreshed;
    } catch (e) {
      error = (e as Error).message;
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
  async function copied(
    done: FileRequest,
    _result: Record<string, unknown>,
    destination: { bundle: string; path: string },
  ) {
    copyRequest = null;
    showToast({ title: `${done.name} copied to ${destination.path || destination.bundle}` });
    await tick();
    moreTrigger?.focus();
  }
  async function cancelCopy() {
    copyRequest = null;
    await tick();
    moreTrigger?.focus();
  }
  async function showView(view: string) {
    more?.hidePopover();
    tab = view;
    if (view === "History") await loadHistory();
    await tick();
    const target = view === "Read" ? heading : viewHeading;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }
  function compare() {
    more?.hidePopover();
    onCompare?.(canonical);
  }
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
    return {
      destroy() {
        observer.disconnect();
      },
    };
  }
  function assetHref(selected: string) {
    if (mode === "files") {
      const params = selected === canonical ? new URLSearchParams(query) : new URLSearchParams();
      params.delete("section");
      params.set("ref", selected);
      params.set("open", "1");
      if (readingHref) params.set("readingFrom", readingHref);
      return `/library/files?${params}`;
    }
    return `/library/asset?ref=${encodeURIComponent(selected)}&returnTo=${encodeURIComponent(returnTo)}`;
  }
  onDestroy(() => controller?.abort());
</script>

{#if error && !data}<PageHeader {level} title={ref.split("/").at(-1) ?? ref} crumbs={wayBack} />{/if}
{#if error}<ErrorBlock
    title={data ? "That did not work" : "This asset could not open"}
    {error}
    retry={data ? undefined : () => load(ref)}
  />{/if}
{#if loading}<Loading label="Loading the asset…" rows={10} />
{:else if retired}
  <section class="archived" aria-label="Archived">
    <PageHeader {level} title="Asset archived" />
    <p>It is out of the library. You can also restore it later from Review.</p>
    <div class="btn-row">
      <button onclick={undoRetirement} disabled={busy}>{busy ? "Restoring…" : "Undo"}</button><a
        class="btn btn-secondary"
        href={appHref(returnTo)}>Back to {mode === "files" ? "folder" : "results"}</a
      >
    </div>
    {#each retired.warnings as warning}<p class="notice notice-warn">{warning}</p>{/each}
    <h3>Archived in</h3>
    {#each retired.archiveDirs as dir}<p class="mono wrap small">{retired.bundle}: {dir}</p>{/each}
  </section>
{:else if data}
  {#if data.redacted}{#key canonical}<SensitiveAsset ref={canonical} {level} {onChanged} />{/key}
  {:else}
    <PageHeader {level} title={documentTitle(data.asset)} id={titleAnchor} bind:heading crumbs={wayBack}>
      {#snippet actions()}
        {#if data?.actions?.edit.allowed}<a class="btn btn-secondary" href={appHref(editorHref)}
            ><Icon name="edit" />Edit</a
          >{:else if data?.actions}<button
            class="btn btn-secondary"
            aria-disabled="true"
            aria-describedby="edit-page-reason"><Icon name="edit" />Edit</button
          >{/if}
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
            <div class="menu-group" role="group" aria-label="Look closer">
              <span class="menu-label">Look closer</span>
              <button onclick={() => showView("Source")}><Icon name="file" />Source</button>
              <button onclick={() => showView("History")}><Icon name="history" />History</button>
              <button onclick={() => showView("Details")}><Icon name="sliders" />Details</button>
            </div>
            <div class="menu-group" role="group" aria-label="Organize">
              <span class="menu-label">Organize</span>
              <button onclick={compare}><Icon name="compare" />Compare with another asset</button>
              <button onclick={copyRef}><Icon name="link" />Copy ref</button>
              {#if data?.actions}<button
                  onclick={beginCopy}
                  aria-disabled={data.actions.copy.allowed ? undefined : "true"}
                  aria-describedby={data.actions.copy.allowed ? undefined : "copy-reason"}
                  ><Icon name="copy" />Copy to…</button
                >{#if !data.actions.copy.allowed}<span class="menu-reason" id="copy-reason"
                    >{data.actions.copy.reason}</span
                  >{/if}{/if}
              {#if data?.actions}<button
                  onclick={retire}
                  aria-disabled={busy || !data.actions.retire.allowed || !retireRevision ? "true" : undefined}
                  aria-describedby={data.actions.retire.allowed ? undefined : "retire-reason"}
                  title="Takes it out of the library. You can restore it."><Icon name="archive" />Archive</button
                >{#if !data.actions.retire.allowed}<span class="menu-reason" id="retire-reason"
                    >{data.actions.retire.reason}</span
                  >{/if}{/if}
            </div>
          </div>
        </div>
      {/snippet}
      <span>{data.asset.type} in {data.bundle || data.asset.origin || "this library"}</span>
      {#if data.actions && !data.actions.edit.allowed}<span id="edit-page-reason">{data.actions.edit.reason}</span>{/if}
      {#if mode === "search" && filesHref}<a href={appHref(filesHref)}><Icon name="folder" />View in folder</a>{/if}
      <button class="btn-link" onclick={() => showView("Related")}><Icon name="link" />Related assets</button>
      {#if pending.length}<a class="pending-review" href={appHref("/review/" + encodeURIComponent(pending[0].id))}
          >{plural(pending.length, "suggested change")}</a
        >{/if}
    </PageHeader>
    {#if tab === "Read"}<Properties {properties} failure={propertiesFailure} />{/if}
    <div class="asset-main" use:measureReader>
      {#if tab !== "Read"}<div class="view-heading">
          <h3 bind:this={viewHeading} tabindex="-1">{viewTitle}</h3>
          <button class="btn-quiet" onclick={() => showView("Read")}><Icon name="arrow-left" />Back to reading</button>
        </div>{/if}
      {#if tab === "Read"}
        <div class="reading-layout" class:has-outline={(data.headings?.length ?? 0) > 1}>
          {#if (data.headings?.length ?? 0) > 1}<details class="heading-navigation" bind:open={outlineOpen}>
              <summary>On this page</summary>
              <ul>
                {#each data.headings ?? [] as h}<li>
                    <a href={appHref(assetHref(canonical) + "&section=" + encodeURIComponent(h.slug))}>{h.text}</a>
                  </li>{/each}
              </ul>
            </details>{/if}
          <section class="document-body" aria-label="Content">
            {#if fileError}<ErrorBlock title="The file could not load" error={fileError} />
            {:else if file && !properties && !propertiesFailure}
              <!-- akm has not yet said whether this is a Markdown file -->
            {:else if file && !properties?.markdown}<pre class="code file-code">{file.content}</pre>
            {:else if body.trim()}<Markdown
                content={source}
                bodyStart={bodyStart ?? 0}
                omitHeading={documentTitle(data.asset)}
                ref={canonical}
                bundle={data.bundle ?? ""}
                links={data.links ?? {}}
                headings={data.headings ?? []}
              />
            {:else if !source.trim()}<Empty text="This file is empty." />{/if}
          </section>
        </div>
        <div class="reading-feedback">
          <span>Help improve this asset</span><button class="btn-quiet" onclick={() => showView("Feedback")}
            >Add feedback</button
          >{#if data.durableRef}<button class="btn-quiet" onclick={() => showView("Fix")}>Suggest a change</button>{/if}
        </div>
      {:else if tab === "Related"}
        {#key canonical}<AssetRelated
            ref={canonical}
            links={data.asset.links}
            href={assetHref}
            onCompare={onComparePair}
          />{/key}
      {:else if tab === "Source"}
        {#if fileError}<ErrorBlock title="The file could not load" error={fileError} />
        {:else}<pre class="code raw-source" role="group" aria-label="Source">{source}</pre>{/if}
      {:else if tab === "History"}
        {#if !history}<Loading label="Loading history…" />
        {:else if !history.available}<Empty text="This bundle does not use Git, so there is no history." />
        {:else if history.error}<ErrorBlock title="The history could not load" error={history.error} />
        {:else}
          <ul class="history-list">
            {#each history.commits as c}<li>
                <button class="btn-secondary" onclick={() => loadHistory(c.sha)}>{c.sha.slice(0, 8)}</button>
                <div>
                  {c.subject}
                  <p class="muted small"><Time value={c.time} /> by {c.author}</p>
                </div>
              </li>{/each}
          </ul>
          {#if !history.commits.length}<Empty text="This file has not been committed yet." />{/if}
          {#if history.diff}<Diff
              before={history.diff.before}
              after={history.diff.after}
              unified={history.diff.unified ?? ""}
              truncated={history.diff.truncated ?? false}
            />{/if}
        {/if}
      {:else if tab === "Feedback"}
        <section class="feedback-view" id="asset-feedback" aria-label="Feedback">
          <form
            class="task-form form-grid"
            onsubmit={(event) => {
              event.preventDefault();
              void feedback();
            }}
          >
            <label
              >How was this asset?<select bind:value={signal}
                ><option value="positive">Helpful</option><option value="negative">Incorrect or stale</option></select
              ></label
            >
            <label
              >Reason<textarea
                bind:value={reason}
                rows="3"
                required={signal === "negative" && data.feedbackRequireReason}></textarea></label
            >
            <label>Tags (optional)<input bind:value={tags} placeholder="key:value, key:value" /></label>
            <div class="task-submit">
              <button disabled={busy}>Send feedback</button><button
                type="button"
                class="btn-quiet"
                onclick={() => showView("Read")}>Cancel</button
              >
            </div>
          </form>
          <section class="feedback-history">
            <h3>Feedback history</h3>
            <p class="muted small">
              <strong>{data.feedback?.counts.positive ?? 0}</strong> helpful,
              <strong>{data.feedback?.counts.negative ?? 0}</strong> incorrect or stale
            </p>
            {#if data.feedback?.history.length}<div class="table-wrap">
                <table>
                  <caption>Feedback history</caption>
                  <thead><tr><th>When</th><th>Feedback</th><th>From</th><th>Reason and tags</th></tr></thead><tbody
                    >{#each data.feedback.history as event}<tr
                        ><td><Time value={event.at} /></td><td
                          >{event.signal === "positive" ? "Helpful" : "Incorrect or stale"}</td
                        ><td>{event.source}</td><td>{event.reason ?? ""} {(event.tags ?? []).join(", ")}</td></tr
                      >{/each}</tbody
                  >
                </table>
              </div>{:else}<p class="muted small">No feedback yet.</p>{/if}
          </section>
        </section>
      {:else if tab === "Fix" && data.durableRef}
        <form
          class="task-form form-grid"
          id="asset-fix"
          onsubmit={(event) => {
            event.preventDefault();
            void feedback(true);
          }}
        >
          <p class="muted">Your change goes to Review first.</p>
          <label>Replace this exact text<textarea bind:value={replace} required rows="3"></textarea></label>
          <label>With<textarea bind:value={replacement} required rows="3"></textarea></label>
          <label>Why<input bind:value={fixReason} required /></label>
          <label
            >Source (optional)<input bind:value={fixSource} placeholder="URL, command, or file that shows it" /></label
          >
          <p class="muted small">The text to replace has to appear once in the asset.</p>
          <div class="task-submit">
            <button disabled={busy}>Suggest change</button><button
              type="button"
              class="btn-quiet"
              onclick={() => showView("Read")}>Cancel</button
            >
          </div>
        </form>
      {:else if tab === "Details"}
        <div class="asset-details">
          {#if improve?.proposals.some((p) => p.status === "pending")}<section>
              <h3>Suggested changes</h3>
              <ul>
                {#each improve.proposals.filter((p) => p.status === "pending") as p}<li>
                    <a href={appHref("/review/" + encodeURIComponent(p.id))}>Open the change from {p.source}</a>
                  </li>{/each}
              </ul>
            </section>{/if}
          <dl class="asset-definition">
            <dt>Name</dt>
            <dd>{data.asset.name}</dd>
            <dt>Ref</dt>
            <dd class="mono wrap">{data.durableRef ?? "Not indexed"}</dd>
            <dt>Path</dt>
            <dd class="mono wrap">{data.asset.path ?? "No data"}</dd>
          </dl>
          {#if match}<section>
              <h3>Search match</h3>
              {#if match.description}<p>{match.description}</p>{/if}{#if typeof match.score === "number"}<p
                  class="muted small"
                >
                  Search score: {match.score.toFixed(3)}
                </p>{/if}{#if match.tags?.length}<p>{match.tags.join(", ")}</p>{/if}
            </section>{/if}
          {#if links.length}<section>
              <h3>Links</h3>
              <div class="table-wrap">
                <table>
                  <caption>Links</caption>
                  <thead><tr><th>Direction</th><th>Kind</th><th>Assets</th></tr></thead><tbody
                    >{#each links as row}<tr
                        ><td>{row.direction}</td><td>{row.kind}</td><td
                          >{#each row.refs as linked}<p>
                              <a class="mono wrap" href={appHref(assetHref(linked))}>{linked}</a>
                            </p>{/each}{#if row.total > row.refs.length}<span class="muted">{row.total} total</span
                            >{/if}</td
                        ></tr
                      >{/each}</tbody
                  >
                </table>
              </div>
            </section>{/if}
          <section>
            <h3>Usage and review history</h3>
            {#if improve}<div class="usage-spark">
                {@html typeof usageSpark === "string" ? usageSpark : usageSpark.text}
              </div>
              <p class="muted small">
                Found or opened {plural(
                  improve.usageByWeek.reduce((sum, w) => sum + w.hits, 0),
                  "time",
                )} in the last 90 days
              </p>
              <h4>Recent decisions</h4>
              <ul class="plain">
                {#each improve.proposals.filter((p) => p.status !== "pending").slice(0, 5) as p}<li class="small">
                    <a href={appHref("/review/" + encodeURIComponent(p.id))}
                      >{p.outcome === "you"
                        ? "Accepted by you"
                        : p.outcome === "judge"
                          ? "Accepted by judge"
                          : p.outcome === "unknown"
                            ? "Accepted, reviewer not recorded"
                            : p.outcome}</a
                    >
                    <span class="muted">{p.source}, <Time value={p.decidedAt} /></span>
                  </li>{/each}
              </ul>
              {#if !improve.proposals.length}<p class="muted small">
                  No changes were suggested for this asset.
                </p>{/if}{:else}<p class="muted small">
                This history could not load.{improveNote ? ` ${improveNote}` : ""}
              </p>{/if}
          </section>
        </div>
      {/if}
    </div>
  {/if}
{/if}
{#if copyRequest}<FileDialog
    request={copyRequest}
    bundles={bundles.filter((entry) => entry.enabled).map((entry) => entry.name)}
    onDone={copied}
    onCancel={cancelCopy}
  />{/if}

<style>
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
    width: 248px;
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
  /* Menu rows are shorter than buttons, so the eight items fit the native minimum window without a scrollbar. */
  .menu-reason {
    display: block;
    padding: 0 var(--space-3) var(--space-2);
    font-size: var(--text-xs);
    color: var(--muted);
  }
  .action-menu button {
    display: flex;
    align-items: center;
    justify-content: start;
    gap: var(--space-2);
    min-height: 32px;
    width: 100%;
    text-align: left;
    background: none;
    border: 0;
    color: var(--text);
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-s);
    font-weight: normal;
  }
  .menu-group + .menu-group {
    border-top: 1px solid var(--border);
    padding-top: var(--space-1);
    margin-top: var(--space-1);
  }
  .menu-label {
    display: block;
    color: var(--muted);
    font-size: var(--text-xs);
    padding: var(--space-1) var(--space-3);
  }
  .action-menu button:hover {
    background: var(--surface-2);
  }
  .asset-main {
    min-width: 0;
    container-type: inline-size;
  }
  .document-body {
    max-width: 76ch;
    font-size: var(--text-m);
    line-height: var(--leading);
    margin: 0;
    min-width: 0;
  }
  .document-body :global(.md) {
    padding: 0;
    border: 0;
    background: none;
  }
  .document-body :global(blockquote) {
    border-inline-start: 2px solid var(--border-strong);
    padding: var(--space-2) var(--space-4);
    margin: var(--space-5) 0;
    color: var(--muted);
  }
  .document-body :global(.markdown > p:first-child) {
    margin-top: 0;
  }
  .document-body :global(.markdown h2) {
    margin-top: var(--space-6);
  }
  .view-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    margin-bottom: var(--space-4);
  }
  .view-heading h3 {
    margin: 0;
    font-size: var(--text-l);
  }
  .heading-navigation {
    border: 0;
    background: none;
    margin: 0 0 var(--space-5);
    padding: 0;
  }
  .heading-navigation > summary {
    min-height: var(--control-height);
    padding: var(--space-2) 0;
    background: none;
    border: 0;
    font-size: var(--text-xs);
    color: var(--muted);
  }
  .heading-navigation ul {
    list-style: none;
    padding: 0;
    margin: var(--space-2) 0 0;
  }
  .heading-navigation li {
    margin: 0 0 var(--space-2);
    font-size: var(--text-s);
    line-height: var(--leading);
  }
  .heading-navigation a {
    display: block;
    padding: var(--space-1) 0;
    color: var(--muted);
  }
  .heading-navigation a:hover {
    color: var(--accent);
  }
  @container (inline-size >= 60rem) {
    .reading-layout.has-outline {
      display: grid;
      grid-template-columns: minmax(0, 76ch) minmax(150px, 1fr);
      gap: var(--space-7);
    }
    .document-body {
      grid-row: 1;
      grid-column: 1;
    }
    .heading-navigation {
      grid-row: 1;
      grid-column: 2;
      align-self: start;
      position: sticky;
      top: calc(var(--top-inset) + var(--space-5));
      margin: 0;
    }
    .heading-navigation > summary {
      font-weight: var(--weight-strong);
      font-size: var(--text-xs);
    }
  }
  .task-form {
    max-width: 640px;
    gap: var(--space-4);
    margin: 0;
  }
  .task-form > p {
    margin: 0;
  }
  .task-submit {
    display: flex;
    align-items: center;
    gap: var(--space-4);
  }
  .feedback-view {
    margin: 0;
  }
  .feedback-history {
    margin-top: var(--space-6);
    border-top: 1px solid var(--border);
    padding-top: var(--space-5);
  }
  .feedback-history h3 {
    margin: 0;
  }
  .reading-feedback {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-4);
    max-width: 76ch;
    margin-top: var(--space-6);
    padding-top: var(--space-4);
    border-top: 1px solid var(--border);
    font-size: var(--text-xs);
    color: var(--muted);
  }
  .asset-definition {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: var(--space-3) var(--space-5);
    font-size: var(--text-s);
    margin: 0 0 var(--space-6);
  }
  .asset-definition dt {
    color: var(--muted);
  }
  .asset-definition dd {
    margin: 0;
  }
  .asset-details {
    max-width: 880px;
  }
  .asset-details > section {
    margin-top: var(--space-6);
  }
  .asset-details h3 {
    font-size: var(--text-m);
    margin: 0 0 var(--space-4);
  }
  .asset-details h4 {
    font-size: var(--text-s);
    margin: var(--space-5) 0 var(--space-3);
  }
  .asset-details table {
    font-size: var(--text-s);
  }
  .history-list {
    list-style: none;
    padding: 0;
  }
  .history-list li {
    display: flex;
    gap: var(--space-4);
    align-items: start;
    margin-bottom: var(--space-4);
  }
  .history-list p {
    margin: var(--space-1) 0;
  }
  @media (width < 48rem) {
    .action-menu button {
      min-height: var(--control-height);
    }
    .asset-definition {
      grid-template-columns: 1fr;
      gap: var(--space-1);
    }
    .asset-definition dd {
      margin-bottom: var(--space-3);
    }
    .reading-feedback {
      gap: var(--space-1) var(--space-4);
    }
    .reading-feedback > span {
      flex-basis: 100%;
    }
  }
</style>
