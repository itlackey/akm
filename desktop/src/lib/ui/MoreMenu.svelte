<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import type { ComponentProps } from "svelte";
  import Icon from "../Icon.svelte";

  const own = $props.id();
  let {
    id = `more-${own}`,
    label,
    icon = "more",
    text = "More",
    iconOnly = false,
    trigger = $bindable(),
    children,
  }: {
    id?: string;
    /** What the actions are for, for a screen reader: "Connection actions". */
    label: string;
    icon?: ComponentProps<typeof Icon>["name"];
    /** The button's words. */
    text?: string;
    /** The words are its name and its tooltip, and only the icon is drawn. */
    iconOnly?: boolean;
    trigger?: HTMLButtonElement | undefined;
    /**
     * Links and buttons, one a line. What removes or deletes comes last, as `.btn-delete`. One that is refused stays,
     * with `aria-disabled` and its reason after it in a `.menu-reason`.
     */
    children: Snippet;
  } = $props();
  let menu = $state<HTMLElement>();

  function close() {
    if (menu?.isConnected && menu.matches(":popover-open")) menu.hidePopover();
  }
  // A popover is drawn over every page: it must not outlive its own.
  afterNavigate(close);
  /** Closed before the action runs, so a dialog it opens gives focus back to More and not to an item that is gone. */
  function choose(event: MouseEvent) {
    if (!(event.target as Element).closest("a, button:not([aria-disabled=true])")) return;
    close();
    trigger?.focus();
  }
  /** Focus that moves out of the open menu closes it, so it is not left open over the control that has focus. */
  function leave(event: FocusEvent) {
    if (event.relatedTarget instanceof Node && !menu?.contains(event.relatedTarget)) close();
  }
</script>

<button
  type="button"
  class={["btn-quiet", { "icon-button": iconOnly }]}
  style:anchor-name="--{id}"
  bind:this={trigger}
  popovertarget={id}
  aria-label={iconOnly ? text : undefined}
  title={iconOnly ? text : undefined}
  ><Icon name={icon} size={iconOnly ? 18 : 16} />{#if !iconOnly}{text}{/if}</button
>
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events (a key presses the items) -->
<div
  {id}
  class="menu"
  popover="auto"
  role="group"
  aria-label={label}
  style:position-anchor="--{id}"
  bind:this={menu}
  onclickcapture={choose}
  onfocusout={leave}
>
  {@render children()}
</div>

<style>
  /* Its words, and not its unseen box, end on the page's margin. */
  .btn-quiet:not(.icon-button) {
    margin-inline-end: calc(-1 * var(--space-4));
  }
  .menu {
    position: fixed;
    position-area: bottom span-left;
    position-try-fallbacks:
      flip-block,
      flip-inline,
      flip-block flip-inline;
    inset: auto;
    justify-self: end;
    /* It ends where the words of its button do. */
    margin-block: var(--space-2);
    margin-inline: 0 var(--space-4);
    width: 260px;
    max-width: calc(100vw - 24px);
    max-height: min(calc(100% - 16px), calc(100dvh - 24px));
    overflow: auto;
    padding: var(--space-1);
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow-menu);
  }
  .menu :global(.menu-reason) {
    display: block;
    padding: 0 var(--space-3) var(--space-2);
    font-size: var(--text-xs);
    color: var(--muted);
  }
  .menu :global(:is(a, button)) {
    --control-height: var(--control-height-small);
    display: flex;
    justify-content: start;
    inline-size: 100%;
    padding: var(--space-1) var(--space-3);
    border: 0;
    background: none;
    color: var(--text);
    font-weight: normal;
    &:hover {
      background: var(--surface-2);
    }
    &:global(.btn-delete) {
      color: var(--fail);
    }
    &:global([aria-disabled="true"]) {
      color: var(--faint);
    }
  }
</style>
