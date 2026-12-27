<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { apiPost, type PostResult } from "./client";
  import { plural } from "./format";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  let {
    bundle,
    action,
    disabled = false,
  }: {
    bundle: string;
    action: (path: keyof import("./client").PostResponses, body: unknown) => Promise<void>;
    disabled?: boolean;
  } = $props();
  let open = $state(false),
    name = $state(""),
    busy = $state(false),
    error = $state("");
  let plan = $state<PostResult<"/bundles/rename"> | null>(null);
  async function preview() {
    busy = true;
    error = "";
    plan = null;
    try {
      plan = await apiPost("/bundles/rename", { bundle, name: name.trim(), dryRun: true });
    } catch (cause) {
      error = (cause as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<section class="bundle-rename" aria-label="Rename bundle">
  {#if !open}<button
      class="btn-secondary"
      {disabled}
      onclick={() => {
        open = true;
        name = bundle;
      }}>Rename bundle…</button
    >
  {:else}<form
      onsubmit={(event) => {
        event.preventDefault();
        void preview();
      }}
    >
      <label class="field"
        >New bundle name<input
          bind:value={name}
          oninput={() => (plan = null)}
          disabled={disabled || busy}
          required
          autocomplete="off"
        /></label
      >
      <p class="muted small">The folder keeps its name.</p>
      {#if error}<ErrorBlock title="The bundle cannot be renamed" {error} />{/if}
      {#if plan}<div class="rename-preview" aria-label="Rename preview">
          <p><strong>{bundle} becomes {name.trim()}</strong>, with {plural(plan.index.entries, "asset")}</p>
          {#if plan.contentRefs.length}<p>These files still name the old bundle. Change them yourself:</p>
            <ul>
              {#each plan.contentRefs as file}<li class="mono wrap small">{file}</li>{/each}
            </ul>{/if}
          {#if plan.activeWorkflowRuns.length}<p>
              {plural(plan.activeWorkflowRuns.length, "running workflow keeps", "running workflows keep")} the old name until
              it ends.
            </p>{/if}
          {#if plan.nativeSchedulerRows.length}<p>
              {plural(plan.nativeSchedulerRows.length, "scheduled task")} will be updated.
            </p>{/if}
        </div>{/if}
      <div class="btn-row">
        <button
          type="button"
          class="btn-secondary"
          disabled={disabled || busy}
          onclick={() => {
            open = false;
            plan = null;
            error = "";
          }}>Cancel</button
        >{#if plan}<button
            type="button"
            disabled={disabled || busy}
            onclick={() => action("/bundles/rename", { bundle, name: name.trim() })}>Rename bundle</button
          >{:else}<button disabled={disabled || busy || !name.trim() || name.trim() === bundle}
            >{busy ? "Checking…" : "Preview rename"}</button
          >{/if}
      </div>
    </form>{/if}
</section>

<style>
  .bundle-rename form {
    display: grid;
    gap: var(--space-4);
  }
  .bundle-rename p {
    margin: 0;
    line-height: var(--leading);
  }
  .bundle-rename .btn-row {
    justify-content: flex-end;
    margin: 0;
  }
  .rename-preview {
    padding: var(--space-4) 0;
    border-top: 1px solid var(--border);
  }
  .rename-preview p + p {
    margin-top: var(--space-3);
  }
  .rename-preview ul {
    padding-left: var(--space-4);
  }
</style>
