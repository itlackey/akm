<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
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
    onconfirm: () => Promise<void>;
    oncancel: () => void;
  } = $props();

  const many = $derived(targets.length > 1);
  const what = $derived(many ? plural(targets.length, "change") : (targets[0] && title(targets[0])) || "");
  const target = $derived(refParts(targets[0]?.ref ?? ""));
  const verb = $derived(action === "reject" ? "Reject" : action === "revert" ? "Revert" : "Accept");
</script>

<ConfirmDialog
  bind:open={() => action !== null, (open) => !open && oncancel()}
  title={`${verb} ${what}?`}
  confirm={`${verb} ${many ? what : "change"}`}
  danger={action === "reject"}
  disabled={action === "reject" && !!rejectionError(choice, details)}
  {onconfirm}
>
  {#if action === "reject"}
    <fieldset class="field">
      <legend class="field-label">Reason</legend>
      <div class="reasons">
        {#each rejectionChoices as reason (reason)}<label class="reason"
            ><input type="radio" name="reject-choice" value={reason} bind:group={choice} />{reason}</label
          >{/each}
      </div>
    </fieldset>
    <label class="field details">
      <span class="field-label">{choice === "Other" ? "Details" : "Details (optional)"}</span>
      <textarea bind:value={details} rows="3" maxlength={2000 - choice.length - 2}></textarea>
    </label>
    <p class="muted later">You can reopen {many ? "them" : "it"} later.</p>
  {:else if action === "revert"}
    <p>Restores the previous version of {target.asset} in {target.bundle}.</p>
  {:else if many}
    <ul class="names">
      {#each targets.slice(0, 5) as proposal (proposal.id)}<li>{title(proposal)}</li>{/each}
      {#if targets.length > 5}<li>and {targets.length - 5} more</li>{/if}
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
