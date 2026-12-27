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

  let {
    reload,
    link = false,
  }: {
    reload: () => Promise<void>;
    /** Drawn as the links beside it are, where it stands in a line of text. */
    link?: boolean;
  } = $props();
  let busy = $state(false),
    failure = $state<unknown>(null);

  async function refresh() {
    if (busy) return;
    busy = true;
    failure = null;
    try {
      const built = await apiPost("/bundles/index", {});
      await reload();
      showToast({ title: `${plural(built.totalEntries, "asset")} indexed` });
    } catch (cause) {
      failure = cause;
    } finally {
      busy = false;
    }
  }
</script>

<button type="button" class={link ? "btn-link" : "btn-secondary"} aria-disabled={busy} onclick={refresh}
  >{busy ? "Refreshing the index…" : "Refresh the index"}</button
>
{#if failure}<ErrorBlock title="The index was not refreshed" error={failure} />{/if}

<style>
  .btn-link {
    text-decoration: underline;
  }
</style>
