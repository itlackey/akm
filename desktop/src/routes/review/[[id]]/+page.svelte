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
  // Kit makes `params`, `url` and `data` anew whenever the page is read again. What is handed on changes only with the
  // address, and `data` is not spread: a spread makes every property depend on it.
  const id = $derived(params.id ?? "");
  const search = $derived(page.url.search);
  const query = $derived(new URLSearchParams(search));
</script>

<div class="review-page-shell">
  <Review {id} {query} queue={data.queue} pending={data.pending} detail={data.detail} />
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
