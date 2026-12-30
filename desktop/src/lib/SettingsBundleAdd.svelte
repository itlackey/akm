<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { apiPost, appHref, canPickFolder, NO_FOLDER_DIALOG, pickFolder } from "./client";
  import { explain } from "./messages";
  import { wayOn } from "./navigation";
  import type { SettingsBundleResponse } from "./settings-presenter";
  import { showToast } from "./state/toasts.svelte";
  import { workspace } from "./state/workspace.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";

  let {
    source: given,
    listing,
    reload,
  }: { source: string; listing: SettingsBundleResponse; reload: () => Promise<void> } = $props();
  let source = $state(untrack(() => given)),
    name = $state(""),
    writable = $state(false),
    busy = $state(false),
    /** What is wrong at a field, by the field. */
    problems = $state<{ location?: string; name?: string }>({}),
    failure = $state<{ title: string; error: unknown } | null>(null),
    form = $state<HTMLFormElement>(),
    sourceInput = $state<HTMLInputElement>();

  /** A folder on this computer, which akm can always change; anything else it downloads. */
  const folder = $derived(/^(~|\.{0,2}[\\/]|[a-z]:[\\/]|file:)/i.test(source.trim()));
  const pickable = canPickFolder();
  $effect(() => {
    workspace.guard.dirty = !busy && (source !== given || name !== "" || writable);
    workspace.guard.what = "This bundle has not been added.";
  });
  let left = false;
  onDestroy(() => {
    left = true;
    workspace.guard.dirty = false;
  });
  async function add() {
    if (busy) return;
    failure = null;
    problems = source.trim() ? {} : { location: "Enter a location." };
    if (problems.location) return focusProblem();
    busy = true;
    const goOn = wayOn();
    const before = new Set(listing.bundles.map((bundle) => bundle.name));
    try {
      await apiPost("/bundles/add", { source, name, writable: writable && !folder });
      await reload();
      const added = workspace.bundles.find((bundle) => !before.has(bundle.name));
      showToast({ title: added ? `Bundle “${added.name}” added` : "Bundle added" });
      await goOn("/settings/bundles");
    } catch (error) {
      const { about, message } = explain(error);
      // A download takes long enough to go elsewhere meanwhile.
      if (left) showToast({ kind: "error", title: "The bundle was not added", detail: message });
      else if (about === "location" || about === "name") problems = { [about]: message };
      else failure = { title: "The bundle was not added", error };
    } finally {
      busy = false;
      if (problems.location || problems.name) void focusProblem();
    }
  }
  async function focusProblem() {
    await tick();
    form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }
  async function browse() {
    if (!pickable) return;
    failure = null;
    try {
      const picked = await pickFolder(source);
      if (picked !== null) source = picked;
      problems = {};
    } catch (error) {
      failure = { title: "The folder dialog did not open", error };
    }
    await tick();
    sourceInput?.focus();
  }
</script>

<form
  bind:this={form}
  novalidate
  aria-busy={busy}
  onsubmit={(event) => {
    event.preventDefault();
    void add();
  }}
>
  <div class="settings-fields">
    <div class="field">
      <label class="field-label" for="bundle-source">Location</label>
      <div class="field-control">
        <input
          id="bundle-source"
          bind:this={sourceInput}
          bind:value={source}
          oninput={() => (problems.location = "")}
          required
          placeholder="github:owner/repository"
          aria-invalid={problems.location ? "true" : undefined}
          aria-describedby="bundle-source-hint{problems.location ? ' bundle-source-error' : ''}"
          autocomplete="off"
          spellcheck="false"
        />
        <button
          class="btn-secondary"
          type="button"
          aria-disabled={!pickable}
          aria-describedby={pickable ? undefined : "bundle-source-hint"}
          onclick={browse}>Browse folders…</button
        >
      </div>
      <p class="field-hint" id="bundle-source-hint">
        A folder, a Git address, an npm package or a website.
        {pickable ? "" : NO_FOLDER_DIALOG}
      </p>
      {#if problems.location}<p class="field-error" id="bundle-source-error">{problems.location}</p>{/if}
    </div>
    <div class="field">
      <label class="field-label" for="bundle-name">Name (optional)</label>
      <input
        id="bundle-name"
        bind:value={name}
        oninput={() => (problems.name = "")}
        aria-invalid={problems.name ? "true" : undefined}
        aria-describedby="bundle-name-hint{problems.name ? ' bundle-name-error' : ''}"
        autocomplete="off"
        spellcheck="false"
      />
      <p class="field-hint" id="bundle-name-hint">Empty takes it from the location.</p>
      {#if problems.name}<p class="field-error" id="bundle-name-error">{problems.name}</p>{/if}
    </div>
    <div>
      <label class="check-label"
        ><input
          type="checkbox"
          aria-describedby="bundle-writable-hint"
          disabled={folder}
          bind:checked={() => folder || writable, (next) => (writable = next)}
        /> akm can change files in this bundle</label
      >
      <p class="field-hint check-hint" id="bundle-writable-hint">
        {folder
          ? "akm can change a folder on this computer. You can turn this off once the bundle is added."
          : "Only for a Git address."}
      </p>
    </div>
  </div>
  {#if failure}<ErrorBlock title={failure.title} error={failure.error} />{/if}
  <div class="settings-footer">
    <div class="btn-row">
      <a class="btn btn-secondary" href={appHref("/settings/bundles")}>Cancel</a>
      <button aria-disabled={busy}>{busy ? "Adding…" : "Add bundle"}</button>
    </div>
  </div>
</form>
