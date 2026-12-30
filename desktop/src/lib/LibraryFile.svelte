<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { ApiError, apiPost, appHref } from "./client";
  import { explain } from "./messages";
  import { headerFacts, libraryRead } from "./library-model";
  import Markdown from "./Markdown.svelte";
  import AssetHeader from "./ui/AssetHeader.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import Properties from "./Properties.svelte";
  import type { FrontmatterRead, Source, TextCheck } from "./types";
  let { bundle, file, returnTo }: { bundle: string; file: string; returnTo: string } = $props();
  let source = $state<Source | null>(null),
    error = $state<unknown>(null),
    properties = $state<FrontmatterRead | null>(null),
    propertiesFailure = $state(""),
    unreadable = $state<TextCheck["unreadable"]>();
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
      source = read.file;
      void import("./MarkdownEditor.svelte");
    } catch (cause) {
      if (!controller.signal.aborted) error = cause;
    }
  }
  onMount(load);
  onDestroy(() => controller.abort());
</script>

<div class="document-page">
  <div class={["document-columns", { "with-rail": hasRail }]}>
    <div class="document-head">
      <AssetHeader
        level={2}
        title={file.split("/").at(-1) ?? file}
        description={facts.description}
        edit={source
          ? {
              href: appHref("/library/edit?" + new URLSearchParams({ bundle, file, returnTo })),
              allowed: source.actions.edit.allowed,
              reason: source.actions.edit.allowed ? "" : explain(source.actions.edit.reason).message,
            }
          : undefined}
      >
        {#if source && !source.ref}<span>Not in the search index</span>{/if}
        {#if facts.updated}<span>Updated {facts.updated}</span>{/if}
        {#if facts.tags}<span>Tags: {facts.tags}</span>{/if}
      </AssetHeader>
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
</div>

<style>
  .reason {
    white-space: pre-line;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
