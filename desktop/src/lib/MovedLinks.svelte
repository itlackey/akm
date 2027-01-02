<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { apiPost } from "./client";
  import { plural } from "./format";
  import { showToast } from "./state/toasts.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import type { MovedLinksReport } from "./library-files-model";
  let {
    report,
    onUpdated,
  }: {
    /** akm's list of the links that still name the old place of an asset that was moved. */
    report: MovedLinksReport;
    onUpdated: () => void;
  } = $props();
  let busy = $state(false),
    error = $state("");
  const fixable = $derived(report.bundles.filter((entry) => entry.writeBlocker === null && entry.links.length));
  const blocked = $derived(report.bundles.filter((entry) => entry.writeBlocker !== null && entry.links.length));
  const count = $derived(fixable.reduce((sum, entry) => sum + entry.links.length, 0));
  async function update() {
    if (busy) return;
    busy = true;
    error = "";
    try {
      let rewritten = 0;
      const files: string[] = [];
      for (const entry of fixable) {
        const result = await apiPost("/assets/update-moved-links", { bundle: entry.bundle });
        rewritten += result.rewritten;
        files.push(...result.files);
      }
      showToast({
        title: `Updated ${plural(rewritten, "link")} in ${plural(files.length, "file")}`,
        detail: files.join(", "),
      });
      onUpdated();
    } catch (cause) {
      error = (cause as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

{#if count || blocked.length}
  <section class="notice moved-links" aria-label="Links to the old place">
    <p>
      <strong>{plural(report.total, "link still points", "links still point")} to the old place.</strong>
      {#if count}<button
          class="btn btn-secondary"
          aria-disabled={busy ? "true" : undefined}
          aria-busy={busy || undefined}
          onclick={update}
        >
          {busy ? "Updating…" : `Update ${plural(count, "link")}`}
        </button>{/if}
    </p>
    {#each blocked as entry}<p class="muted small">
        {plural(entry.links.length, "link")} in {entry.bundle} cannot be updated: {entry.writeBlocker}
      </p>{/each}
  </section>
{/if}
{#if error}<ErrorBlock title="The links were not updated" {error} retry={update} />{/if}
