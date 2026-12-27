<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick, untrack } from "svelte";
  import { apiPost, appHref, canPickFolder, NO_FOLDER_DIALOG, pickFolder } from "./client";
  import { explain } from "./messages";
  import { hasStarter } from "./setup-model";
  import SetupStep from "./SetupStep.svelte";
  import { showToast } from "./state/toasts.svelte";
  import { refreshBundles, workspace } from "./state/workspace.svelte";
  import { plural } from "./format";
  import ErrorBlock from "./ui/ErrorBlock.svelte";

  let {
    stashDir,
    open = $bindable(),
    ondone,
  }: {
    stashDir: string;
    open: string;
    /** The step has nothing left to do, or the person goes on without the rest of it. */
    ondone: () => void;
  } = $props();
  let dir = $state(untrack(() => stashDir)),
    starter = $state(true),
    busy = $state(false),
    failure = $state<{ title: string; error: unknown } | null>(null),
    dirInput = $state<HTMLInputElement>(),
    failed = $state<HTMLElement>();

  const pickable = canPickFolder();
  /** What is wrong with the folder; every other failure is told under the fields. */
  const badFolder = $derived.by(() => {
    const said = failure && explain(failure.error);
    return said?.about === "location" ? said.message : "";
  });
  const created = $derived(!workspace.unconfigured);
  const offerStarter = $derived(workspace.starter !== null && !hasStarter(workspace.bundles, workspace.starter));

  /** Create the library when there is none, then add the starter bundle when it is wanted. Safe to repeat. */
  async function run() {
    busy = true;
    failure = null;
    try {
      if (workspace.unconfigured) {
        try {
          const result = await apiPost("/setup/apply", { dir: dir.trim() || stashDir, learning: { on: false } });
          showToast({ title: `Library created at ${result.stashDir}` });
        } catch (error) {
          failure = { title: "The library could not be created", error };
          return;
        } finally {
          await refreshBundles().catch(() => undefined);
        }
      }
      if (starter && offerStarter) {
        try {
          await apiPost("/bundles/add", { source: workspace.starter!.source });
          showToast({ title: "Starter bundle added" });
        } catch (error) {
          failure = { title: "The starter bundle could not be added", error };
          return;
        } finally {
          await refreshBundles().catch(() => undefined);
        }
      }
      ondone();
    } finally {
      busy = false;
      // The button that started it may be gone, so the person goes on from the message.
      if (failure) void tick().then(() => (badFolder ? dirInput : failed)?.focus());
    }
  }
  async function browse() {
    if (!pickable) return;
    failure = null;
    try {
      const folder = await pickFolder(dir || stashDir);
      if (folder !== null) dir = folder;
    } catch (error) {
      failure = { title: "The folder dialog did not open", error };
    }
    dirInput?.focus();
  }
</script>

<SetupStep
  id="setup-library"
  number={1}
  title="Create your library"
  status={created ? plural(workspace.bundles.length, "bundle") : ""}
  done={created}
  {busy}
  bind:open
>
  {#if created}
    <p>
      {workspace.bundles.length ? workspace.bundles.map((bundle) => bundle.name).join(", ") : stashDir}
      <a class="manage" href={appHref("/settings/bundles")}>Manage bundles</a>
    </p>
  {:else}
    <div class="field">
      <label class="field-label" for="setup-dir">Location</label>
      <div class="field-control">
        <input
          id="setup-dir"
          aria-invalid={badFolder ? "true" : undefined}
          aria-describedby="setup-dir-hint{badFolder ? ' setup-dir-error' : ''}"
          bind:this={dirInput}
          bind:value={dir}
          oninput={() => (failure = null)}
          autocomplete="off"
          spellcheck="false"
        />
        <button
          class="btn-secondary"
          type="button"
          aria-disabled={!pickable}
          aria-describedby={pickable ? undefined : "setup-dir-hint"}
          onclick={browse}>Browse folders…</button
        >
      </div>
      <p class="field-hint" id="setup-dir-hint">
        The folder where akm keeps what your agents learn.
        {pickable ? "" : NO_FOLDER_DIALOG}
      </p>
      {#if badFolder}<p class="field-error" id="setup-dir-error">{badFolder}</p>{/if}
    </div>
    {#if offerStarter}
      <div class="starter">
        <label class="check-label">
          <input type="checkbox" aria-describedby="setup-starter-hint" bind:checked={starter} /> Add the starter bundle
        </label>
        <p class="field-hint check-hint" id="setup-starter-hint">
          Skills that teach your agents to use akm. Downloads from GitHub.
        </p>
      </div>
    {/if}
  {/if}
  {#if failure && !badFolder}<div bind:this={failed} tabindex="-1">
      <ErrorBlock title={failure.title} error={failure.error} />
    </div>{/if}
  {#if !created}
    <div class="btn-row at-end">
      <button aria-disabled={busy} onclick={() => !busy && run()}
        >{busy ? "Creating…" : failure ? "Try again" : "Create library"}</button
      >
    </div>
  {:else if offerStarter}
    <div class="btn-row at-end">
      <button class="btn-secondary" onclick={ondone}>{failure ? "Continue without it" : "Continue"}</button>
      <button
        aria-disabled={busy}
        onclick={() => {
          if (busy) return;
          starter = true;
          void run();
        }}>{busy ? "Adding…" : failure ? "Try again" : "Add the starter bundle"}</button
      >
    </div>
  {/if}
</SetupStep>

<style>
  .manage {
    margin-inline-start: var(--space-3);
  }
  .starter {
    margin-block-start: var(--space-5);
  }
  .btn-row {
    margin-block-start: var(--space-5);
  }
</style>
