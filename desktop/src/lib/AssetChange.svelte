<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { apiPost } from "./client";
  import { plural } from "./format";
  import { undoable } from "./library-model";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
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
    asked = $state(false),
    problem = $state(""),
    error = $state<unknown>(null);
  let form = $state<HTMLFormElement>(),
    first = $state<HTMLTextAreaElement>();
  onMount(() => first?.focus());
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    asked = true;
    const found = content.replace(/\r\n?/g, "\n").split(old).length - 1;
    problem = !old
      ? "Enter the text to replace."
      : found === 1
        ? ""
        : found
          ? `This text is in the asset ${plural(found, "time")}. Include some of the text around it.`
          : "This text is not in the asset. Copy it exactly.";
    if (problem || !replacement || !reason.trim() || !source.trim()) {
      await tick();
      form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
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

<form bind:this={form} onsubmit={submit} novalidate aria-labelledby="change-title">
  <svelte:element this={`h${level}`} id="change-title">Correct a mistake</svelte:element>
  <p class="muted">The asset changes at once. You can undo it here or in Review.</p>
  <Field id="change-old" label="Text to replace" error={problem}>
    {#snippet children(field)}<textarea {...field} rows="3" required bind:value={old} bind:this={first}
      ></textarea>{/snippet}
  </Field>
  <Field id="change-new" label="New text" error={asked && !replacement ? "Enter the new text." : ""}>
    {#snippet children(field)}<textarea {...field} rows="3" required bind:value={replacement}></textarea>{/snippet}
  </Field>
  <Field id="change-reason" label="What is wrong" error={asked && !reason.trim() ? "Say what is wrong." : ""}>
    {#snippet children(field)}<input {...field} required bind:value={reason} />{/snippet}
  </Field>
  <Field
    id="change-source"
    label="Where the right text comes from"
    error={asked && !source.trim() ? "Say where it comes from." : ""}
  >
    {#snippet children(field)}<input
        {...field}
        required
        bind:value={source}
        placeholder="A web address, a command or a file"
      />{/snippet}
  </Field>
  {#if error}<ErrorBlock title="The change was not made" {error} />{/if}
  <div class="btn-row at-end">
    <button type="button" class="btn-secondary" onclick={onCancel}>Cancel</button><button
      aria-disabled={busy ? "true" : undefined}
    >
      {busy ? "Changing…" : "Make correction"}
    </button>
  </div>
</form>

<style>
  form {
    display: grid;
    gap: var(--space-4);
    max-inline-size: var(--form-max);
  }
  :is(h2, h3, form > p, .btn-row) {
    margin: 0;
  }
  form > p {
    margin-block-start: calc(-1 * var(--space-3));
  }
</style>
