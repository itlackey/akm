<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import { api, appHref, appPath, type PostResult } from "./client";
  import { explain } from "./messages";
  import type { DocumentAnswer } from "./library-load";
  import { headerFacts } from "./library-model";
  import LibraryEditor from "./LibraryEditor.svelte";
  import Markdown from "./Markdown.svelte";
  import AssetHeader from "./ui/AssetHeader.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Unread from "./ui/Unread.svelte";
  import Notice from "./ui/Notice.svelte";
  import Properties from "./Properties.svelte";
  import { navigate } from "./navigation";
  let {
    answer,
    bundle,
    file,
    onSaved,
  }: {
    /** The file as it is on disk, and akm's reading of it. */
    answer: DocumentAnswer;
    bundle: string;
    file: string;
    /** The file was saved. `became` is there when akm now reads an asset from it. */
    onSaved: (at: { bundle: string; file: string }, unchanged: boolean, became?: { ref: string | null }) => void;
  } = $props();
  const read = $derived(answer.current);
  const source = $derived(read?.file ?? null);
  /** Why there is no file to show. */
  const refusal = $derived(read && !read.file ? read.fileError?.message : "");
  const properties = $derived(read?.properties ?? null);
  const propertiesFailure = $derived((read && "propertiesError" in read && read.propertiesError) || "");
  const name = $derived(file.split("/").at(-1) ?? file);
  /** The file is written in where it is read. */
  const editing = $derived(page.url.searchParams.get("view") === "edit" && !!source?.actions.edit.allowed);
  const facts = $derived(headerFacts(properties));
  const known = $derived(facts.rest.filter((entry) => !entry.automatic));
  const hasRail = $derived(!!source && known.length > 0 && !properties?.error);
  /** Why search does not find this file. */
  const refused = $derived(read && "unreadable" in read ? read.unreadable : undefined);
  /** This file's address, to read or to edit. */
  function viewHref(edit: boolean) {
    const query = new URLSearchParams(page.url.search);
    if (edit) query.set("view", "edit");
    else query.delete("view");
    return `${appPath(page.url.pathname)}?${query}`;
  }
  async function saved(result: PostResult<"/desktop/file/save">) {
    const found = (await api("/desktop/document", { bundle, file })).asset?.durableRef ?? null;
    if (!found) await answer.refresh();
    if (result.warnings?.length) return;
    if (!found) await navigate(viewHref(false), true);
    onSaved({ bundle, file }, result.unchanged, found ? { ref: found } : undefined);
  }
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
        {#if refusal || (source && answer.error)}<ErrorBlock
            title="The file could not load"
            error={refusal || answer.error}
            retry={() => answer.refresh()}
          />{/if}
        {#if source}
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
        {:else if !read}<Unread {answer} title="The file could not load" label="Opening the file…" rows={8} />{/if}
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
