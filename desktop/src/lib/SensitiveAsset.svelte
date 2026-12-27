<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import { api, apiPost, appHref } from "./client";
  import { explain } from "./messages";
  import { showToast } from "./state/toasts.svelte";
  import SensitiveEditor from "./SensitiveEditor.svelte";
  import Icon from "./Icon.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import MoreMenu from "./ui/MoreMenu.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import type { SensitiveInfo, SensitiveValue } from "./types";
  let {
    ref = "",
    bundle = "",
    file = "",
    level = 2,
    onChanged,
  }: {
    ref?: string;
    bundle?: string;
    file?: string;
    /** 1 where the file is the page, 2 in the Files pane. */
    level?: 1 | 2;
    /** The file was rewritten or deleted. */
    onChanged?: () => void;
  } = $props();
  let info = $state<SensitiveInfo | null>(null);
  let content = $state<string | null>(null),
    busy = $state(false),
    error = $state(""),
    generation = 0;
  let editing = $state(false),
    deleting = $state(false),
    deleted = $state(false),
    warnings = $state<string[]>([]);
  const selector = (): Record<string, string> => (ref ? { ref } : { bundle, file });
  function hide() {
    generation++;
    content = null;
    busy = false;
  }
  afterNavigate(() => {
    hide();
    editing = false;
    deleting = false;
  });
  onDestroy(hide);
  async function load() {
    try {
      info = await api("/desktop/sensitive", selector());
    } catch (cause) {
      error = (cause as Error).message;
    }
  }
  onMount(load);
  async function remove() {
    if (!info) return;
    const result = await apiPost("/desktop/sensitive/delete", {
      bundle: info.bundle,
      file: info.location.path,
      revision: info.revision,
    });
    hide();
    deleted = true;
    warnings = result.warnings;
    onChanged?.();
  }
  async function saved(result: { warnings: string[] }) {
    editing = false;
    hide();
    showToast({ title: "Changes saved" });
    warnings = result.warnings;
    await load();
    onChanged?.();
  }
  async function show() {
    const request = ++generation;
    busy = true;
    error = "";
    try {
      const result = await apiPost("/desktop/sensitive/reveal", selector());
      if (generation === request) content = result.content;
    } catch (cause) {
      if (generation === request) error = (cause as Error).message;
    } finally {
      if (generation === request) busy = false;
    }
  }
</script>

<section class="sensitive-reader" aria-label="Protected file">
  {#if deleted && info}<PageHeader {level} title="File deleted">{info.location.path}</PageHeader>
    <a
      class="btn btn-secondary"
      href={appHref("/library/files?" + new URLSearchParams({ bundle: info.bundle, path: info.location.parent }))}
      >Back to folder</a
    >
  {:else if editing && info}<SensitiveEditor
      bundle={info.bundle}
      file={info.location.path}
      type={info.type}
      onSaved={saved}
      onCancel={() => {
        editing = false;
        hide();
      }}
    />
  {:else if info}
    <PageHeader {level} title={info.name}>
      {#snippet actions()}
        <button
          class="btn-secondary"
          disabled={busy}
          aria-pressed={content !== null}
          onclick={() => (content === null ? show() : hide())}
          >{busy ? "Opening…" : content === null ? "Show" : "Hide"}</button
        >
        <button
          class="btn-secondary"
          disabled={busy}
          aria-disabled={info?.actions.edit.allowed ? undefined : "true"}
          aria-describedby={info?.actions.edit.allowed ? undefined : "protected-reason"}
          onclick={() => {
            if (!info?.actions.edit.allowed) return;
            hide();
            editing = true;
          }}><Icon name="edit" />Edit</button
        >
        <MoreMenu label="File actions">
          <button
            type="button"
            class="btn-delete"
            aria-disabled={info?.actions.delete.allowed ? undefined : "true"}
            aria-describedby={info?.actions.delete.allowed ? undefined : "protected-delete-reason"}
            onclick={() => {
              if (!info?.actions.delete.allowed) return;
              hide();
              deleting = true;
            }}>Delete file…</button
          >{#if info && !info.actions.delete.allowed}<span class="menu-reason" id="protected-delete-reason"
              >{explain(info.actions.delete.reason).message}</span
            >{/if}
        </MoreMenu>
      {/snippet}
      <span>{info.type === "env" ? "Environment file" : "Secret"} in {info.bundle}</span>
      {#if !info.actions.edit.allowed}<span id="protected-reason">{explain(info.actions.edit.reason).message}</span
        >{/if}
    </PageHeader>
    <ConfirmDialog
      bind:open={deleting}
      title={`Delete ${info.name}?`}
      confirm="Delete file"
      cancel="Keep file"
      danger
      onconfirm={remove}
    >
      {#if info.path}<p class="mono wrap">{info.path}</p>{/if}
      <p>This cannot be undone.</p>
    </ConfirmDialog>
    {#if content === null}<div class="masked" aria-label="Values hidden">••••••••</div>
    {:else}<pre class="code secret-content">{content}</pre>{/if}
  {:else if !error}<Loading label="Opening the file…" />{/if}
  {#if error}<ErrorBlock title="The file could not open" {error} />{/if}
  {#each warnings as warning}<p class="notice notice-warn">{warning}</p>{/each}
</section>

<style>
  .sensitive-reader {
    max-width: var(--reading-max);
  }
  .masked {
    padding: var(--space-5);
    background: var(--surface-2);
    border-radius: var(--radius);
    font-size: var(--text-title);
  }
  .secret-content {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    padding: var(--space-5);
    line-height: var(--leading);
  }
</style>
