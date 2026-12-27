<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { apiPost, appHref } from "./client";
  import { libraryRead } from "./library-model";
  import Icon from "./Icon.svelte";
  import Markdown from "./Markdown.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Properties from "./Properties.svelte";
  import type { FrontmatterRead, Source, TextCheck } from "./types";
  let {
    bundle,
    file,
    returnTo,
    folderHref = "",
  }: { bundle: string; file: string; returnTo: string; folderHref?: string } = $props();
  let source = $state<Source | null>(null),
    error = $state(""),
    properties = $state<FrontmatterRead | null>(null),
    propertiesFailure = $state(""),
    unreadable = $state<TextCheck["unreadable"]>();
  const controller = new AbortController();
  onMount(() => {
    libraryRead("/desktop/file", { bundle, file }, controller.signal)
      .then(async (value) => {
        source = value;
        // Why akm does not index this file, when it is an asset it could not read: akm's own reason.
        void apiPost("/documents/check", { bundle, path: file, content: value.content })
          .then((checked) => (unreadable = checked.unreadable))
          .catch(() => undefined);
        try {
          properties = await apiPost("/documents/frontmatter", { bundle, path: file, content: value.content });
        } catch (cause) {
          if (!controller.signal.aborted) propertiesFailure = (cause as Error).message;
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) error = cause.message;
      });
  });
  onDestroy(() => controller.abort());
</script>

<PageHeader level={2} title={file.split("/").at(-1) ?? file}>
  {#snippet actions()}{#if folderHref}<a class="btn btn-quiet" href={appHref(folderHref)}>Back to folder</a
      >{/if}{#if source?.actions.edit.allowed}<a
        class="btn btn-secondary"
        href={appHref("/library/edit?" + new URLSearchParams({ bundle, file, returnTo }))}><Icon name="edit" /> Edit</a
      >{:else if source}<button class="btn btn-secondary" aria-disabled="true" aria-describedby="edit-reason"
        ><Icon name="edit" /> Edit</button
      >{/if}{/snippet}
  {#if source}<span>File in {bundle}{source.ref ? "" : ", not in the search index"}</span>
    {#if !source.actions.edit.allowed}<span id="edit-reason">{source.actions.edit.reason}</span>{/if}{/if}
</PageHeader>
{#if error}<ErrorBlock title="The file could not load" {error} />
{:else if source}
  {#if unreadable && !source.ref}<p class="notice notice-warn reason" role="status">
      akm could not read this file as an asset, so search does not find it. {unreadable.reason}{unreadable.line
        ? ` (line ${unreadable.line})`
        : ""}
    </p>{/if}
  <Properties {properties} failure={propertiesFailure} />
  {#if properties?.markdown}<Markdown
      content={source.content}
      bodyStart={properties.bodyStart}
      ref={source.ref ?? ""}
    />{:else if properties || propertiesFailure}<pre class="code">{source.content}</pre>{/if}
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
