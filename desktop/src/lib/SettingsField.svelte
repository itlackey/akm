<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { SettingsField } from "./settings-presenter";
  let {
    field,
    value = $bindable(),
    source,
    error = "",
    disabled = false,
  }: {
    field: SettingsField;
    value: string;
    source: string | null | undefined;
    /** Why akm refused the value, in one sentence. */
    error?: string;
    disabled?: boolean;
  } = $props();
  // Said only when it is the exception: the value comes from a config this one extends.
  const inherited = $derived(
    source?.startsWith("extends:") ? `Inherited from ${source.slice(8)}. Saving makes a copy here.` : "",
  );
  const hint = $derived([field.hint, inherited].filter(Boolean).join(" "));
  const id = $derived(`setting-${field.key.replace(/[^a-zA-Z0-9-]/g, "-")}`);
  const described = $derived([hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined);
</script>

<div class="field">
  {#if field.kind === "boolean"}<label class="check-label">
      <input
        type="checkbox"
        {id}
        {disabled}
        checked={value === "true"}
        onchange={(event) => (value = String(event.currentTarget.checked))}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={described}
      />
      {field.label}
    </label>{:else}<label class="field-label" for={id}>{field.label}</label>{#if field.kind === "select"}<select
        {id}
        bind:value
        {disabled}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={described}
      >
        {#each field.options ?? [] as [option, label]}<option
            value={option}
            disabled={field.disabledOptions?.includes(option)}
          >
            {label}
          </option>{/each}
      </select>{:else if field.kind === "json" || field.kind === "lines"}<textarea
        {id}
        class="mono"
        rows="4"
        bind:value
        {disabled}
        placeholder={field.placeholder}
        spellcheck="false"
        aria-invalid={error ? "true" : undefined}
        aria-describedby={described}></textarea>{:else}<input
        {id}
        {disabled}
        type={field.kind === "number" ? "number" : field.kind === "url" ? "url" : "text"}
        {value}
        oninput={(event) => (value = event.currentTarget.value)}
        placeholder={field.placeholder}
        autocomplete="off"
        spellcheck="false"
        aria-invalid={error ? "true" : undefined}
        aria-describedby={described}
      />{/if}{/if}
  {#if hint}<p class={["field-hint", field.kind === "boolean" && "check-hint"]} id={`${id}-hint`}>{hint}</p>{/if}
  {#if error}<p class="field-error" id={`${id}-error`}>{error}</p>{/if}
</div>
