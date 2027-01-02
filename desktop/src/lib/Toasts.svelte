<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import Icon from "./Icon.svelte";
  import { dismissToast, holdToast, releaseToast, toasts } from "./state/toasts.svelte";
  import { toastRole, type Toast } from "./toast-model";

  /** On the Review page, where they keep clear of the buttons that decide. */
  let { review = false }: { review?: boolean } = $props();
  const narrow = new MediaQuery("width < 48rem");
  // Narrow screens show one success or info toast at a time (the newest); warnings and errors all stay.
  const polite = $derived.by(() => {
    const items = toasts.items.filter((t) => toastRole(t.kind) === "status");
    return narrow.current ? items.slice(-1) : items;
  });
  const urgent = $derived(toasts.items.filter((t) => toastRole(t.kind) === "alert"));
  const icons = { success: "check", warning: "warning", error: "alert" } as const;
  /** How far a toast sits above the viewport bottom so it clears any sticky bottom bar (the review shelf, a form's Save bar). */
  let lift = $state(0);
  function measure() {
    let top = innerHeight;
    for (const bar of document.querySelectorAll<HTMLElement>("[data-bottom-bar]")) {
      const box = bar.getBoundingClientRect();
      if (box.height && box.bottom > 0 && box.top < top) top = box.top;
    }
    lift = innerHeight - top;
  }
  // While a toast shows, keep it clear of whichever bar is on screen: bars come and go with the page (the shelf is rebuilt
  // after a decision), so this looks again a few times a second rather than watching each one.
  $effect(() => {
    if (!toasts.items.length) return;
    measure();
    const timer = setInterval(measure, 200);
    addEventListener("resize", measure);
    return () => {
      clearInterval(timer);
      removeEventListener("resize", measure);
    };
  });
  /** The control that had focus before it moved into a toast, which Esc gives it back to. */
  let returnTo: HTMLElement | null = null;

  async function act(toast: Toast) {
    dismissToast(toast.id);
    await toast.action?.run();
  }
  function focusin(event: FocusEvent, toast: Toast) {
    holdToast(toast.id);
    if (event.relatedTarget instanceof HTMLElement && !event.relatedTarget.closest(".toasts"))
      returnTo = event.relatedTarget;
  }
  function keydown(event: KeyboardEvent, toast: Toast) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    dismissToast(toast.id);
    const target = returnTo?.isConnected ? returnTo : document.querySelector<HTMLElement>("#main");
    (target ?? document.body).focus({ preventScroll: true });
  }
</script>

{#snippet list(items: Toast[])}
  {#each items as toast (toast.id)}
    <!-- Esc anywhere inside a toast closes it; the buttons are the interactive controls. -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="toast toast-{toast.kind}"
      data-toast={toast.kind}
      role="group"
      aria-label="Notification"
      tabindex="-1"
      onmouseenter={() => holdToast(toast.id)}
      onmouseleave={() => releaseToast(toast.id)}
      onfocusin={(event) => focusin(event, toast)}
      onfocusout={() => releaseToast(toast.id)}
      onkeydown={(event) => keydown(event, toast)}
    >
      <span class="toast-icon" aria-hidden="true">
        {#if toast.kind !== "info"}<Icon name={icons[toast.kind]} size={16} />{/if}
      </span>
      <strong class="toast-title">{toast.title}</strong>
      <button
        type="button"
        class="btn-quiet toast-close"
        aria-label="Dismiss notification"
        onclick={() => dismissToast(toast.id)}
      >
        <Icon name="close" size={16} />
      </button>
      {#if toast.detail}<span class="toast-body">{toast.detail}</span>{/if}
      {#if toast.action}<button type="button" class="btn-secondary toast-action" onclick={() => act(toast)}>
          {toast.action.label}
        </button>{/if}
    </div>
  {/each}
{/snippet}

<!-- The live regions are always in the page, so a toast added to an empty one is announced. Nothing here takes focus. -->
<section class={["toasts", { review }]} aria-label="Notifications" style:--lift="{lift}px">
  <div role="status" aria-live="polite" aria-atomic="false">{@render list(polite)}</div>
  <div role="alert" aria-atomic="false">{@render list(urgent)}</div>
</section>

<style>
  .toasts {
    position: fixed;
    z-index: 50;
    /* Bottom corner, above any sticky bottom bar: page actions sit at the top or inside the page, never here. */
    bottom: calc(var(--lift, 0px) + var(--bottom-inset) + 16px);
    right: 16px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--space-2);
    max-width: 26rem;
    width: calc(100vw - 32px);
    pointer-events: none;
  }
  .toasts > div {
    display: contents;
  }
  /* [icon][title ............ close] / [ ][body] / [ ][action, right-aligned] */
  .toast {
    pointer-events: auto;
    display: grid;
    grid-template-columns: 16px minmax(0, 1fr) auto;
    column-gap: var(--space-3);
    row-gap: var(--space-1);
    align-items: start;
    width: 100%;
    box-sizing: border-box;
    padding: var(--space-3);
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font-size: var(--text-s);
    box-shadow: var(--shadow-float);
  }
  .toast-icon {
    grid-column: 1;
    padding-block-start: 2px;
    display: flex;
  }
  .toast-title {
    grid-column: 2;
    font-weight: var(--weight-strong);
    overflow-wrap: anywhere;
    padding-block-start: 2px;
  }
  .toast-close {
    grid-column: 3;
    grid-row: 1;
    margin: -6px -6px 0 0;
  }
  .toast-body {
    grid-column: 2 / 4;
    color: var(--muted);
    white-space: pre-line;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .toast-action {
    grid-column: 2 / 4;
    justify-self: end;
    margin-block-start: var(--space-1);
  }
  .toast :global(button) {
    min-height: 32px;
  }
  .toast-success {
    box-shadow: var(--shadow-float), var(--edge-ok);
  }
  .toast-success .toast-icon {
    color: var(--ok);
  }
  .toast-info {
    box-shadow: var(--shadow-float), var(--edge-accent);
  }
  .toast-warning {
    box-shadow: var(--shadow-float), var(--edge-warn);
  }
  .toast-warning .toast-icon {
    color: var(--warn);
  }
  .toast-error {
    box-shadow: var(--shadow-float), var(--edge-fail);
  }
  .toast-error .toast-icon {
    color: var(--fail);
  }
  @media (width < 48rem) {
    .toasts {
      left: 16px;
      right: 16px;
      width: auto;
      max-width: none;
      bottom: calc(var(--lift, 0px) + var(--bottom-inset) + 12px + env(safe-area-inset-bottom));
      align-items: stretch;
    }
  }
  /* What a decision came to is never said over the next change's buttons or its text: on a phone it is over the
     navigation, and beside the queue it is at the foot of the queue. */
  @media (width < 48rem) {
    .toasts.review {
      inset-block: calc(var(--space-1) + env(safe-area-inset-top)) auto;
      margin: 0;
    }
  }
  @media (width >= 64rem) {
    .toasts.review {
      inset-inline: calc(var(--sidebar) + var(--space-4)) auto;
      inline-size: 20rem;
    }
  }
</style>
