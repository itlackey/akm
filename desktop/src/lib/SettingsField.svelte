<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { provenance } from "./settings-presenter";
  import type { SettingsField } from "./settings-presenter";
  let {
    field,
    value = $bindable(),
    source,
    disabled = false,
  }: { field: SettingsField; value: string; source: string | null | undefined; disabled?: boolean } = $props();
  // Said only when it is the exception: the value comes from a config this one extends.
  const inherited = $derived(source?.startsWith("extends:") ? `${provenance(source)}. Saving makes a copy here.` : "");
  const id = $derived(`setting-${field.key.replace(/[^a-zA-Z0-9-]/g, "-")}`);
</script>

<div class="field">
  {#if field.kind === "boolean"}<label class="check-label"
      ><input
        type="checkbox"
        {id}
        {disabled}
        checked={value === "true"}
        onchange={(event) => (value = String(event.currentTarget.checked))}
        aria-describedby={field.hint || inherited ? `${id}-hint` : undefined}
      />
      {field.label}</label
    >{:else}<label class="field-label" for={id}>{field.label}</label>{#if field.kind === "select"}<select
        {id}
        bind:value
        {disabled}
        aria-describedby={field.hint || inherited ? `${id}-hint` : undefined}
        >{#each field.options ?? [] as [option, label]}<option
            value={option}
            disabled={field.disabledOptions?.includes(option)}>{label}</option
          >{/each}</select
      >{:else}<input
        {id}
        {disabled}
        type={field.kind === "number" ? "number" : field.kind === "url" ? "url" : "text"}
        {value}
        oninput={(event) => (value = event.currentTarget.value)}
        placeholder={field.placeholder}
        autocomplete="off"
        spellcheck="false"
        aria-describedby={field.hint || inherited ? `${id}-hint` : undefined}
      />{/if}{/if}
  {#if field.hint || inherited}<p class={["field-hint", field.kind === "boolean" && "check-hint"]} id={`${id}-hint`}>
      {field.hint}
      {inherited}
    </p>{/if}
</div>
