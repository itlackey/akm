<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { stillHere } from "./navigation";
  import { onDestroy, tick } from "svelte";
  import { apiPost, appHref, type PostResult } from "./client";
  import { plural } from "./format";
  import { explain } from "./messages";
  import type { SettingsBundle } from "./settings-presenter";
  import { showToast } from "./state/toasts.svelte";
  import { bundlesSaved, workspace } from "./state/workspace.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import FormFooter from "./ui/FormFooter.svelte";
  import { focusAfterSave } from "./ui/focus";

  let {
    bundle,
    rename,
  }: {
    bundle: SettingsBundle;
    /** Renames the bundle and opens its page under the new name. */
    rename: (name: string) => Promise<void>;
  } = $props();

  /** akm writes only to a folder or a Git bundle; the others are copies it downloads. */
  const canWrite = $derived(["filesystem", "git"].includes(bundle.kind));
  const savedName = $derived(bundle.name);
  const savedEnabled = $derived(bundle.enabled);
  const savedWritable = $derived(bundle.writableSetting ?? bundle.kind === "filesystem");
  // Each field starts from what is saved, and again when that one changed.
  let name = $derived(savedName),
    enabled = $derived(savedEnabled),
    writable = $derived(savedWritable);
  let busy = $state(false),
    done = $state(false),
    failure = $state<unknown>(null),
    nameError = $state(""),
    /** What the rename changes, as akm plans it: shown before anything is saved. */
    plan = $state<PostResult<"/bundles/rename"> | null>(null),
    asking = $state(false),
    input = $state<HTMLInputElement>();

  const newName = $derived(name.trim());
  const renamed = $derived(newName !== bundle.name);
  const settings = $derived(Number(enabled !== savedEnabled) + Number(canWrite && writable !== savedWritable));
  const changes = $derived(Number(renamed) + settings);
  $effect(() => {
    workspace.guard.dirty = changes > 0 && !done && !busy;
    workspace.guard.what = `Your changes to “${bundle.name}” have not been saved.`;
  });
  onDestroy(() => {
    workspace.guard.dirty = false;
  });
  const inherited = $derived(
    bundle.settingsSource?.startsWith("extends:") ? bundle.settingsSource.slice("extends:".length) : "",
  );

  function discard() {
    name = savedName;
    enabled = savedEnabled;
    writable = savedWritable;
    nameError = "";
  }
  async function save() {
    const { name: saving } = bundle;
    // The settings are kept if the rename fails, so the form counts them as saved.
    if (settings)
      bundlesSaved(
        (await apiPost("/bundles/settings", { bundle: bundle.name, enabled, ...(canWrite ? { writable } : {}) }))
          .bundles,
      );
    if (renamed) {
      done = true;
      try {
        await rename(newName);
      } catch (cause) {
        done = false;
        throw cause;
      }
      return;
    }
    showToast({ title: `Bundle “${saving}” saved` });
  }
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !changes) return;
    failure = null;
    nameError = newName ? "" : "Enter a name.";
    if (nameError) return input?.focus();
    const here = stillHere();
    const { name: old } = bundle;
    let ask = false;
    busy = true;
    try {
      if (renamed) {
        plan = await apiPost("/bundles/rename", { bundle: bundle.name, name: newName, dryRun: true }).catch((cause) => {
          nameError = explain(cause).message;
          return null;
        });
        ask = plan !== null;
      } else await save();
    } catch (cause) {
      if (here()) failure = cause;
      else showToast({ kind: "error", title: `Bundle “${old}” not saved`, detail: explain(cause).message });
    } finally {
      busy = false;
    }
    if (!ask && !nameError) return focusAfterSave(() => input);
    // The name lost the focus while it was locked. A dialog gives it back to what had it when it opened.
    await tick();
    input?.focus();
    asking = ask;
  }
</script>

<form aria-label="Settings of {bundle.name}" onsubmit={submit} aria-busy={busy} novalidate>
  <div class="settings-fields">
    <div class="field">
      <label class="field-label" for="bundle-name">Name</label>
      <input
        id="bundle-name"
        bind:this={input}
        bind:value={name}
        disabled={busy}
        oninput={() => (nameError = "")}
        autocomplete="off"
        spellcheck="false"
        aria-invalid={nameError ? "true" : undefined}
        aria-describedby={nameError ? "bundle-name-error" : "bundle-name-hint"}
      />
      <p class="field-hint" id="bundle-name-hint">{renamed ? "The folder keeps its name." : ""}</p>
      {#if nameError}<p class="field-error" id="bundle-name-error">{nameError}</p>{/if}
    </div>
    <div>
      <label class="check-label">
        <input
          type="checkbox"
          bind:checked={enabled}
          disabled={busy || (bundle.default && bundle.enabled)}
          aria-describedby={bundle.default ? "bundle-enabled-hint" : undefined}
        /> akm uses this bundle
      </label>
      {#if bundle.default && bundle.enabled}<p class="field-hint check-hint" id="bundle-enabled-hint">
          It is the default bundle. <a href={appHref("/settings/config")}>Choose another one</a> before you turn it off.
        </p>{/if}
    </div>
    <div>
      <label class="check-label">
        <input
          type="checkbox"
          bind:checked={writable}
          disabled={busy || !canWrite}
          aria-describedby={canWrite ? undefined : "bundle-writable-hint"}
        /> akm can change files in this bundle
      </label>
      {#if !canWrite}<p class="field-hint check-hint" id="bundle-writable-hint">
          akm downloads this bundle, so it cannot be changed here.
        </p>{/if}
    </div>
    {#if inherited}<p class="field-hint">These come from {inherited}. Saving makes a copy of them here.</p>{/if}
  </div>
  {#if failure}<ErrorBlock title="The change was not saved" error={failure} />{/if}
  <FormFooter save="Save changes" {changes} {busy} {discard} />
</form>
{#if plan}<ConfirmDialog
    bind:open={asking}
    title={`Rename ${bundle.name} to ${newName}?`}
    confirm="Rename bundle"
    onconfirm={save}
  >
    <ul>
      <li>{plural(plan.index.entries, "asset")} will move from {bundle.name} to {newName}.</li>
      {#if plan.nativeSchedulerRows.length}<li>
          {plural(plan.nativeSchedulerRows.length, "scheduled task")} will be updated.
        </li>{/if}
      {#if plan.activeWorkflowRuns.length}<li>
          {plural(
            plan.activeWorkflowRuns.length,
            "running workflow will keep the old name until it finishes",
            "running workflows will keep the old name until they finish",
          )}.
        </li>{/if}
      {#if plan.contentRefs.length}<li>
          Change the old name yourself in {plural(plan.contentRefs.length, "file")}:
          <ul>
            {#each plan.contentRefs as file}<li class="mono">{file}</li>{/each}
          </ul>
        </li>{/if}
    </ul>
  </ConfirmDialog>{/if}

<style>
  ul {
    margin: 0;
    padding-inline-start: var(--space-4);
    overflow-wrap: anywhere;
  }
</style>
