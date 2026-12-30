<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { page } from "$app/state";
  import Review from "../../../lib/Review.svelte";
  import type { PageProps } from "./$types";

  let { data, params }: PageProps = $props();
</script>

<div class="review-page-shell">
  <Review id={params.id ?? ""} query={new URLSearchParams(page.url.search)} {...data} />
</div>

<style>
  @media (width >= 48rem) {
    .review-page-shell {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-block-size: 0;
    }
  }
</style>
