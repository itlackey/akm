<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { onDestroy, tick } from "svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
  import FormFooter from "./ui/FormFooter.svelte";
  import Notice from "./ui/Notice.svelte";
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
    /** Settles when the save is over, also one that failed. */
    save: (name: string, entry: ConnectionEntry) => Promise<void>;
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

  // A new connection is in the list as soon as it is saved, while this form is still open.
  const errors = $derived(saving ? {} : connectionErrors(draft, { existing, creating }));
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
      await tick();
      form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving = true;
    await save(creating ? draft.name.trim() : name, connectionEntry(draft, original ?? {}));
    saving = false;
  }
  const shown = (key: string) => (submitted ? errors[key] : undefined);
</script>

{#snippet err(key: string)}{#if shown(key)}<span class="field-error" id={`err-${key}`}>
      {shown(key)}
    </span>{/if}{/snippet}

{#snippet text(key: "name" | "endpoint" | "apiKey" | "model", label: string, hint: string, placeholder = "")}
  <Field {label} {hint} error={shown(key)}>
    {#snippet children(field)}<input
        {...field}
        type={key === "endpoint" ? "url" : "text"}
        bind:value={draft[key]}
        disabled={busy}
        {placeholder}
        autocomplete="off"
        spellcheck="false"
      />{/snippet}
  </Field>
{/snippet}

{#snippet models(hint: string)}
  <fieldset class="field">
    <legend class="field-label">{creating ? "Models by name" : "Name, model and options"}</legend>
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
        <input
          class="mono"
          bind:value={row.options}
          disabled={busy}
          placeholder={'Options, such as { "temperature": 0 }'}
          autocomplete="off"
          spellcheck="false"
          aria-label={`Options for ${row.alias.trim() || `model ${index + 1}`}`}
          aria-invalid={shown(`modelOptions-${index}`) ? "true" : undefined}
          aria-describedby={shown(`modelOptions-${index}`) ? `err-modelOptions-${index}` : undefined}
        />
        <button
          type="button"
          class="btn-quiet"
          disabled={busy}
          aria-label={`Remove model ${index + 1}`}
          onclick={() => draft.models.splice(index, 1)}
        >
          Remove
        </button>
        {@render err(`alias-${index}`)}{@render err(`model-${index}`)}{@render err(`modelOptions-${index}`)}
      </div>
    {/each}
    <div class="btn-row">
      <button
        type="button"
        class="btn-secondary"
        disabled={busy}
        onclick={() => draft.models.push({ alias: "", model: "", options: "" })}
      >
        Add model
      </button>
    </div>
  </fieldset>
{/snippet}

<form class="connection-form" bind:this={form} onsubmit={submit} aria-busy={busy} novalidate>
  {#if inherited}<Notice>
      <p>This connection comes from a config file this one extends. Saving makes a copy here.</p>
    </Notice>{/if}
  {#if original?.apiKeyFile}<Notice tone="warn">
      <p>
        akm no longer reads apiKeyFile. <a href={appHref("/settings/config?section=advanced-settings")}>
          Remove it in All settings
        </a>
      </p>
    </Notice>{/if}
  <section class={["form-group", { first: creating }]}>
    <h3>Service</h3>
    <div>
      {#if creating}{@render text("name", "Name", "akm uses the one named “default” when nothing else is chosen.")}{/if}
      {@render text(
        "endpoint",
        "Endpoint",
        "The base URL of an OpenAI-compatible service",
        "https://api.openai.com/v1",
      )}
      {@render text("apiKey", "API key (optional)", "Name of an environment variable, such as $OPENAI_API_KEY")}
    </div>
  </section>
  <section class="form-group">
    <h3>Models</h3>
    <div>
      {#if creating}{@render text("model", "Model", "")}{/if}
      {@render models(`akm picks a model by these names.${creating ? " An empty one uses the model above." : ""}`)}
    </div>
  </section>
  <section class="form-group">
    <h3>Requests</h3>
    <div>
      <div class="numbers">
        <Field label="Context length (tokens)" error={shown("contextLength")}>
          {#snippet children(field)}<input
              {...field}
              inputmode="numeric"
              bind:value={draft.contextLength}
              disabled={busy}
            />{/snippet}
        </Field>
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
          <label class="check-label">
            <input type="checkbox" bind:checked={draft.noTimeout} disabled={busy} /> No timeout
          </label>
          {@render err("timeoutMs")}
        </div>
        <Field label="Requests at once" error={shown("concurrency")}>
          {#snippet children(field)}<input
              {...field}
              inputmode="numeric"
              bind:value={draft.concurrency}
              disabled={busy}
            />{/snippet}
        </Field>
      </div>
      <Field label="Options" hint="JSON sent with every request" error={shown("options")}>
        {#snippet children(field)}<textarea
            {...field}
            class="mono"
            rows="3"
            bind:value={draft.options}
            disabled={busy}
            placeholder={'{ "temperature": 0 }'}
            spellcheck="false"></textarea>{/snippet}
      </Field>
    </div>
  </section>
  {#if failure}<ErrorBlock title="The connection was not saved" error={failure} />{/if}
  <FormFooter
    save={creating ? "Add connection" : "Save connection"}
    {changes}
    problems={submitted ? problems : 0}
    {busy}
    cancelHref={creating ? appHref("/settings/connections") : undefined}
    discard={() => {
      draft = $state.snapshot(base);
      submitted = false;
    }}
  />
</form>

<style>
  .connection-form {
    display: grid;
    gap: var(--space-5);
  }
  .first {
    padding-block-start: 0;
    border-block-start: 0;
  }
  fieldset.field {
    gap: var(--space-2);
  }
  .model-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto;
    gap: var(--space-2);
  }
  .model-row > :nth-child(3) {
    grid-column: 2;
    grid-row: 2;
  }
  .model-row > :nth-child(4) {
    grid-column: 3;
    grid-row: 1;
  }
  .model-row + .model-row {
    margin-block-start: var(--space-2);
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
    .model-row > :nth-child(3) {
      grid-column: 1 / -1;
      grid-row: 3;
    }
    .model-row > :nth-child(4) {
      grid-column: 2;
    }
  }
</style>
