<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { apiPost, appHref, pickFolder } from "./client";
  import { navigate } from "./navigation";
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
    missing = $state(false),
    failure = $state<{ title: string; error: unknown } | null>(null),
    sourceInput = $state<HTMLInputElement>();

  $effect(() => {
    workspace.guard.dirty = !busy && (source !== given || name !== "" || writable);
    workspace.guard.what = "This bundle has not been added.";
  });
  onDestroy(() => {
    workspace.guard.dirty = false;
  });
  async function add() {
    if (busy) return;
    missing = !source.trim();
    if (missing) return sourceInput?.focus();
    busy = true;
    failure = null;
    const before = new Set(listing.bundles.map((bundle) => bundle.name));
    try {
      await apiPost("/bundles/add", { source, name, writable });
      await reload();
      const added = workspace.bundles.find((bundle) => !before.has(bundle.name));
      showToast({ title: added ? `Bundle “${added.name}” added` : "Bundle added" });
      await navigate("/settings/bundles", true);
    } catch (error) {
      failure = { title: "The bundle was not added", error };
    } finally {
      busy = false;
    }
  }
  async function browse() {
    failure = null;
    try {
      const folder = await pickFolder(source);
      if (folder !== null) source = folder;
    } catch (error) {
      failure = { title: "The folder dialog did not open", error };
    }
    await tick();
    sourceInput?.focus();
  }
</script>

<form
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
          required
          placeholder="github:owner/repository"
          aria-invalid={missing && !source.trim() ? "true" : undefined}
          aria-describedby="bundle-source-hint bundle-source-error"
          autocomplete="off"
          spellcheck="false"
        />
        <button class="btn-secondary" type="button" onclick={browse}>Browse folders…</button>
      </div>
      <p class="field-hint" id="bundle-source-hint">A folder, a Git address, an npm package or a website.</p>
      {#if missing && !source.trim()}<p class="field-error" id="bundle-source-error">Enter a location.</p>{/if}
    </div>
    <div class="field">
      <label class="field-label" for="bundle-name">Name (optional)</label>
      <input
        id="bundle-name"
        bind:value={name}
        aria-describedby="bundle-name-hint"
        autocomplete="off"
        spellcheck="false"
      />
      <p class="field-hint" id="bundle-name-hint">Empty takes it from the location.</p>
    </div>
    <div>
      <label class="check-label"
        ><input type="checkbox" aria-describedby="bundle-writable-hint" bind:checked={writable} /> akm can change files in
        this bundle</label
      >
      <p class="field-hint check-hint" id="bundle-writable-hint">
        For a Git address. akm can already change a folder on this computer.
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

<style>
  form {
    max-inline-size: var(--form-max);
  }
</style>
