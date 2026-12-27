<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { apiPost } from "./client";
  import { plural } from "./format";
  import { pruneSummary, type BackupsPrune } from "./home-model";

  /** A host whose check goes away once the backups are gone says the result itself; without one, this says it. */
  let { onDone }: { onDone?: (result: BackupsPrune) => void } = $props();
  const OLDER_THAN = "30d";

  let busy = $state(false),
    preview = $state<BackupsPrune | null>(null),
    done = $state<BackupsPrune | null>(null),
    error = $state("");

  async function run(dryRun: boolean) {
    busy = true;
    error = "";
    try {
      const result = await apiPost("/backups/prune", { olderThan: OLDER_THAN, dryRun, confirm: !dryRun });
      if (dryRun) preview = result;
      else {
        preview = null;
        if (onDone) onDone(result);
        else done = result;
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message : "The backups could not be deleted.";
    } finally {
      busy = false;
    }
  }
</script>

<div class="prune">
  {#if preview && preview.count > 0}
    <p role="status">
      Deletes {pruneSummary(preview)} older than {preview.olderThan}. The newest backup in each folder stays.
    </p>
    <div class="btn-row at-end">
      <button class="btn-secondary" disabled={busy} onclick={() => (preview = null)}>Cancel</button><button
        class="btn-danger"
        disabled={busy}
        onclick={() => run(false)}>Delete {plural(preview.count, "backup")}</button
      >
    </div>
  {:else}
    {#if preview}<p role="status">No backup is older than {preview.olderThan}.</p>
    {:else if done}<p role="status">Deleted {pruneSummary(done)}.</p>{/if}
    <button class="btn-secondary" disabled={busy} onclick={() => run(true)}
      >{busy ? "Checking…" : "Delete old backups…"}</button
    >
  {/if}
  {#if error}<p class="notice notice-fail" role="alert">{error}</p>{/if}
</div>

<style>
  .prune {
    display: grid;
    gap: var(--space-2);
    justify-items: start;
    margin-top: var(--space-3);
  }
  .btn-row {
    justify-self: stretch;
  }
  .prune p {
    margin: 0;
    font-size: var(--text-s);
    color: var(--muted);
  }
  .prune .notice {
    margin: 0;
    color: var(--text);
  }
</style>
