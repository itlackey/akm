<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { onDestroy, tick } from "svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import { plural } from "./format";
  import { workspace } from "./state/workspace.svelte";
  import {
    connectionChanges,
    connectionDraft,
    connectionEntry,
    connectionErrors,
    newConnectionDraft,
    type ConnectionDraft,
    type ConnectionEntry,
  } from "./connections-model";

  let {
    name,
    original,
    existing,
    inherited,
    busy,
    failure,
    cancelHref,
    save,
  }: {
    /** The connection being edited; empty when creating. */
    name: string;
    original: ConnectionEntry | null;
    existing: string[];
    inherited: boolean;
    busy: boolean;
    /** What akm said when it refused the save. */
    failure: unknown;
    cancelHref: string;
    /** Resolves to false when the save failed, so the form is dirty again. */
    save: (name: string, entry: ConnectionEntry) => Promise<boolean> | void;
  } = $props();

  // The form is keyed by the connection, so what it starts from never changes while it is open.
  // svelte-ignore state_referenced_locally
  const creating = !original;
  // svelte-ignore state_referenced_locally
  const base = $state.snapshot(original ? connectionDraft(name, original) : newConnectionDraft());
  let draft = $state<ConnectionDraft>($state.snapshot(base));
  let submitted = $state(false),
    saving = $state(false);
  let form = $state<HTMLFormElement>();
  // What is not needed to connect is folded, until the connection sets some of it.
  let advanced = $state(
      !!(base.contextLength || base.timeoutMs || base.noTimeout || base.concurrency || base.options) ||
        base.models.some((row) => row.options),
    ),
    modelOptions = $state(base.models.some((row) => row.options));

  const errors = $derived(connectionErrors(draft, { existing, creating }));
  const problems = $derived(Object.keys(errors).length);
  const changes = $derived(connectionChanges(draft, base) + (creating && draft.name.trim() ? 1 : 0));
  $effect(() => {
    workspace.guard.dirty = changes > 0 && !saving;
    workspace.guard.what = creating
      ? "This new connection has not been saved."
      : `Your changes to “${name}” have not been saved.`;
  });
  onDestroy(() => {
    workspace.guard.dirty = false;
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    submitted = true;
    if (problems) {
      const shownAlways = creating ? ["name", "endpoint", "apiKey", "model"] : ["endpoint", "apiKey"];
      if (Object.keys(errors).some((key) => !shownAlways.includes(key))) advanced = true;
      if (Object.keys(errors).some((key) => key.startsWith("modelOptions-"))) modelOptions = true;
      await tick();
      form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving = true;
    if ((await save(creating ? draft.name.trim() : name, connectionEntry(draft, original ?? {}))) === false)
      saving = false;
  }
  const shown = (key: string) => (submitted ? errors[key] : undefined);
</script>

{#snippet err(key: string)}{#if shown(key)}<span class="field-error" id={`err-${key}`}>{shown(key)}</span
    >{/if}{/snippet}

{#snippet text(key: "name" | "endpoint" | "apiKey" | "model", label: string, hint: string, placeholder = "")}
  <label class="field">
    <span class="field-label">{label}</span>
    <input
      type={key === "endpoint" ? "url" : "text"}
      bind:value={draft[key]}
      disabled={busy}
      {placeholder}
      autocomplete="off"
      spellcheck="false"
      aria-invalid={shown(key) ? "true" : undefined}
      aria-describedby={shown(key) ? `err-${key}` : undefined}
    />
    {#if hint}<span class="field-hint">{hint}</span>{/if}{@render err(key)}
  </label>
{/snippet}

{#snippet models(hint: string)}
  <fieldset class="field">
    <legend class="field-label">{creating ? "Models by name" : "Models"}</legend>
    <p class="field-hint">{hint}</p>
    {#each draft.models as row, index}
      <div class="model-row">
        <input
          bind:value={row.alias}
          disabled={busy}
          placeholder="Name, such as fast"
          autocomplete="off"
          spellcheck="false"
          aria-label={`Name ${index + 1}`}
          aria-invalid={shown(`alias-${index}`) ? "true" : undefined}
          aria-describedby={shown(`alias-${index}`) ? `err-alias-${index}` : undefined}
        />
        <input
          bind:value={row.model}
          disabled={busy}
          placeholder={draft.model.trim() || "Model"}
          autocomplete="off"
          spellcheck="false"
          aria-label={`Model ${index + 1}`}
          aria-invalid={shown(`model-${index}`) ? "true" : undefined}
          aria-describedby={shown(`model-${index}`) ? `err-model-${index}` : undefined}
        />
        <button
          type="button"
          class="btn-quiet"
          disabled={busy}
          aria-label={`Remove model ${index + 1}`}
          onclick={() => draft.models.splice(index, 1)}>Remove</button
        >
        {@render err(`alias-${index}`)}{@render err(`model-${index}`)}
      </div>
    {/each}
    <div class="btn-row">
      <button
        type="button"
        class="btn-secondary"
        disabled={busy}
        onclick={() => draft.models.push({ alias: "", model: "", options: "" })}>Add model</button
      >
    </div>
  </fieldset>
{/snippet}

<form class="connection-form" bind:this={form} onsubmit={submit} aria-busy={busy} novalidate>
  {#if inherited}<Notice
      ><p>This connection comes from a config file this one extends. Saving makes a copy here.</p></Notice
    >{/if}
  {#if original?.apiKeyFile}<Notice tone="warn"
      ><p>
        akm no longer reads apiKeyFile. <a href={appHref("/settings/config?section=advanced-settings")}
          >Remove it in Advanced</a
        >
      </p></Notice
    >{/if}
  {#if creating}{@render text("name", "Name", "akm uses the one named “default” when nothing else is chosen.")}{/if}
  {@render text("endpoint", "Endpoint", "The base URL of an OpenAI-compatible service", "https://api.openai.com/v1")}
  {@render text("apiKey", "API key (optional)", "Name of an environment variable, such as $OPENAI_API_KEY")}
  {#if creating}{@render text("model", "Model", "")}
  {:else}{@render models("akm picks a model by these names.")}{/if}
  <details bind:open={advanced}>
    <summary>Advanced</summary>
    <div class="fields">
      {#if creating}{@render models("akm picks a model by these names. An empty one uses the model above.")}{/if}
      <div class="numbers">
        <label class="field">
          <span class="field-label">Context length (tokens)</span>
          <input
            inputmode="numeric"
            bind:value={draft.contextLength}
            disabled={busy}
            aria-invalid={shown("contextLength") ? "true" : undefined}
            aria-describedby={shown("contextLength") ? "err-contextLength" : undefined}
          />
          {@render err("contextLength")}
        </label>
        <div class="field">
          <label class="field-label" for="conn-timeout">Timeout (milliseconds)</label>
          <input
            id="conn-timeout"
            inputmode="numeric"
            bind:value={draft.timeoutMs}
            disabled={busy || draft.noTimeout}
            aria-invalid={shown("timeoutMs") ? "true" : undefined}
            aria-describedby={shown("timeoutMs") ? "err-timeoutMs" : undefined}
          />
          <label class="check-label"
            ><input type="checkbox" bind:checked={draft.noTimeout} disabled={busy} /> No timeout</label
          >
          {@render err("timeoutMs")}
        </div>
        <label class="field">
          <span class="field-label">Requests at once</span>
          <input
            inputmode="numeric"
            bind:value={draft.concurrency}
            disabled={busy}
            aria-invalid={shown("concurrency") ? "true" : undefined}
            aria-describedby={shown("concurrency") ? "err-concurrency" : undefined}
          />
          {@render err("concurrency")}
        </label>
      </div>
      <label class="field">
        <span class="field-label">Request options</span>
        <textarea
          class="mono"
          rows="3"
          bind:value={draft.options}
          disabled={busy}
          placeholder={'{ "temperature": 0 }'}
          spellcheck="false"
          aria-invalid={shown("options") ? "true" : undefined}
          aria-describedby={shown("options") ? "err-options" : undefined}></textarea>
        <span class="field-hint">JSON sent with every request</span>{@render err("options")}
      </label>
      {#if draft.models.length}<details bind:open={modelOptions}>
          <summary>Request options for one model</summary>
          <div class="fields">
            {#each draft.models as row, index}<label class="field">
                <span class="field-label">Options for {row.alias.trim() || `model ${index + 1}`}</span>
                <textarea
                  class="mono"
                  rows="3"
                  bind:value={row.options}
                  disabled={busy}
                  spellcheck="false"
                  aria-invalid={shown(`modelOptions-${index}`) ? "true" : undefined}
                  aria-describedby={shown(`modelOptions-${index}`) ? `err-modelOptions-${index}` : undefined}
                ></textarea>{@render err(`modelOptions-${index}`)}
              </label>{/each}
          </div>
        </details>{/if}
    </div>
  </details>
  {#if failure}<ErrorBlock title="The connection was not saved" error={failure} />{/if}
  {#if submitted && problems}<p class="field-error" role="alert">
      Fix {plural(problems, "problem")} before saving.
    </p>{/if}
  <div class="settings-footer sticky-footer" data-bottom-bar>
    {#if !creating}<span class="muted">{changes ? plural(changes, "unsaved change") : "No unsaved changes"}</span>{/if}
    <div class="btn-row">
      <a class="btn btn-secondary" href={appHref(cancelHref)}>Cancel</a><button
        type="submit"
        disabled={busy || (!creating && !changes)}
        >{#if busy}<span class="spinner" aria-hidden="true"></span> Saving…{:else}{creating
            ? "Add connection"
            : "Save connection"}{/if}</button
      >
    </div>
  </div>
</form>

<style>
  .connection-form,
  .fields {
    display: grid;
    gap: var(--space-5);
  }
  .connection-form {
    max-inline-size: 44rem;
  }
  .fields {
    padding-block-start: var(--space-3);
  }
  .settings-footer .btn-row {
    margin-inline: auto 0;
  }
  /* A field focused near the save bar scrolls clear of it. */
  .connection-form :is(input, textarea, button) {
    scroll-margin-block-end: 6rem;
  }
  fieldset.field {
    gap: var(--space-2);
  }
  .model-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto;
    gap: var(--space-2);
  }
  .model-row :global(.field-error) {
    grid-column: 1 / -1;
  }
  .numbers {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    align-items: start;
    gap: var(--space-3);
  }
  @media (width < 48rem) {
    .numbers {
      grid-template-columns: minmax(0, 1fr);
    }
    .model-row {
      grid-template-columns: minmax(0, 1fr) auto;
      margin-block-end: var(--space-2);
    }
    .model-row > :nth-child(2) {
      grid-column: 1 / -1;
      grid-row: 2;
    }
  }
</style>
