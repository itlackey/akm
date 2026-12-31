<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import Projects from "../../../../lib/Projects.svelte";
  import type { PageProps } from "./$types";

  let { data, params }: PageProps = $props();
  // Kit makes `params`, `url` and `data` anew whenever the page is read again. What is handed on changes only with the
  // address, and `data` is not spread: a spread makes every property depend on it.
  const name = $derived(params.name ?? "");
  const search = $derived(page.url.search);
  const query = $derived(new URLSearchParams(search));
</script>

<Projects {name} {query} config={data.config} overview={data.overview} rules={data.rules} />
