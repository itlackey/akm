<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick } from "svelte";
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
  import RefreshIndex from "./RefreshIndex.svelte";
  import { semanticState, type SettingsBundleResponse, type SettingsConfig } from "./settings-presenter";
  import { showToast } from "./state/toasts.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";

  let {
    config,
    index,
    reload,
    unsaved = $bindable(0),
  }: {
    config: SettingsConfig;
    index: SettingsBundleResponse["index"];
    reload: () => Promise<void>;
    unsaved?: number;
  } = $props();

  const wasOn = $derived(config.config.semanticSearchMode !== "off");
  const readiness = $derived(semanticState(index));
  const original = $derived(embeddingBlock(config.config.embedding));
  const base = $derived(embeddingDraft(original));
  const hasConnection = $derived(config.defaultConnection !== null);
  let draft = $state<EmbeddingDraft>(embeddingDraft(undefined)),
    on = $state(false);
  let busy = $state(false),
    submitted = $state(false),
    failure = $state<unknown>(null),
    form = $state<HTMLFormElement>(),
    baseline = "";
  // The form starts from what is saved, and starts again only when that changed: saving another section keeps this one.
  $effect.pre(() => {
    const next = JSON.stringify([base, wasOn]);
    if (next === baseline) return;
    baseline = next;
    reset();
  });
  function reset() {
    draft = { ...base };
    on = wasOn;
    submitted = false;
  }
  const errors = $derived<Record<string, string>>(
    on ? embeddingErrors(draft, { hasConnection, localEmbeddings: config.localEmbeddings }) : {},
  );
  // Off, the model is not asked for, so what was typed about it does not count.
  const modelChanges = $derived(on ? embeddingChanges(draft, base) : 0);
  const changes = $derived(modelChanges + Number(on !== wasOn));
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
    if (Object.keys(errors).length) {
      await tick();
      form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    busy = true;
    failure = null;
    try {
      // akm's setup saves a model and turns semantic search on with it; the switch alone is one setting.
      if (modelChanges) await apiPost("/config/embedding", embeddingAnswer(draft));
      else await apiPost("/config/set", { set: { semanticSearchMode: on ? "auto" : "off" } });
      await reload();
      // A key that was typed is saved, not kept in the form.
      reset();
      showToast({ title: "Settings saved" });
    } catch (cause) {
      failure = cause;
    } finally {
      busy = false;
    }
  }
</script>

{#if readiness === "waiting"}<Notice
    title={index.embeddingCoverage ? "Some assets are missing from semantic search" : "Search still uses words alone"}
  >
    <p>Refresh the index to add {index.embeddingCoverage ? "them" : "your assets to semantic search"}.</p>
    <div class="btn-row"><RefreshIndex {reload} /></div>
  </Notice>
{:else if readiness === "broken"}<Notice tone="warn" title="Semantic search is not working">
    <p>Search still finds assets by their words. Check the model below, then refresh the index.</p>
    <div class="btn-row"><RefreshIndex {reload} /></div>
    {#if index.semanticSearch?.reason}<TechnicalDetails text={index.semanticSearch.reason} />{/if}
  </Notice>{/if}

<form bind:this={form} novalidate onsubmit={save}>
  <div class="settings-fields">
    <label class="check-label"><input type="checkbox" bind:checked={on} disabled={busy} /> Use semantic search</label>
    {#if on}
      <div class="field">
        <label class="field-label" for="embedding-source">Where the model runs</label>
        <select
          id="embedding-source"
          bind:value={draft.source}
          disabled={busy}
          aria-invalid={submitted && errors.source ? "true" : undefined}
          aria-describedby={submitted && errors.source ? "embedding-source-error" : undefined}
        >
          {#each sources as [value, label]}<option {value} disabled={disabled(value)}
              >{label}{value === "local" && !config.localEmbeddings ? " (not available on this computer)" : ""}</option
            >{/each}
        </select>
        {#if submitted && errors.source}<p class="field-error" id="embedding-source-error">{errors.source}</p>{/if}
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
              {keyStatus(original, config.embeddingKeyEndpoint, draft, base)} Enter a variable such as $EMBEDDING_API_KEY,
              or paste a key: akm keeps it in credentials.json. Empty changes nothing.
            </p>
          </div>{/if}
      {/if}
      {#if reembeds(draft, base)}<p class="notice" role="status">The index needs a refresh after this change.</p>{/if}
    {/if}
  </div>
  {#if failure}<ErrorBlock title="The change was not saved" error={failure} />{/if}
  <div class="settings-footer">
    <span class="muted small">{changes ? plural(changes, "unsaved change") : ""}</span>
    <div class="btn-row">
      {#if changes}<button class="btn-secondary" type="button" onclick={reset}>Reset changes</button>{/if}
      <button aria-disabled={busy || !changes}>{busy ? "Saving…" : "Save changes"}</button>
    </div>
  </div>
</form>

<style>
  form {
    margin-block-start: var(--space-4);
  }
</style>
