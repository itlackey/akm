<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
  import { title } from "./client";
  import { plural } from "./format";
  import { refParts, rejectionChoices, rejectionError, type Decision, type ReviewProposal } from "./review-model";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";

  // What asks before it happens: a decision that has no Undo, and a rejection, which needs a reason.
  let {
    action,
    targets,
    choice = $bindable(),
    details = $bindable(),
    onconfirm,
    oncancel,
  }: {
    /** The decision to ask about; null closes the dialog. */
    action: Decision | null;
    targets: ReviewProposal[];
    choice: string;
    details: string;
    onconfirm: () => Promise<unknown>;
    oncancel: () => void;
  } = $props();

  const many = $derived(targets.length > 1);
  const what = $derived(many ? plural(targets.length, "change") : (targets[0] && title(targets[0])) || "");
  const target = $derived(refParts(targets[0]?.ref ?? ""));
  /** Names listed before the rest is only counted. */
  const MOST = 10;
  const named = $derived(targets.length > MOST ? targets.slice(0, MOST - 1) : targets);
  /** Reject was pressed without a reason: the field says what is missing until it is there. */
  let asked = $state(false);
  const missing = $derived(asked && action === "reject" ? rejectionError(choice, details) : null);
  $effect(() => {
    if (action === null) asked = false;
  });
  let reasons = $state<HTMLElement>();
  async function decide() {
    asked = true;
    if (action !== "reject" || !rejectionError(choice, details)) return onconfirm();
    await tick();
    // The dialog itself moves to a text field that is invalid; a group of choices is entered at its first.
    if (missing?.field === "choice") reasons?.querySelector("input")?.focus();
    return false;
  }
  const verb = $derived(action === "reject" ? "Reject" : action === "revert" ? "Revert" : "Accept");
</script>

<ConfirmDialog
  bind:open={() => action !== null, (open) => !open && oncancel()}
  title={`${verb} ${what}?`}
  confirm={`${verb} ${many ? what : "change"}`}
  danger={action === "reject"}
  onconfirm={decide}
>
  {#if action === "reject"}
    <fieldset class="field" bind:this={reasons}>
      <legend class="field-label">Reason</legend>
      <div class="reasons">
        {#each rejectionChoices as reason (reason)}<label class="reason">
            <input
              type="radio"
              name="reject-choice"
              value={reason}
              bind:group={choice}
              aria-describedby={missing?.field === "choice" ? "reject-choice-missing" : undefined}
            />{reason}
          </label>{/each}
      </div>
      {#if missing?.field === "choice"}<p class="field-error" id="reject-choice-missing">{missing.text}</p>{/if}
    </fieldset>
    <label class="field details">
      <span class="field-label">{choice === "Other" ? "Details" : "Details (optional)"}</span>
      <textarea
        bind:value={details}
        rows="3"
        maxlength={2000 - choice.length - 2}
        aria-invalid={missing?.field === "details" ? "true" : undefined}
        aria-describedby={missing?.field === "details" ? "reject-details-missing" : undefined}></textarea>
      {#if missing?.field === "details"}<span class="field-error" id="reject-details-missing">{missing.text}</span>{/if}
    </label>
    <p class="muted later">You can reopen {many ? "them" : "it"} later.</p>
  {:else if action === "revert"}
    <p>Restores the asset as it was before this change.</p>
  {:else if many}
    <ul class="names">
      {#each named as proposal (proposal.id)}<li>{title(proposal)}</li>{/each}
      {#if targets.length > named.length}<li>and {targets.length - named.length} more</li>{/if}
    </ul>
  {:else}
    <p>Adds {target.asset} to {target.bundle}. To undo it later, archive the asset.</p>
  {/if}
</ConfirmDialog>

<style>
  legend {
    margin-block-end: var(--space-1);
    padding: 0;
  }
  .later {
    margin: var(--space-2) 0 0;
  }
  .reasons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  .reason {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-block-size: var(--control-height);
    padding-inline: var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
    cursor: pointer;
  }
  .reason:hover {
    border-color: var(--border-strong);
  }
  .reason:has(:checked) {
    border-color: var(--accent);
    background: var(--accent-bg);
  }
  .details {
    margin-block-start: var(--space-4);
  }
  .names {
    margin: 0;
    padding-inline-start: var(--space-5);
  }
</style>
