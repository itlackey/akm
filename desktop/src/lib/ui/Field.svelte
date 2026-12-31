<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";

  const own = $props.id();
  let {
    id = own,
    label,
    hint = "",
    error = "",
    children,
  }: {
    id?: string;
    label: string;
    hint?: string;
    /** What is missing or wrong, in one sentence: "Enter a name.". Set it when the form is sent, not before. */
    error?: string;
    /** The control. It takes what it is given: `{#snippet children(field)}<input {...field} />{/snippet}`. */
    children: Snippet<[{ id: string; "aria-invalid"?: "true"; "aria-describedby"?: string }]>;
  } = $props();
</script>

<div class="field">
  <label class="field-label" for={id}>{label}</label>
  {@render children({
    id,
    "aria-invalid": error ? "true" : undefined,
    "aria-describedby": [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined,
  })}
  {#if hint}<p class="field-hint" id="{id}-hint">{hint}</p>{/if}
  {#if error}<p class="field-error" id="{id}-error">{error}</p>{/if}
</div>
