<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
  import Icon from "./Icon.svelte";
  import MoreMenu from "./ui/MoreMenu.svelte";
  import PropertyList from "./PropertyList.svelte";
  import { propertyName, propertySummary, REF_KEYS, sessions } from "./property-names";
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
    customName = $state(""),
    // Fields asked for, or emptied here: they stay while the person is in the form.
    kept = $state<string[]>([]);
  const present = $derived(new Map(properties.entries.map((entry) => [entry.key, entry.value])));
  const automatic = $derived(
    new Set(properties.entries.filter((entry) => entry.automatic || sessions(entry.value)).map((entry) => entry.key)),
  );
  // The keys in use and the ones akm requires. What akm writes itself is not asked for.
  const fields = $derived<Field[]>(
    [
      ...properties.keys.filter(
        (known) => kept.includes(known.key) || (!known.stamped && (known.required || present.has(known.key))),
      ),
      ...[...new Set([...present.keys(), ...kept])]
        .filter((key) => !automatic.has(key) && !properties.keys.some((known) => known.key === key))
        .map((key) => ({ key, kind: Array.isArray(present.get(key)) ? "list" : "text", required: false })),
    ].sort((a, b) => Number(b.key === "title") - Number(a.key === "title")),
  );
  const offered = $derived(
    properties.keys.filter((known) => !known.stamped && !fields.some((field) => field.key === known.key)),
  );
  const scalar = (value: unknown) => value === null || value === undefined || typeof value !== "object";
  /** A value the form can hold and give back as it was: text, a number, a flag, or a list of those. */
  const expressible = (kind: string, value: unknown) =>
    value === undefined || value === null ? kind !== "map" : Array.isArray(value) ? value.every(scalar) : scalar(value);
  const text = (value: unknown) => String(value ?? "");
  const listed = (value: unknown): Json[] =>
    Array.isArray(value) ? (value as Json[]) : text(value) ? [value as Json] : [];
  /** The value to set for what was typed; a number stays a number. */
  function typed(raw: string, before: unknown): Json {
    return typeof before === "number" && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
  }
  function change({ key }: Field, raw: string) {
    keep(key);
    if (!raw.trim()) onChange({ key, remove: true });
    else onChange({ key, value: typed(raw, present.get(key)) });
  }
  function changeList(key: string, items: string[]) {
    const before = listed(present.get(key));
    keep(key);
    lists[key] = items;
    if (!items.length) onChange({ key, remove: true });
    // An item that was not touched stays what it was: a number, or a date.
    else onChange({ key, value: items.map((item) => before.find((old) => text(old) === item) ?? item) });
  }
  // What a list holds until akm has written it: the chip is there at once.
  let lists = $state<Record<string, string[]>>({});
  const shownList = (key: string) => lists[key] ?? present.get(key);
  function keep(key: string) {
    if (!kept.includes(key)) kept.push(key);
  }
  const control = (key: string) => form?.querySelector<HTMLElement>(`[id="${CSS.escape(`prop-${key}`)}"]`);
  async function add(key: string) {
    if (!key) return;
    keep(key);
    customName = "";
    await tick();
    control(key)?.focus();
  }
  async function remove(key: string) {
    kept = kept.filter((entry) => entry !== key);
    delete lists[key];
    onChange({ key, remove: true });
    await tick();
    form?.querySelector<HTMLElement>(".add-property button")?.focus();
  }
  /** What is in the box stays as it is typed; akm's reading of it is shown once the person is elsewhere. */
  const shows = (value: string) => (input: HTMLTextAreaElement) => {
    if (document.activeElement !== input) input.value = value;
  };
</script>

<div class="properties-form" role="group" aria-label="Properties" bind:this={form}>
  {#each fields as field (field.key)}
    {@const value = present.get(field.key)}
    {@const id = `prop-${field.key}`}
    {@const name = propertyName(field.key)}
    {@const list = field.kind === "list" || Array.isArray(value)}
    {@const hint = text(value) === "" && !lists[field.key]?.length ? (field.hint ?? "") : ""}
    <div class="property">
      <label class="field-label" for={id} title={field.key}>{name}</label>
      <div class="value">
        {#if !expressible(field.kind, value)}<span class="structured" {id} tabindex="-1">
            {propertySummary(value)}<button
              type="button"
              class="btn-link"
              aria-label="Edit as text: {name}"
              onclick={onText}
            >
              Edit as text
            </button>
          </span>{:else if field.kind === "flag"}<input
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
          >
            <option value="" selected={value === undefined}>Not set</option>{#each field.values as option}<option
                value={option}
                selected={value === option}
              >
                {option}
              </option>{/each}
          </select>{:else if list}<PropertyList
            {id}
            {name}
            refs={REF_KEYS.has(field.key)}
            items={listed(shownList(field.key)).map(text)}
            describedby={hint ? `${id}-hint` : undefined}
            onchange={(items) => changeList(field.key, items)}
          />{:else}<textarea
            {id}
            rows="1"
            autocomplete="off"
            aria-describedby={hint ? `${id}-hint` : undefined}
            {@attach shows(text(value))}
            oninput={(event) => change(field, event.currentTarget.value)}></textarea>{/if}
        {#if hint}<p class="field-hint" id="{id}-hint">
            {field.required ? "Required. " : ""}{hint}
          </p>{/if}
      </div>
      {#if !field.required}<button
          type="button"
          class="btn-quiet remove"
          aria-label="Remove {name}"
          title="Remove {name}"
          onclick={() => remove(field.key)}
        >
          <Icon name="close" />
        </button>{/if}
    </div>
  {/each}
  <div class="add-property">
    <MoreMenu label="Property to add" text="Add property" icon="plus" start>
      {#each offered as known (known.key)}<button type="button" title={known.hint} onclick={() => add(known.key)}>
          {propertyName(known.key)}
        </button>{/each}
      <input
        class="custom"
        bind:value={customName}
        aria-label="Name of another property"
        placeholder="Another name, then Enter"
        autocomplete="off"
        onkeydown={(event) => {
          if (event.key !== "Enter" || !customName.trim()) return;
          event.preventDefault();
          void add(customName.trim());
        }}
      />
    </MoreMenu>
  </div>
</div>

<style>
  .properties-form {
    --control-height: var(--control-height-small);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    --field-border: var(--border);
    gap: var(--space-4);
    container: properties / inline-size;
  }
  .property {
    display: grid;
    grid-template: "label remove" auto "value value" auto / minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-1) var(--space-3);
  }
  label {
    grid-area: label;
    overflow-wrap: anywhere;
  }
  .value {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-area: value;
    gap: var(--space-1);
    min-inline-size: 0;
  }
  .value :is(textarea, select) {
    inline-size: 100%;
    min-block-size: var(--control-height);
    border-color: var(--field-border);
    &:hover {
      border-color: var(--border-strong);
    }
    &:focus-visible {
      border-color: var(--link);
    }
  }
  /* A long value is read whole: the field grows with its text. */
  textarea {
    field-sizing: content;
    max-block-size: 16rem;
    padding-block: var(--space-1);
    resize: none;
  }
  .value input[type="checkbox"] {
    justify-self: start;
    margin-block: var(--space-1);
  }
  .structured {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    color: var(--muted);
  }
  .remove {
    grid-area: remove;
    min-block-size: var(--space-5);
    padding: 0 var(--space-1);
    color: var(--muted);
  }
  .add-property {
    justify-self: start;
    margin-inline-start: calc(-1 * var(--space-4));
  }
  .custom {
    inline-size: 14rem;
    margin: var(--space-2);
  }
  /* With the room for it the names stand in a column of their own. */
  @container properties (width >= 34rem) {
    .property {
      grid-template: "label value remove" auto / 9rem minmax(0, 1fr) var(--control-height);
      align-items: start;
    }
    label {
      padding-block-start: var(--space-1);
    }
    .remove {
      min-block-size: var(--control-height);
    }
  }
  /* As high as a finger needs. */
  @media (width < 48rem) {
    .properties-form {
      --control-height: 2.75rem;
    }
    textarea {
      padding-block: var(--space-2);
    }
    .remove {
      min-inline-size: var(--control-height);
      min-block-size: var(--control-height);
    }
  }
</style>
