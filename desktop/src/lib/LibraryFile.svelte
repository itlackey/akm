<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { page } from "$app/state";
  import { ApiError, apiPost, appHref, appPath, type PostResult } from "./client";
  import { explain } from "./messages";
  import { headerFacts, libraryRead } from "./library-model";
  import LibraryEditor from "./LibraryEditor.svelte";
  import Markdown from "./Markdown.svelte";
  import AssetHeader from "./ui/AssetHeader.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import Properties from "./Properties.svelte";
  import { navigate } from "./navigation";
  import type { FrontmatterRead, Source, TextCheck } from "./types";
  let {
    bundle,
    file,
    onSaved,
  }: {
    bundle: string;
    file: string;
    /** The file was saved; `found` is the asset akm now reads from it, null when it reads none. */
    onSaved: (at: { bundle: string; file: string }, unchanged: boolean, found: string | null) => void;
  } = $props();
  let source = $state<Source | null>(null),
    error = $state<unknown>(null),
    properties = $state<FrontmatterRead | null>(null),
    propertiesFailure = $state(""),
    unreadable = $state<TextCheck["unreadable"]>(),
    found: string | null = null;
  const name = $derived(file.split("/").at(-1) ?? file);
  /** The file is written in where it is read. */
  const editing = $derived(
    page.url.searchParams.get("view") === "edit" && !error && (!source || source.actions.edit.allowed),
  );
  const facts = $derived(headerFacts(properties));
  const known = $derived(facts.rest.filter((entry) => !entry.automatic));
  const hasRail = $derived(!!source && !error && known.length > 0 && !properties?.error);
  /** Why search does not find this file. */
  const refused = $derived(source?.ref ? undefined : unreadable);
  const controller = new AbortController();
  // Everything the page needs is read before any of it is drawn, so what is on screen does not move.
  async function load() {
    error = null;
    try {
      const read = await libraryRead("/desktop/document", { bundle, file }, controller.signal);
      if (!read.file) throw new ApiError(read.fileError?.message ?? "", read.fileError?.code);
      // Why akm does not index this file, when it is an asset it could not read: akm's own reason.
      const checked = await apiPost("/documents/check", { bundle, path: file, content: read.file.content }).catch(
        () => null,
      );
      if (controller.signal.aborted) return;
      unreadable = checked?.unreadable;
      properties = read.properties;
      propertiesFailure = ("propertiesError" in read && read.propertiesError) || "";
      found = read.asset?.durableRef ?? null;
      source = read.file;
      void import("./MarkdownEditor.svelte");
    } catch (cause) {
      if (!controller.signal.aborted) error = cause;
    }
  }
  /** This file's address, to read or to edit. */
  function viewHref(edit: boolean) {
    const query = new URLSearchParams(page.url.search);
    if (edit) query.set("view", "edit");
    else query.delete("view");
    return `${appPath(page.url.pathname)}?${query}`;
  }
  async function saved(result: PostResult<"/desktop/file/save">) {
    await load();
    if (error) throw error;
    if (result.warnings?.length) return;
    if (!found) await navigate(viewHref(false), true);
    onSaved({ bundle, file }, result.unchanged, found);
  }
  onMount(load);
  onDestroy(() => controller.abort());
</script>

{#snippet header()}
  <AssetHeader
    level={2}
    title={name}
    compact={editing}
    description={editing ? undefined : facts.description}
    edit={source && !editing
      ? {
          href: appHref(viewHref(true)),
          allowed: source.actions.edit.allowed,
          reason: source.actions.edit.allowed ? "" : explain(source.actions.edit.reason).message,
        }
      : undefined}
  >
    {#if source && !source.ref}<span>Not in the search index</span>{/if}
    {#if facts.updated && !editing}<span>Updated {facts.updated}</span>{/if}
    {#if facts.tags && !editing}<span>Tags: {facts.tags}</span>{/if}
  </AssetHeader>
{/snippet}

{#if editing && source}<LibraryEditor
    opened={source}
    front={properties}
    href={appHref(viewHref(false))}
    {header}
    onSaved={saved}
  />
{:else}<div class="document-page">
    <div class={["document-columns", { "with-rail": hasRail }]}>
      <div class="document-head">
        {@render header()}
      </div>
      {#if hasRail}<aside class="rail" aria-label="Properties">
          <dl class="kv"><Properties entries={known} /></dl>
        </aside>{/if}
      <div class="document-text">
        {#if error}<ErrorBlock title="The file could not load" {error} retry={load} />
        {:else if source}
          {#if refused}<div role="status">
              <Notice tone="warn">
                <p>akm could not read this file as an asset, so search does not find it.</p>
                <p class="reason">{refused.reason}{refused.line ? ` (line ${refused.line})` : ""}</p>
              </Notice>
            </div>{/if}
          {#if propertiesFailure}<Notice><p>Properties are not shown. {propertiesFailure}</p></Notice>
          {:else if properties?.error && !refused}<Notice tone="warn" title="The properties cannot be read">
              <p>{properties.error.reason}{properties.error.line ? ` (line ${properties.error.line})` : ""}</p>
            </Notice>{/if}
          {#if properties?.markdown}<Markdown
              content={source.content}
              bodyStart={properties.bodyStart}
              ref={source.ref ?? ""}
            />{:else}<pre class="code">{source.content}</pre>{/if}
        {:else}<Loading label="Opening the file…" rows={8} />{/if}
      </div>
    </div>
  </div>{/if}

<style>
  .reason {
    white-space: pre-line;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
