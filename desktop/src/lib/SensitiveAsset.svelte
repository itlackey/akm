<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import { api, apiPost } from "./client";
  import { navigate } from "./navigation";
  import { explain } from "./messages";
  import { showToast } from "./state/toasts.svelte";
  import SensitiveEditor from "./SensitiveEditor.svelte";
  import Icon from "./Icon.svelte";
  import BundleChanges from "./BundleChanges.svelte";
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
    warnings = $state<string[]>([]),
    heading = $state<HTMLElement>();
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
    await tick();
    heading?.focus({ preventScroll: true });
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
    showToast({
      title: `${info.name} deleted`,
      ...(result.warnings.length ? { kind: "warning", detail: result.warnings.join(" ") } : {}),
    });
    deleting = false;
    await tick();
    onChanged?.();
    await navigate("/library/files?" + new URLSearchParams({ bundle: info.bundle, path: info.location.parent }));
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
  {#if editing && info}<SensitiveEditor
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
    <PageHeader {level} title={info.name} bind:heading>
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
        {#if level === 1 && info}{#key info}<BundleChanges
              bundle={info.bundle}
              onDone={() => heading?.focus()}
            />{/key}{/if}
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
    max-inline-size: var(--form-max);
    margin-inline: auto;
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
