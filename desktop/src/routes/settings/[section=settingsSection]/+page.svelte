<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import Settings from "../../../lib/Settings.svelte";
  import type { PageProps } from "./$types";

  let { data, params }: PageProps = $props();
  // Kit makes `params`, `url` and `data` anew whenever the page is read again. What is handed on changes only with the
  // address, and `data` is not spread: a spread makes every property depend on it.
  const route = $derived(params.section);
  const search = $derived(page.url.search);
  const query = $derived(new URLSearchParams(search));
</script>

<Settings
  {route}
  {query}
  bundles={data.bundles}
  config={data.config}
  health={data.health}
  software={data.software}
  settings={data.settings}
  rules={data.rules}
/>
