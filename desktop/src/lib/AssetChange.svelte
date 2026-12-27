<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { apiPost } from "./client";
  import { plural } from "./format";
  import { undoable } from "./library-model";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  let {
    ref,
    name,
    content,
    level,
    onSaved,
    onUndone,
    onCancel,
  }: {
    ref: string;
    /** The asset's title. */
    name: string;
    /** The asset's file, which the text to replace has to be in. */
    content: string;
    level: 2 | 3;
    onSaved: () => void;
    onUndone: () => void;
    onCancel: () => void;
  } = $props();
  let old = $state(""),
    replacement = $state(""),
    reason = $state(""),
    source = $state("");
  let busy = $state(false),
    problem = $state(""),
    error = $state<unknown>(null);
  let first = $state<HTMLTextAreaElement>();
  onMount(() => first?.focus());
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const found = content.replace(/\r\n?/g, "\n").split(old).length - 1;
    problem =
      found === 1
        ? ""
        : found
          ? `This text is in the asset ${plural(found, "time")}. Include some of the text around it.`
          : "This text is not in the asset. Copy it exactly.";
    if (problem) {
      first?.focus();
      return;
    }
    busy = true;
    error = null;
    try {
      const { fix } = await apiPost("/feedback", {
        ref,
        signal: "negative",
        reason,
        replace: [old],
        with: [replacement],
        source,
      });
      undoable(`${name} changed`, `${name} is back as it was`, fix?.proposalId, onUndone);
      onSaved();
    } catch (cause) {
      error = cause;
    } finally {
      busy = false;
    }
  }
</script>

<form onsubmit={submit} aria-labelledby="change-title">
  <svelte:element this={`h${level}`} id="change-title">Correct a mistake</svelte:element>
  <p class="muted">The asset changes at once. You can undo it here or in Review.</p>
  <div class="field">
    <label class="field-label" for="change-old">Text to replace</label>
    <textarea
      id="change-old"
      rows="3"
      required
      bind:value={old}
      bind:this={first}
      aria-invalid={problem ? "true" : undefined}
      aria-describedby={problem ? "change-problem" : undefined}></textarea>
    {#if problem}<p class="field-error" id="change-problem">{problem}</p>{/if}
  </div>
  <div class="field">
    <label class="field-label" for="change-new">New text</label>
    <textarea id="change-new" rows="3" required bind:value={replacement}></textarea>
  </div>
  <div class="field">
    <label class="field-label" for="change-reason">What is wrong</label>
    <input id="change-reason" required bind:value={reason} />
  </div>
  <div class="field">
    <label class="field-label" for="change-source">Where the right text comes from</label>
    <input id="change-source" required bind:value={source} placeholder="A web address, a command or a file" />
  </div>
  {#if error}<ErrorBlock title="The change was not made" {error} />{/if}
  <div class="btn-row">
    <button aria-disabled={busy ? "true" : undefined}>{busy ? "Changing…" : "Make correction"}</button><button
      type="button"
      class="btn-quiet"
      onclick={onCancel}>Cancel</button
    >
  </div>
</form>

<style>
  form {
    display: grid;
    gap: var(--space-4);
    max-inline-size: 40rem;
  }
  :is(h2, h3, form > p, .btn-row) {
    margin: 0;
  }
  form > p {
    margin-block-start: calc(-1 * var(--space-3));
  }
</style>
