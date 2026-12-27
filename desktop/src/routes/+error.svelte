<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import { appHref } from "../lib/client";
  import PageHeader from "../lib/ui/PageHeader.svelte";

  const missing = $derived(page.status === 404);
</script>

<PageHeader title={missing ? "Page not found" : "This page could not open"} />
<p>{missing ? "This page does not exist." : page.error?.message}</p>
<a class="btn" href={appHref("/")}>Go to Home</a>
