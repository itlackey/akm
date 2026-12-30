<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { stillHere } from "./navigation";
  import { explain } from "./messages";
  import { tick, untrack } from "svelte";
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
  import RefreshIndex from "./RefreshIndex.svelte";
  import {
    SEMANTIC_SEARCH,
    semanticState,
    type SettingsBundleResponse,
    type SettingsConfig,
  } from "./settings-presenter";
  import { showToast } from "./state/toasts.svelte";
  import { focusAfterSave } from "./ui/focus";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
  import FormFooter from "./ui/FormFooter.svelte";
  import Notice from "./ui/Notice.svelte";

  let {
    config,
    index,
    reload,
    saved,
    unsaved = $bindable(0),
  }: {
    config: SettingsConfig;
    index: SettingsBundleResponse["index"];
    reload: () => Promise<void>;
    saved: (now: SettingsConfig) => Promise<void>;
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
    started = "";
  // The form starts from what is saved, and again when that changed, unless something typed in it is not saved.
  $effect.pre(() => {
    const typed = started && untrack(() => JSON.stringify([draft, on])) !== started;
    if (JSON.stringify([base, wasOn]) !== started && !typed) untrack(reset);
  });
  function reset() {
    draft = { ...base };
    on = wasOn;
    started = JSON.stringify([base, wasOn]);
    submitted = false;
  }
  const errors = $derived<Record<string, string>>(
    on ? embeddingErrors(draft, { hasConnection, localEmbeddings: config.localEmbeddings }) : {},
  );
  const shown = (key: string) => (submitted ? errors[key] : undefined);
  // Off, the model is not asked for, so what was typed about it does not count.
  const modelChanges = $derived(on ? embeddingChanges(draft, base) : 0);
  const changes = $derived(modelChanges + Number(on !== wasOn));
  $effect(() => {
    unsaved = busy ? 0 : changes;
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
    const here = stillHere();
    busy = true;
    failure = null;
    try {
      // akm's setup saves a model and turns semantic search on with it; the switch alone is one setting.
      const result = modelChanges
        ? await apiPost("/config/embedding", embeddingAnswer(draft))
        : await apiPost("/config/set", { set: { semanticSearchMode: on ? "auto" : "off" } });
      await saved(result.config);
      // A key that was typed is saved, not kept in the form.
      reset();
      showToast({ title: "Settings saved" });
    } catch (cause) {
      if (here()) failure = cause;
      else showToast({ kind: "error", title: "Settings not saved", detail: explain(cause).message });
    } finally {
      busy = false;
    }
    await focusAfterSave(() => document.getElementById(SEMANTIC_SEARCH));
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
    {#if index.semanticSearch?.reason}<pre class="original">{index.semanticSearch.reason}</pre>{/if}
  </Notice>{/if}

<form bind:this={form} novalidate onsubmit={save}>
  <div class="settings-fields">
    <label class="check-label"><input type="checkbox" bind:checked={on} disabled={busy} /> Use semantic search</label>
    {#if on}
      <Field id="embedding-source" label="Where the model runs" error={shown("source")}>
        {#snippet children(field)}<select {...field} bind:value={draft.source} disabled={busy}>
            {#each sources as [value, label]}<option {value} disabled={disabled(value)}
                >{label}{value === "local" && !config.localEmbeddings
                  ? " (not available on this computer)"
                  : ""}</option
              >{/each}
          </select>{/snippet}
      </Field>
      {#if draft.source !== "local"}
        {#if draft.source === "endpoint"}<Field
            id="embedding-endpoint"
            label="Endpoint"
            hint="The base URL of an OpenAI-compatible server, ending in /v1."
            error={shown("endpoint")}
          >
            {#snippet children(field)}<input
                {...field}
                type="url"
                bind:value={draft.endpoint}
                disabled={busy}
                autocomplete="off"
                spellcheck="false"
              />{/snippet}
          </Field>{/if}
        <Field
          id="embedding-model"
          label="Model"
          hint={draft.source === "connection"
            ? `The name the connection ${config.defaultConnection ? `“${config.defaultConnection}” ` : ""}uses for the model.`
            : ""}
          error={shown("model")}
        >
          {#snippet children(field)}<input
              {...field}
              bind:value={draft.model}
              disabled={busy}
              autocomplete="off"
              spellcheck="false"
            />{/snippet}
        </Field>
        {#if draft.source === "endpoint"}<Field
            id="embedding-key"
            label="API key"
            hint={`${keyStatus(original, config.embeddingKeyEndpoint, draft, base)} Enter a variable such as $EMBEDDING_API_KEY, or paste a key: akm keeps it in credentials.json. Empty changes nothing.`}
          >
            {#snippet children(field)}<input
                {...field}
                class="mono"
                type="password"
                bind:value={draft.apiKey}
                disabled={busy}
                placeholder="$EMBEDDING_API_KEY or the key"
                autocomplete="off"
                spellcheck="false"
              />{/snippet}
          </Field>{/if}
      {/if}
      {#if reembeds(draft, base)}<p class="notice" role="status">The index needs a refresh after this change.</p>{/if}
    {/if}
  </div>
  {#if failure}<ErrorBlock title="The change was not saved" error={failure} />{/if}
  <FormFooter save="Save changes" {changes} {busy} discard={reset} />
</form>

<style>
  form {
    margin-block-start: var(--space-4);
  }
</style>
