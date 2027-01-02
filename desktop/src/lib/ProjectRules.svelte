<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
  import type { Answer } from "./answers.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Unread from "./ui/Unread.svelte";
  import { moveRule, type RuleChoices } from "./projects-model";

  let {
    rules = $bindable(),
    offered,
    project,
    name,
    busy,
    hint = rules.length
      ? "Only these rules load, in this order."
      : "With none chosen, the project loads its own rules and the shared ones.",
  }: {
    /** The refs to write, in load order; empty: automatic selection. */
    rules: string[];
    /** What akm has to choose from. */
    offered: Answer<RuleChoices>;
    /** The saved project whose list and effect akm reports; empty when adding. */
    project: string;
    /** The name in the form, for the automatic-selection sentence. */
    name: string;
    busy: boolean;
    hint?: string;
  } = $props();

  let announce = $state(""),
    order = $state<HTMLElement>(),
    fieldset = $state<HTMLElement>();

  const choices = $derived(offered.current);
  const found = (ref: string) => choices?.listed.find((item) => item.ref === ref);
  const describe = (ref: string) => {
    const listed = found(ref);
    return (
      (listed && "description" in listed ? listed.description : undefined) ??
      choices?.available.find((item) => item.ref === ref)?.description ??
      ""
    );
  };
  /** A rule is chosen under the spelling it was listed with, which may differ from the one akm prints. */
  function itemResolvesTo(entry: string, ref: string) {
    const item = found(entry);
    return item && "resolved" in item && item.resolved === ref;
  }
  const spellings = (ref: string) => rules.filter((entry) => entry === ref || itemResolvesTo(entry, ref));

  function toggle(ref: string, on: boolean) {
    rules = on ? [...rules, ref] : rules.filter((entry) => !spellings(ref).includes(entry));
  }
  async function move(index: number, by: -1 | 1, label: string) {
    rules = moveRule(rules, index, by);
    announce = `${label} is now ${index + by + 1} of ${rules.length}.`;
    await tick();
    // The buttons stay where the rule was; follow it, and stay on the same direction until it reaches an end.
    const item = order?.children[index + by];
    const same = item?.querySelector<HTMLElement>(`[data-move="${by < 0 ? "up" : "down"}"]:not(:disabled)`);
    (same ?? item?.querySelector<HTMLElement>("[data-move]:not(:disabled)"))?.focus();
  }
  async function drop(index: number, label: string) {
    rules = rules.filter((_, i) => i !== index);
    announce = `${label} removed.`;
    await tick();
    const next = order?.children[Math.min(index, rules.length - 1)];
    (next?.querySelector<HTMLElement>("[data-drop]") ?? fieldset?.querySelector<HTMLElement>("input"))?.focus();
  }
</script>

<fieldset class="field wide rules" bind:this={fieldset}>
  <legend class="field-label">Rules to load</legend>
  <p class="field-hint">{hint}</p>
  {#if choices && offered.error}<ErrorBlock
      title="The rules could not load"
      error={offered.error}
      retry={() => offered.refresh()}
    />{/if}
  {#if !choices}<Unread answer={offered} title="The rules could not load" label="Loading the rules…" rows={4} />{:else}
    {#if choices.available.length}
      {#each choices.available as rule (rule.ref)}
        <label class="check-label rule-choice">
          <input
            type="checkbox"
            checked={spellings(rule.ref).length > 0}
            disabled={busy}
            onchange={(event) => toggle(rule.ref, event.currentTarget.checked)}
          />
          <span>
            <span class="mono wrap">{rule.ref}</span>{#if rule.description}{" "}<span class="muted small">
                {rule.description}
              </span>{/if}
          </span>
        </label>
      {/each}
    {:else}<p class="muted">No enabled bundle has rules yet.</p>{/if}
  {/if}
  {#if rules.length}
    <h3 class="rules-order" id="rules-order">Load order</h3>
    <ol class="plain rule-order" aria-labelledby="rules-order" bind:this={order}>
      {#each rules as ref, index}
        {const problem = $derived(found(ref)?.problem)}
        <li class="rule-item">
          <span class="rule-text">
            <span class="mono wrap">{ref}</span>
            {#if problem}<span class="field-error" role="status">
                Not found: {problem}. Remove it.
              </span>{:else if describe(ref)}<span class="muted small">{describe(ref)}</span>{/if}
          </span>
          <span class="rule-actions">
            <button
              type="button"
              class="btn-quiet"
              data-move="up"
              disabled={busy || index === 0}
              aria-label={`Move ${ref} up`}
              onclick={() => move(index, -1, ref)}
            >
              Up
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-move="down"
              disabled={busy || index === rules.length - 1}
              aria-label={`Move ${ref} down`}
              onclick={() => move(index, 1, ref)}
            >
              Down
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-drop
              disabled={busy}
              aria-label={`Remove ${ref} from the list`}
              onclick={() => drop(index, ref)}
            >
              Remove
            </button>
          </span>
        </li>
      {/each}
    </ol>
  {/if}
  <p class="sr-only" role="status">{announce}</p>
  {#if project && choices?.available.length}
    <p class="muted">
      {#if choices.applies.length}Loads now: <span class="mono wrap">
          {choices.applies.map((rule) => rule.ref).join(", ")}
        </span>{:else}Loads no rules now.{/if}
    </p>
  {/if}
</fieldset>

<style>
  .rule-choice {
    align-items: baseline;
  }
  .rule-order {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--space-2);
  }
  .rule-item {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-2);
    margin: 0;
    padding-block: var(--space-2);
    border-block-end: 1px solid var(--border);
  }
  .rule-actions {
    display: flex;
    gap: var(--space-2);
  }
  @media (width < 48rem) {
    .rule-item {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .rule-text {
    display: grid;
    min-inline-size: 0;
  }
  .rules-order {
    margin: var(--space-3) 0 0;
    font-size: var(--text-s);
  }
</style>
