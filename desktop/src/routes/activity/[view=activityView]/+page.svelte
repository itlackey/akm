<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import Activity from "../../../lib/Activity.svelte";
  import ActivityRun from "../../../lib/ActivityRun.svelte";

  const query = $derived(new URLSearchParams(page.url.search));
</script>

{#if page.params.view === "run"}{#key page.url.search}<ActivityRun {query} />{/key}{:else}<Activity
    view={page.params.view ?? "health"}
    {query}
  />{/if}
