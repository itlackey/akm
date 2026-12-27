<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
  import { apiPost, type PostResult } from "./client";
  import { plural } from "./format";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";

  let {
    bundle,
    rename,
    disabled = false,
    unsaved = false,
  }: {
    bundle: string;
    rename: (name: string) => Promise<void>;
    disabled?: boolean;
    /** The bundle's settings have unsaved changes, which a rename would drop. */
    unsaved?: boolean;
  } = $props();
  let open = $state(false),
    name = $state(""),
    busy = $state(false),
    error = $state<unknown>(null),
    plan = $state<PostResult<"/bundles/rename"> | null>(null),
    input = $state<HTMLInputElement>(),
    opener = $state<HTMLButtonElement>();

  async function start() {
    name = bundle;
    open = true;
    await tick();
    input?.select();
  }
  async function stop() {
    open = false;
    plan = null;
    error = null;
    await tick();
    opener?.focus();
  }
  /** The first press shows what the rename changes; the second one renames. */
  async function submit() {
    if (busy || unsaved || name.trim() === bundle) return;
    if (!name.trim()) return input?.focus();
    busy = true;
    error = null;
    try {
      if (plan) await rename(name.trim());
      else plan = await apiPost("/bundles/rename", { bundle, name: name.trim(), dryRun: true });
    } catch (cause) {
      error = cause;
    } finally {
      busy = false;
    }
  }
</script>

<section class="row" aria-labelledby="bundle-rename">
  <div>
    <h3 id="bundle-rename">Rename</h3>
    <p class="field-hint" id="bundle-rename-hint">
      {unsaved ? "Save your changes above first." : "The folder keeps its name."}
    </p>
  </div>
  {#if !open}<button
      class="btn-secondary"
      bind:this={opener}
      aria-disabled={disabled || unsaved}
      aria-describedby="bundle-rename-hint"
      onclick={() => !disabled && !unsaved && start()}>Rename…</button
    >
  {:else}<form
      novalidate
      onsubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label="New name" error={name.trim() ? "" : "Enter a name."}>
        {#snippet children(field)}<input
            {...field}
            aria-describedby={["bundle-rename-hint", field["aria-describedby"]].filter(Boolean).join(" ")}
            bind:this={input}
            bind:value={name}
            oninput={() => (plan = null)}
            readonly={busy}
            required
            autocomplete="off"
            spellcheck="false"
          />{/snippet}
      </Field>
      {#if error}<ErrorBlock title="The bundle was not renamed" {error} />{/if}
      <div aria-live="polite">
        {#if plan}<ul class="plan">
            <li>{plural(plan.index.entries, "asset")} will move from {bundle} to {name.trim()}.</li>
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
          </ul>{/if}
      </div>
      <div class="btn-row at-end">
        <button type="button" class="btn-secondary" onclick={stop}>Cancel</button>
        <button aria-disabled={disabled || unsaved || busy || name.trim() === bundle}
          >{plan ? (busy ? "Renaming…" : "Rename bundle") : busy ? "Checking…" : "Preview rename"}</button
        >
      </div>
    </form>{/if}
</section>

<style>
  form {
    display: grid;
    gap: var(--space-3);
    max-inline-size: var(--form-max);
  }
  .plan {
    margin: 0;
    padding-inline-start: var(--space-4);
    overflow-wrap: anywhere;
  }
  .btn-row {
    margin: 0;
  }
</style>
