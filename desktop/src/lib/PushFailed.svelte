<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick, untrack } from "svelte";
  import { ApiError, apiPost } from "./client";
  import { explain } from "./messages";
  import { pushCommits } from "./push";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  let {
    bundle,
    error,
    onDone,
    onCancel,
  }: {
    bundle: string;
    /** Why the commits stay here. */
    error: unknown;
    /** The commits were pushed, perhaps with files that came from origin first. */
    onDone: () => void;
    onCancel: () => void;
  } = $props();
  let open = $state(true),
    failure = $state.raw(untrack(() => error));
  const said = $derived(explain(failure));

  async function retry() {
    try {
      // origin has commits that are not here: akm merges them first, as it does before the push after a commit.
      if (failure instanceof ApiError && failure.code === "rejected") await apiPost("/bundles/update", { bundle });
      await pushCommits(bundle);
    } catch (cause) {
      failure = cause;
      return false;
    }
    // Closed before the caller removes it: focus then goes back to the control that opened it.
    open = false;
    await tick();
    onDone();
  }
</script>

<ConfirmDialog
  bind:open
  title="Committed, not pushed"
  confirm="Try again"
  cancel="Close"
  onconfirm={retry}
  oncancel={onCancel}
>
  <!-- Made anew for each answer, so that the same one is read out again. -->
  {#key failure}<p role="alert">{said.message}</p>{/key}
  {#if said.original}<TechnicalDetails text={said.original} />{/if}
</ConfirmDialog>
