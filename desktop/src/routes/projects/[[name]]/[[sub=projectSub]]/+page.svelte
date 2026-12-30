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
</script>

<Projects name={params.name ?? ""} query={new URLSearchParams(page.url.search)} {...data} />
