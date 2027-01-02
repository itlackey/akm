<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick, type Snippet } from "svelte";
  import { explain } from "../messages";
  import { stillHere } from "../navigation";
  import { showToast } from "../state/toasts.svelte";

  let {
    open = $bindable(false),
    title,
    confirm,
    cancel = "Cancel",
    danger = false,
    disabled = false,
    wide = false,
    onconfirm,
    oncancel,
    children,
  }: {
    open?: boolean;
    /** The question, naming the thing: "Delete restore-laptop?". */
    title: string;
    /** The button that does it, naming the action: "Delete asset". */
    confirm: string;
    cancel?: string;
    /** What it does cannot be undone. */
    danger?: boolean;
    /** There is nothing to do, or akm refuses it and the dialog says why. A missing answer does not disable the button. */
    disabled?: boolean;
    /** For a list or a diff inside. */
    wide?: boolean;
    /**
     * The dialog stays open and busy until this settles. A failure is shown inside; success closes it. `false` keeps it
     * open: a field inside says what is missing (`aria-invalid`), and focus goes there. Focus goes back to
     * the control that opened it: to put it elsewhere, set `open` to false and `await tick()` before focusing.
     */
    onconfirm: () => unknown;
    oncancel?: () => void;
    /** What will happen, and any fields. */
    children?: Snippet;
  } = $props();

  const id = $props.id();
  let dialog: HTMLDialogElement;
  let busy = $state(false);
  let error = $state("");

  // The browser holds focus inside a modal dialog and gives it back to the control that opened it.
  $effect(() => {
    if (open && !dialog.open) {
      error = "";
      dialog.showModal();
    } else if (!open && dialog.open) dialog.close();
  });

  function dismiss() {
    if (busy) return;
    open = false;
    // Closed here and not by the effect: a caller may remove the dialog now, and a removed one gives no focus back.
    dialog.close();
    oncancel?.();
  }
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || disabled) return;
    const here = stillHere();
    const asked = confirm;
    busy = true;
    error = "";
    try {
      if ((await onconfirm()) !== false) open = false;
      else {
        await tick();
        dialog.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      }
    } catch (cause) {
      error = explain(cause).message;
      if (!here()) showToast({ kind: "error", title: `“${asked}” did not work`, detail: error });
    } finally {
      busy = false;
    }
  }
</script>

<dialog
  bind:this={dialog}
  class:wide
  aria-labelledby={id}
  oncancel={(event) => {
    event.preventDefault();
    dismiss();
  }}
>
  <form onsubmit={submit} novalidate>
    <h2 {id}>{title}</h2>
    {@render children?.()}
    {#if error}<p class="notice notice-fail" role="alert">{error}</p>{/if}
    <div class="btn-row at-end">
      <button type="button" class="btn-secondary" aria-disabled={busy} onclick={dismiss}>{cancel}</button><button
        class:btn-danger={danger}
        aria-disabled={busy || disabled}
        aria-busy={busy}
      >
        {confirm}
      </button>
    </div>
  </form>
</dialog>

<style>
  .wide {
    inline-size: var(--form-max);
  }
  .btn-row {
    margin-block-start: var(--space-5);
  }
</style>
