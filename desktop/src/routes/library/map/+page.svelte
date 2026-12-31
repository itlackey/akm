<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import LibraryMap from "../../../lib/LibraryMap.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<LibraryMap {...data} query={page.url.searchParams} />
