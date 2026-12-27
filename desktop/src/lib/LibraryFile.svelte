<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { apiPost, appHref } from "./client";
  import { explain } from "./messages";
  import { libraryRead } from "./library-model";
  import Markdown from "./Markdown.svelte";
  import AssetHeader from "./ui/AssetHeader.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Properties from "./Properties.svelte";
  import type { FrontmatterRead, Source, TextCheck } from "./types";
  let { bundle, file, returnTo }: { bundle: string; file: string; returnTo: string } = $props();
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

<AssetHeader
  level={2}
  title={file.split("/").at(-1) ?? file}
  edit={source
    ? {
        href: appHref("/library/edit?" + new URLSearchParams({ bundle, file, returnTo })),
        allowed: source.actions.edit.allowed,
        reason: source.actions.edit.allowed ? "" : explain(source.actions.edit.reason).message,
      }
    : undefined}
/>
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
