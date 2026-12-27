<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import { appHref } from "../client";
  import { explain } from "../messages";
  import TechnicalDetails from "./TechnicalDetails.svelte";

  let {
    title,
    error,
    retry,
    children,
  }: {
    /** What failed, in the page's words: "The folder could not load". */
    title: string;
    error: unknown;
    /** Asks for the same thing again. Left out where trying again cannot help. */
    retry?: () => unknown;
    /** In place of the next step the message names. */
    children?: Snippet;
  } = $props();

  const said = $derived(explain(error));
</script>

<div class="notice notice-fail" role="alert">
  <p><strong>{title}</strong></p>
  <p>{said.message}</p>
  {#if retry || children || said.href}<div class="btn-row">
      {#if retry}<button type="button" class="btn-secondary" onclick={retry}>Try again</button
        >{/if}{#if children}{@render children()}{:else if said.href}<a href={appHref(said.href)}>{said.action}</a>{/if}
    </div>{/if}
  {#if said.original}<TechnicalDetails text={said.original} />{/if}
</div>

<style>
  .notice {
    max-inline-size: var(--reading-max);
  }
</style>
