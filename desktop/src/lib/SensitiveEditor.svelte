<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy, tick, untrack } from "svelte";
  import { beforeNavigate } from "$app/navigation";
  import { apiPost, saveContent } from "./client";
  import { navigate } from "./navigation";
  import { setUnsaved } from "./drafts";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import type { Bundle, SensitiveValue, SensitiveWriteResult } from "./types";
  let {
    bundle = "",
    file = "",
    type = "env",
    creating = false,
    named = "",
    bundles = [],
    onSaved,
    onCancel,
  }: {
    bundle?: string;
    file?: string;
    type?: "env" | "secret";
    creating?: boolean;
    /** The name the person already gave the new file. */
    named?: string;
    bundles?: Bundle[];
    onSaved?: (result: SensitiveWriteResult) => void | Promise<void>;
    onCancel?: () => void;
  } = $props();
  let name = $state(untrack(() => named)),
    content = $state(""),
    original = "",
    revision = "",
    busy = $state(false),
    loaded = $state(false),
    dirty = $state(false),
    asked = $state(false),
    error = $state(""),
    alive = true;
  let pending = $state(""),
    pendingDelta = 0,
    approved = "",
    asking = $state(false),
    form = $state<HTMLFormElement>(),
    editor = $state<HTMLTextAreaElement>();
  const writable = $derived(bundles.filter((item) => item.writeBlocker === null));
  const noun = $derived(type === "env" ? "environment file" : "secret");
  function changed() {
    dirty = true;
    setUnsaved(true);
  }
  beforeNavigate((event) => {
    if (approved && event.to?.url.href === approved) {
      approved = "";
      return;
    }
    if (!dirty && !busy) return;
    event.cancel();
    if (busy) {
      error = "Wait for the current file operation to finish.";
      return;
    }
    if (event.to && !event.willUnload && !asking) {
      pending = event.to.url.href;
      pendingDelta = event.type === "popstate" ? (event.delta ?? 0) : 0;
      asking = true;
    }
  });
  function cancel() {
    if (dirty) {
      pending = "";
      asking = true;
    } else onCancel?.();
  }
  async function discard() {
    dirty = false;
    setUnsaved(false);
    content = "";
    original = "";
    if (pending) {
      approved = pending;
      // Kit restored the cancelled traversal. Retry it, rather than inserting
      // another history entry and losing the user's Forward destination.
      if (pendingDelta) history.go(pendingDelta);
      else await navigate(pending);
    } else onCancel?.();
  }
  async function save() {
    asked = true;
    if (creating && (!bundle || !name.trim())) {
      await tick();
      form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    busy = true;
    setUnsaved(true);
    error = "";
    const destination = creating
      ? `${type === "env" ? "env" : "secrets"}/${name.trim()}${type === "env" && !name.trim().endsWith(".env") ? ".env" : ""}`
      : file;
    try {
      const result = await apiPost(creating ? "/desktop/sensitive/create" : "/desktop/sensitive/save", {
        bundle,
        file: destination,
        content: creating ? content : saveContent(original, content),
        ...(creating ? {} : { revision }),
      });
      if (!alive) return;
      dirty = false;
      setUnsaved(false);
      content = "";
      original = "";
      void onSaved?.(result);
    } catch (cause) {
      if (alive) error = (cause as Error).message;
    } finally {
      if (alive) {
        busy = false;
        setUnsaved(dirty);
      }
    }
  }
  onMount(async () => {
    busy = true;
    try {
      if (creating) {
        bundle = writable.find((item) => item.name === bundle)?.name ?? writable[0]?.name ?? "";
      } else {
        const result = await apiPost("/desktop/sensitive/reveal", { bundle, file });
        if (!alive) return;
        original = result.content;
        content = original.replace(/\r\n?/g, "\n");
        revision = result.revision;
      }
      loaded = true;
      await tick();
      editor?.focus();
    } catch (cause) {
      if (alive) error = (cause as Error).message;
    } finally {
      if (alive) busy = false;
    }
  });
  onDestroy(() => {
    alive = false;
    content = "";
    original = "";
    setUnsaved(false);
  });
</script>

<section class="sensitive-editor" aria-label={creating ? `Create ${noun}` : `Edit ${noun}`}>
  <PageHeader level={2} title={creating ? `New ${noun}` : `Edit ${file.split("/").at(-1)}`}
    >Unsaved text is lost if you leave this page.</PageHeader
  >
  {#if error}<ErrorBlock title={loaded ? "The file was not saved" : "The file could not open"} {error} />{/if}
  {#if loaded}<form
      novalidate
      bind:this={form}
      onsubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div class="settings-fields">
        {#if creating}<Field label="Bundle" error={asked && !bundle ? "No bundle accepts changes." : ""}>
            {#snippet children(field)}<select {...field} bind:value={bundle} disabled={busy} onchange={changed}
                >{#each bundles as item}<option value={item.name} disabled={item.writeBlocker !== null}
                    >{item.name}{item.writeBlocker === null ? "" : " (read only)"}</option
                  >{/each}</select
              >{/snippet}
          </Field>
          <Field label="File name" error={asked && !name.trim() ? "Enter a name." : ""}>
            {#snippet children(field)}<input
                {...field}
                bind:value={name}
                oninput={changed}
                required
                disabled={busy}
                autocomplete="off"
                placeholder={type === "env" ? "service.env" : "api-key"}
              />{/snippet}
          </Field>{/if}
        <Field label="File contents">
          {#snippet children(field)}<textarea
              {...field}
              bind:this={editor}
              bind:value={content}
              oninput={changed}
              disabled={busy}
              spellcheck="false"
              autocomplete="off"
              autocapitalize="off"></textarea>{/snippet}
        </Field>
      </div>
      <div class="settings-footer sticky-footer" data-bottom-bar>
        <span class="muted sr-only-phone" role="status">{dirty ? "Unsaved changes" : ""}</span>
        <div class="btn-row">
          <button type="button" class="btn-secondary" disabled={busy} onclick={cancel}>Cancel</button><button
            disabled={busy || (!creating && !dirty)}
            >{busy ? "Saving…" : creating ? `Create ${noun}` : "Save changes"}</button
          >
        </div>
      </div>
    </form>{:else if busy}<Loading label="Opening the editor…" rows={8} />{:else}<button
      class="btn-secondary"
      onclick={() => onCancel?.()}>Back to file</button
    >{/if}
</section>
<ConfirmDialog
  bind:open={asking}
  title="Discard unsaved changes?"
  confirm="Discard changes"
  cancel="Keep editing"
  danger
  onconfirm={discard}
  oncancel={() => {
    pending = "";
    editor?.focus();
  }}
/>

<style>
  .sensitive-editor {
    max-width: var(--reading-max);
  }
  .sensitive-editor form {
    max-inline-size: var(--form-max);
  }
  .sensitive-editor textarea {
    font-family: var(--mono);
    min-height: 25vh;
    resize: vertical;
    line-height: var(--leading);
  }
  .settings-footer {
    background: var(--surface);
  }
  /* On a phone the page scrolls and not the pane, so the bar stands on the window's edge, as the editor's does. */
  @media (width < 48rem) {
    .sensitive-editor {
      padding-block-end: calc(var(--control-height) + 2 * var(--space-3));
    }
    .settings-footer {
      position: fixed;
      inset-inline: 0;
      padding: var(--space-3) var(--page-inset);
      background: var(--bg);
      box-shadow: var(--shadow-sticky);
    }
  }
</style>
