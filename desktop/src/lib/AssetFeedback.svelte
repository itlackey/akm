<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
  import { apiPost } from "./client";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
  let {
    ref,
    requireReason,
    historyHref,
    changeHref = "",
    onSaved,
  }: {
    ref: string;
    /** akm is set to refuse "Not right" without a reason. */
    requireReason: boolean;
    /** Where every answer so far is listed. */
    historyHref: string;
    /** Where a change to the asset can be suggested. */
    changeHref?: string;
    onSaved: () => void;
  } = $props();
  let asking = $state(false),
    reason = $state(""),
    missing = $state(false),
    busy = $state(false),
    saved = $state<"" | "positive" | "negative">(""),
    error = $state<unknown>(null);
  let field = $state<HTMLTextAreaElement>(),
    notRight = $state<HTMLButtonElement>(),
    done = $state<HTMLElement>();
  async function ask(open: boolean) {
    asking = open;
    missing = false;
    error = null;
    await tick();
    (open ? field : notRight)?.focus({ preventScroll: true });
    // The whole form, with its buttons, and not only the field.
    if (open) field?.form?.scrollIntoView({ block: "nearest" });
  }
  async function send(signal: "positive" | "negative") {
    if (busy) return;
    missing = signal === "negative" && requireReason && !reason.trim();
    if (missing) return field?.focus();
    busy = true;
    error = null;
    try {
      await apiPost("/feedback", { ref, signal, reason: signal === "negative" ? reason.trim() : "" });
      saved = signal;
      onSaved();
      await tick();
      done?.focus();
    } catch (cause) {
      error = cause;
    } finally {
      busy = false;
    }
  }
</script>

<section aria-label="Feedback">
  {#if asking && !saved}<form
      novalidate
      onsubmit={(event) => {
        event.preventDefault();
        void send("negative");
      }}
    >
      <Field
        id="feedback-reason"
        label={`What is not right?${requireReason ? "" : " (optional)"}`}
        error={missing && !reason.trim() ? "Say what is not right." : ""}
      >
        {#snippet children(given)}<textarea
            {...given}
            rows="3"
            required={requireReason}
            bind:value={reason}
            bind:this={field}></textarea>{/snippet}
      </Field>
      <div class="btn-row at-end">
        <button type="button" class="btn-secondary" onclick={() => ask(false)}>Cancel</button><button
          aria-disabled={busy ? "true" : undefined}
        >
          {busy ? "Sending…" : "Send feedback"}
        </button>
      </div>
    </form>
  {:else}<div class="line">
      {#if saved}<p bind:this={done} tabindex="-1">
          You said this was {saved === "positive" ? "helpful" : "not right"}. <a href={historyHref}>See all feedback</a>
        </p>
      {:else}<p>Was this useful?</p>
        <button
          type="button"
          class="btn-secondary"
          aria-disabled={busy ? "true" : undefined}
          onclick={() => send("positive")}
        >
          Helpful
        </button><button type="button" class="btn-secondary" bind:this={notRight} onclick={() => ask(true)}>
          Not right
        </button>{/if}
      {#if changeHref}<a class="btn btn-quiet" href={changeHref}>Correct a mistake</a>{/if}
    </div>{/if}
  {#if error}<ErrorBlock title="The feedback was not saved" {error} />{/if}
</section>

<style>
  section {
    max-inline-size: var(--text-max);
    margin-block-start: var(--space-6);
    padding-block-start: var(--space-4);
    border-block-start: 1px solid var(--border);
  }
  .line {
    --control-height: var(--control-height-small);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  p {
    margin: 0 var(--space-2) 0 0;
    &:focus {
      outline: none;
    }
  }
  /* On the right, apart from the answers. */
  .line > a {
    margin-inline-start: auto;
  }
  @media (width < 48rem) {
    p {
      flex-basis: 100%;
    }
    .line > a {
      margin-inline-start: 0;
      padding-inline: 0;
    }
  }
</style>
