<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
  import Icon from "./Icon.svelte";
  import { propertyName, propertySummary } from "./property-names";
  import type { FrontmatterRead, Json, PropertyChange } from "./types";
  let {
    properties,
    onChange,
    onText,
  }: {
    /** akm's reading of the file's frontmatter and the keys it knows for the type. */
    properties: FrontmatterRead;
    /** A key was set (`value`) or removed, on every keystroke; the editor asks akm to apply it to the text. */
    onChange: (change: PropertyChange) => void;
    /** The properties are wanted as text, with the document. */
    onText: () => void;
  } = $props();
  interface Field {
    key: string;
    kind: string;
    required: boolean;
    values?: readonly string[];
    hint?: string;
  }
  let form = $state<HTMLElement>(),
    adding = $state(false),
    customName = $state(""),
    // Fields asked for, or emptied here: they stay while the person is in the form.
    kept = $state<string[]>([]);
  const present = $derived(new Map(properties.entries.map((entry) => [entry.key, entry.value])));
  // The keys in use and the ones akm requires. What akm writes itself is not asked for.
  const fields = $derived<Field[]>(
    [
      ...properties.keys.filter(
        (known) => kept.includes(known.key) || (!known.stamped && (known.required || present.has(known.key))),
      ),
      ...[...new Set([...present.keys(), ...kept])]
        .filter((key) => !properties.keys.some((known) => known.key === key))
        .map((key) => ({ key, kind: Array.isArray(present.get(key)) ? "list" : "text", required: false })),
    ].sort((a, b) => Number(b.key === "title") - Number(a.key === "title")),
  );
  const offered = $derived(
    properties.keys.filter((known) => !known.stamped && !fields.some((field) => field.key === known.key)),
  );
  const scalar = (value: unknown) => value === null || value === undefined || typeof value !== "object";
  /** A value one field can hold and give back as it was: text, a number, a flag, or a list whose items have no comma. */
  const expressible = (kind: string, value: unknown) =>
    value === undefined || value === null
      ? kind !== "map"
      : Array.isArray(value)
        ? value.every((item) => scalar(item) && !String(item).includes(","))
        : scalar(value);
  const text = (value: unknown) => (Array.isArray(value) ? value.join(", ") : String(value ?? ""));
  /** The value to set for what was typed; a number stays a number. */
  function typed(raw: string, before: unknown): Json {
    return typeof before === "number" && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
  }
  function change({ key, kind }: Field, raw: string) {
    keep(key);
    if (!raw.trim()) onChange({ key, remove: true });
    else if (kind === "list")
      onChange({
        key,
        value: raw
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      });
    else onChange({ key, value: typed(raw, present.get(key)) });
  }
  function keep(key: string) {
    if (!kept.includes(key)) kept.push(key);
  }
  const control = (key: string) => form?.querySelector<HTMLElement>(`[id="${CSS.escape(`prop-${key}`)}"]`);
  async function add(key: string) {
    if (!key) return;
    keep(key);
    adding = false;
    customName = "";
    await tick();
    control(key)?.focus();
  }
  async function remove(key: string) {
    kept = kept.filter((entry) => entry !== key);
    onChange({ key, remove: true });
    await tick();
    form?.querySelector<HTMLElement>(".add-property")?.focus();
  }
  async function ask() {
    adding = !adding;
    if (!adding) return;
    await tick();
    form?.querySelector<HTMLElement>(".choices :is(button, input)")?.focus();
  }
  function choicesKey(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    adding = false;
    form?.querySelector<HTMLElement>(".add-property")?.focus();
  }
  /** What is in the box stays as it is typed; akm's reading of it is shown once the person is elsewhere. */
  const shows = (value: string) => (input: HTMLInputElement) => {
    if (document.activeElement !== input) input.value = value;
  };
</script>

<div class="properties-form" role="group" aria-label="Properties" id="editor-properties" bind:this={form}>
  {#each fields as field (field.key)}
    {@const value = present.get(field.key)}
    {@const id = `prop-${field.key}`}
    {@const name = propertyName(field.key)}
    {@const hint = text(value) === "" ? (field.hint ?? "") : ""}
    <div class="property">
      <label class="field-label" for={id}>{name}</label>
      <div class="value">
        {#if !expressible(field.kind, value)}<span class="structured" {id} tabindex="-1"
            >{propertySummary(value)}<button
              type="button"
              class="btn-link"
              aria-label="Edit as text: {name}"
              onclick={onText}>Edit as text</button
            ></span
          >{:else if field.kind === "flag"}<input
            {id}
            type="checkbox"
            checked={value === true}
            onchange={(event) => {
              keep(field.key);
              onChange({ key: field.key, value: event.currentTarget.checked });
            }}
          />{:else if field.values}<select
            {id}
            aria-describedby={hint ? `${id}-hint` : undefined}
            onchange={(event) => change(field, event.currentTarget.value)}
            ><option value="" selected={value === undefined}>Not set</option>{#each field.values as option}<option
                value={option}
                selected={value === option}>{option}</option
              >{/each}</select
          >{:else}<input
            {id}
            autocomplete="off"
            aria-describedby={hint ? `${id}-hint` : undefined}
            {@attach shows(text(value))}
            oninput={(event) => change(field, event.currentTarget.value)}
          />{/if}
        {#if hint}<p class="field-hint" id="{id}-hint">
            {field.required ? "Required. " : ""}{hint}{field.kind === "list" ? " Separate items with commas." : ""}
          </p>{/if}
      </div>
      {#if !field.required}<button
          type="button"
          class="btn-quiet remove"
          aria-label="Remove {name}"
          title="Remove {name}"
          onclick={() => remove(field.key)}><Icon name="close" /></button
        >{/if}
    </div>
  {/each}
  <div class="toolbar">
    <button type="button" class="btn-quiet add-property" aria-expanded={adding} onclick={ask}
      ><Icon name="plus" />Add property</button
    ><button type="button" class="btn-quiet" onclick={onText}>Edit as text</button>
  </div>
  {#if adding}<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- only Escape, from the controls inside. -->
    <div class="choices" role="group" aria-label="Property to add" onkeydown={choicesKey}>
      {#each offered as known (known.key)}<button
          type="button"
          class="btn-secondary"
          title={known.hint}
          onclick={() => add(known.key)}>{propertyName(known.key)}</button
        >{/each}
      <span class="custom"
        ><input
          bind:value={customName}
          aria-label="Name of another property"
          placeholder="Another name"
          autocomplete="off"
          onkeydown={(event) => {
            if (event.key === "Enter") void add(customName.trim());
          }}
        /><button
          type="button"
          class="btn-secondary"
          aria-disabled={customName.trim() ? undefined : "true"}
          onclick={() => add(customName.trim())}>Add</button
        ></span
      >
    </div>{/if}
</div>

<style>
  .properties-form {
    display: grid;
    gap: var(--space-2);
    margin-block-end: var(--space-4);
    padding: var(--space-3) var(--space-4);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .property {
    display: grid;
    grid-template-columns: 9rem minmax(0, 1fr) var(--control-height-small);
    align-items: start;
    gap: var(--space-1) var(--space-3);
  }
  .property label {
    display: flex;
    align-items: center;
    min-block-size: var(--control-height-small);
    overflow-wrap: anywhere;
  }
  .value {
    display: grid;
    gap: var(--space-1);
    min-inline-size: 0;
  }
  .value :is(input:not([type="checkbox"]), select) {
    inline-size: 100%;
    min-block-size: var(--control-height-small);
  }
  .value input[type="checkbox"] {
    margin-block: var(--space-2);
  }
  .structured {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-block-size: var(--control-height-small);
    color: var(--muted);
  }
  .remove {
    min-block-size: var(--control-height-small);
    padding: 0;
  }
  .toolbar {
    justify-content: space-between;
  }
  .choices,
  .custom {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  .choices :is(button, input) {
    min-block-size: var(--control-height-small);
  }
  .custom input {
    inline-size: 11rem;
  }
  @media (width < 48rem) {
    .properties-form {
      padding: var(--space-3);
    }
    .property {
      grid-template-columns: minmax(0, 1fr) var(--control-height);
    }
    .property label {
      grid-column: 1 / -1;
      min-block-size: 0;
    }
    /* As high as a finger needs. */
    :is(.value, .choices) :is(button, input:not([type="checkbox"]), select),
    .remove {
      min-block-size: var(--control-height);
    }
  }
</style>
