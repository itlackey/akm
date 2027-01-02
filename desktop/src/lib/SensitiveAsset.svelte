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
  import { filesChanged, gitOf } from "./state/library.svelte";
  import { showToast } from "./state/toasts.svelte";
  import SensitiveEditor from "./SensitiveEditor.svelte";
  import Icon from "./Icon.svelte";
  import BundleChanges from "./BundleChanges.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import type { SensitiveInfo, SensitiveValue } from "./types";
  let {
    ref = "",
    bundle = "",
    file = "",
    level = 2,
    editing = $bindable(false),
    lost,
  }: {
    ref?: string;
    bundle?: string;
    file?: string;
    /** 1 where the file is the page, 2 in the Files pane. */
    level?: 1 | 2;
    /** Its editor is open: what is typed there is kept nowhere else, so the page stays whatever becomes of the file. */
    editing?: boolean;
    /** Why the file cannot be read any more. */
    lost?: unknown;
  } = $props();
  let info = $state<SensitiveInfo | null>(null),
    git = $state.raw<ReturnType<typeof gitOf>>();
  let content = $state<string | null>(null),
    busy = $state(false),
    error = $state(""),
    generation = 0;
  let deleting = $state(false),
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
      git = gitOf(info.bundle);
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
    void filesChanged(info.bundle);
    await navigate("/library/files?" + new URLSearchParams({ bundle: info.bundle, path: info.location.parent }));
  }
  async function saved(result: { warnings: string[] }) {
    editing = false;
    hide();
    showToast({ title: "Changes saved" });
    warnings = result.warnings;
    await load();
    void filesChanged(info?.bundle);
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
  {#if editing && lost}<ErrorBlock
      title="This file could not be read again. Your text is still here."
      error={lost}
    />{/if}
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
        >
          {busy ? "Opening…" : content === null ? "Show" : "Hide"}
        </button>
        <button
          class="btn-secondary"
          disabled={busy}
          aria-disabled={info?.actions.edit.allowed ? undefined : "true"}
          aria-describedby={info?.actions.edit.allowed ? undefined : "protected-reason"}
          onclick={() => {
            if (!info?.actions.edit.allowed) return;
            hide();
            editing = true;
          }}
        >
          <Icon name="edit" />Edit
        </button>
        {#if level === 1 && git}<BundleChanges {git} onDone={() => heading?.focus()} />{/if}
        {const kept = $derived(!info || info.actions.delete.allowed ? "" : explain(info.actions.delete.reason).message)}
        <button
          type="button"
          class="btn-quiet btn-delete"
          title={kept || undefined}
          aria-disabled={kept ? "true" : undefined}
          aria-describedby={kept ? "protected-delete-reason" : undefined}
          onclick={() => {
            if (kept) return;
            hide();
            deleting = true;
          }}
        >
          <Icon name="trash" />Delete file…
        </button>{#if kept}<span class="sr-only" id="protected-delete-reason">{kept}</span>{/if}
      {/snippet}
      <span>{info.type === "env" ? "Environment file" : "Secret"} in {info.bundle}</span>
      {#if !info.actions.edit.allowed}<span id="protected-reason">
          {explain(info.actions.edit.reason).message}
        </span>{/if}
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
  {#each warnings as warning (warning)}<p class="notice notice-warn">{warning}</p>{/each}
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
