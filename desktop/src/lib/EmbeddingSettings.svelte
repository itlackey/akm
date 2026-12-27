<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { apiPost } from "./client";
  import {
    embeddingAnswer,
    embeddingChanges,
    embeddingDraft,
    embeddingErrors,
    keyStatus,
    reembeds,
    embeddingBlock,
    type EmbeddingDraft,
    type EmbeddingSource,
  } from "./embedding-model";
  import { plural } from "./format";
  import type { SettingsConfig } from "./settings-presenter";
  import { showToast } from "./state/toasts.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";

  let {
    config,
    reload,
    unsaved = $bindable(0),
  }: { config: SettingsConfig; reload: () => Promise<void>; unsaved?: number } = $props();

  const original = $derived(embeddingBlock(config.config.embedding));
  const base = $derived(embeddingDraft(original));
  const hasConnection = $derived(config.defaultConnection !== null);
  let draft = $state<EmbeddingDraft>(embeddingDraft(undefined));
  let busy = $state(false),
    submitted = $state(false),
    failure = $state<unknown>(null),
    baseline = "";
  // The form starts from what is saved, and starts again only when that changed: saving another section keeps this one.
  $effect.pre(() => {
    const next = JSON.stringify(base);
    if (next === baseline) return;
    baseline = next;
    draft = { ...base };
    submitted = false;
  });
  const errors = $derived(embeddingErrors(draft, { hasConnection }));
  const changes = $derived(embeddingChanges(draft, base));
  $effect(() => {
    unsaved = changes;
  });
  const sources: Array<[EmbeddingSource, string]> = [
    ["local", "Built in, on this computer"],
    ["connection", "On the default connection"],
    ["endpoint", "Another endpoint"],
  ];
  const disabled = (source: EmbeddingSource) =>
    (source === "local" && !config.localEmbeddings && base.source !== "local") ||
    (source === "connection" && !hasConnection && base.source !== "connection");

  async function save(event: Event) {
    event.preventDefault();
    if (busy || !changes) return;
    submitted = true;
    if (Object.keys(errors).length) return;
    busy = true;
    failure = null;
    try {
      await apiPost("/config/embedding", embeddingAnswer(draft));
      await reload();
      // A key that was typed is saved, not kept in the form.
      draft = { ...base };
      submitted = false;
      showToast({ title: "Settings saved" });
    } catch (cause) {
      failure = cause;
    } finally {
      busy = false;
    }
  }
</script>

<form onsubmit={save}>
  <div class="settings-fields">
    <div class="field">
      <label class="field-label" for="embedding-source">Where the model runs</label>
      <select id="embedding-source" bind:value={draft.source} disabled={busy}>
        {#each sources as [value, label]}<option {value} disabled={disabled(value)}
            >{label}{value === "local" && !config.localEmbeddings ? " (not available on this computer)" : ""}</option
          >{/each}
      </select>
      {#if config.config.semanticSearchMode === "off"}<p class="field-hint">
          Saving also turns semantic search on.
        </p>{/if}
    </div>
    {#if draft.source !== "local"}
      {#if draft.source === "endpoint"}<div class="field">
          <label class="field-label" for="embedding-endpoint">Endpoint</label>
          <input
            id="embedding-endpoint"
            type="url"
            bind:value={draft.endpoint}
            disabled={busy}
            autocomplete="off"
            spellcheck="false"
            aria-invalid={submitted && errors.endpoint ? "true" : undefined}
            aria-describedby={submitted && errors.endpoint ? "embedding-endpoint-error" : undefined}
          />
          <p class="field-hint">The base URL of an OpenAI-compatible server, ending in /v1.</p>
          {#if submitted && errors.endpoint}<p class="field-error" id="embedding-endpoint-error">
              {errors.endpoint}
            </p>{/if}
        </div>{/if}
      <div class="field">
        <label class="field-label" for="embedding-model">Model</label>
        <input
          id="embedding-model"
          bind:value={draft.model}
          disabled={busy}
          autocomplete="off"
          spellcheck="false"
          aria-invalid={submitted && errors.model ? "true" : undefined}
          aria-describedby={submitted && errors.model ? "embedding-model-error" : undefined}
        />
        {#if draft.source === "connection"}<p class="field-hint">
            The name the connection {config.defaultConnection ? `“${config.defaultConnection}”` : ""} uses for the model.
          </p>{/if}
        {#if submitted && errors.model}<p class="field-error" id="embedding-model-error">{errors.model}</p>{/if}
      </div>
      {#if draft.source === "endpoint"}<div class="field">
          <label class="field-label" for="embedding-key">API key</label>
          <input
            id="embedding-key"
            class="mono"
            type="password"
            bind:value={draft.apiKey}
            disabled={busy}
            placeholder="$EMBEDDING_API_KEY or the key"
            autocomplete="off"
            spellcheck="false"
          />
          <p class="field-hint">
            {keyStatus(original, config.embeddingKeyEndpoint, draft, base)} Enter a variable such as $EMBEDDING_API_KEY, or
            paste a key: akm keeps it in credentials.json. Empty changes nothing.
          </p>
        </div>{/if}
    {/if}
    {#if reembeds(draft, base)}<p class="notice" role="status">
        Search will be rebuilt the next time the library is indexed.
      </p>{/if}
  </div>
  {#if failure}<ErrorBlock title="The change was not saved" error={failure} />{/if}
  <div class="settings-footer">
    <span class="muted small">{changes ? plural(changes, "unsaved change") : ""}</span>
    <div class="btn-row">
      {#if changes}<button class="btn-secondary" type="button" onclick={() => (draft = { ...base })}
          >Reset changes</button
        >{/if}
      <button aria-disabled={busy || !changes}>{busy ? "Saving…" : "Save changes"}</button>
    </div>
  </div>
</form>

<style>
  form {
    margin-block-start: var(--space-4);
  }
  .btn-row {
    margin: 0 0 0 auto;
  }
</style>
