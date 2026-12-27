<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { apiPost, appHref, pickFolder } from "./client";
  import { hasStarter } from "./setup-model";
  import { plural } from "./format";
  import { refreshBundles, workspace } from "./state/workspace.svelte";

  let { stashDir }: { stashDir: string } = $props();
  let dir = $state(""),
    starter = $state(true),
    busy = $state(false),
    outcomes = $state<Array<{ ok: boolean; text: string }>>([]),
    dirInput = $state<HTMLInputElement>();

  const created = $derived(!workspace.unconfigured);
  const offerStarter = $derived(workspace.starter !== null && !hasStarter(workspace.bundles, workspace.starter));
  const wantsStarter = $derived(starter && offerStarter);
  const failed = $derived(outcomes.some((outcome) => !outcome.ok));
  const message = (cause: unknown) => (cause as Error).message;

  /** Create the library when there is none, then add the starter bundle when it is wanted. Safe to repeat. */
  async function run() {
    busy = true;
    outcomes = [];
    try {
      if (workspace.unconfigured) {
        try {
          const result = await apiPost("/setup/apply", { dir: dir || stashDir, learning: { on: false } });
          outcomes.push({ ok: true, text: `Library created at ${result.stashDir}.` });
        } catch (cause) {
          outcomes.push({ ok: false, text: `The library could not be created. ${message(cause)}` });
          return;
        } finally {
          await refreshBundles().catch(() => undefined);
        }
      }
      if (wantsStarter) {
        try {
          await apiPost("/bundles/add", { source: workspace.starter!.source });
          outcomes.push({ ok: true, text: "Starter bundle added." });
        } catch (cause) {
          outcomes.push({ ok: false, text: `The starter bundle could not be added. ${message(cause)}` });
        } finally {
          await refreshBundles().catch(() => undefined);
        }
      }
    } finally {
      busy = false;
    }
  }
  async function browse() {
    try {
      const folder = await pickFolder(dir || stashDir);
      if (folder !== null) dir = folder;
    } catch (cause) {
      outcomes = [{ ok: false, text: message(cause) }];
    }
    dirInput?.focus();
  }
</script>

<section class="setup-step" aria-labelledby="setup-library">
  <div class="step-head">
    <h2 id="setup-library">1. Your library</h2>
    <span class="muted">{created ? "Ready" : "Not created yet"}</span>
  </div>
  {#if created}
    <p>
      Your library has {plural(workspace.bundles.length, "bundle")}{workspace.bundles.length
        ? `: ${workspace.bundles.map((bundle) => bundle.name).join(", ")}`
        : ""}.
      <a href={appHref("/settings/bundles")}>Manage bundles</a>
    </p>
  {:else}
    <p>The library is the folder where akm keeps what your agents learn. It stays on this computer.</p>
    <div class="field">
      <label class="field-label" for="setup-dir">Location</label>
      <div class="field-control">
        <input id="setup-dir" bind:this={dirInput} bind:value={dir} placeholder={stashDir} autocomplete="off" />
        <button class="btn-secondary" type="button" onclick={browse}>Browse folders…</button>
      </div>
    </div>
  {/if}
  {#if !created || offerStarter}
    <label class="check-label">
      <input type="checkbox" bind:checked={starter} /> Add the starter bundle, from GitHub
    </label>
    <div class="btn-row">
      <button disabled={busy || (created && !wantsStarter)} onclick={run}
        >{busy ? "Working…" : failed ? "Try again" : created ? "Add starter bundle" : "Create library"}</button
      >
    </div>
  {/if}
  {#each outcomes as outcome}
    <p
      class="notice"
      class:notice-warn={!outcome.ok}
      class:notice-ok={outcome.ok}
      role={outcome.ok ? "status" : "alert"}
    >
      {outcome.text}
    </p>
  {/each}
</section>

<style>
  .btn-row {
    margin-top: var(--space-4);
  }
</style>
