<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { apiPost, appHref } from "./client";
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
  /** Why search does not find this file. */
  const refused = $derived(source?.ref ? undefined : unreadable);
  const controller = new AbortController();
  // Everything the page needs is read before any of it is drawn, so what is on screen does not move.
  async function load() {
    error = null;
    try {
      const read = await libraryRead("/desktop/file", { bundle, file }, controller.signal);
      const at = { bundle, path: file, content: read.content };
      const [checked, found] = await Promise.all([
        // Why akm does not index this file, when it is an asset it could not read: akm's own reason.
        apiPost("/documents/check", at).catch(() => null),
        apiPost("/documents/frontmatter", at).catch((cause: Error) => cause),
      ]);
      if (controller.signal.aborted) return;
      unreadable = checked?.unreadable;
      if (found instanceof Error) propertiesFailure = found.message;
      else properties = found;
      source = read;
    } catch (cause) {
      if (!controller.signal.aborted) error = cause;
    }
  }
  onMount(load);
  onDestroy(() => controller.abort());
</script>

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
{#if error}<ErrorBlock title="The file could not load" {error} retry={load} />
{:else if source}
  {#if refused}<div role="status">
      <Notice tone="warn">
        <p>akm could not read this file as an asset, so search does not find it.</p>
        <p class="reason">{refused.reason}{refused.line ? ` (line ${refused.line})` : ""}</p>
      </Notice>
    </div>{/if}
  {#if !refused || !properties?.error}<Properties {properties} failure={propertiesFailure} />{/if}
  {#if properties?.markdown}<Markdown
      content={source.content}
      bodyStart={properties.bodyStart}
      ref={source.ref ?? ""}
    />{:else}<pre class="code">{source.content}</pre>{/if}
{:else}<Loading label="Opening the file…" rows={8} />{/if}

<style>
  .reason {
    white-space: pre-line;
  }
  pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
