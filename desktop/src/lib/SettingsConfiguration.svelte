<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { apiPost, appHref } from "./client";
  import EmbeddingSettings from "./EmbeddingSettings.svelte";
  import { plural } from "./format";
  import { explain } from "./messages";
  import { navigate, stillHere } from "./navigation";
  import SettingsFieldControl from "./SettingsField.svelte";
  import {
    configurationChanges,
    configurationGroups,
    fieldValue,
    provenance,
    SEMANTIC_SEARCH,
    type SettingsBundleResponse,
    type SettingsConfig,
    type SettingsGroup,
  } from "./settings-presenter";
  import { showToast } from "./state/toasts.svelte";
  import { focusAfterSave } from "./ui/focus";
  import { workspace } from "./state/workspace.svelte";
  import Beside from "./ui/Beside.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
  import FormFooter from "./ui/FormFooter.svelte";

  let {
    config,
    listing,
    query,
    reload,
    saved,
  }: {
    config: SettingsConfig;
    listing: SettingsBundleResponse;
    query: URLSearchParams;
    reload: () => Promise<void>;
    saved: (now: SettingsConfig) => Promise<void>;
  } = $props();
  const ADVANCED = "advanced-settings";
  let /** The section being saved; empty while none is. */
    saving = $state(""),
    /** Values typed and not saved, by key. */
    edits = $state<Record<string, string>>({}),
    semanticChanges = $state(0),
    failure = $state<{ at: string; error: unknown } | null>(null),
    key = $state(""),
    value = $state(""),
    unset = $state(false),
    form = $state<HTMLFormElement>(),
    asked = $state(false),
    advanced = $state<HTMLFormElement>(),
    words = $state("");

  const busy = $derived(saving !== "");

  const valueText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
  const listed = $derived(
    config.entries.filter((entry) =>
      `${entry.path} ${valueText(entry.value)}`.toLowerCase().includes(words.trim().toLowerCase()),
    ),
  );

  const groups = $derived(configurationGroups(config, listing));
  const sections = $derived([
    ...groups.map(({ id, title }) => ({ id, title })),
    { id: ADVANCED, title: "All settings" },
  ]);
  const selected = $derived(sections.find((section) => section.id === query.get("section"))?.id ?? "library-settings");
  const group = $derived(groups.find((entry) => entry.id === selected));
  /** The saved values as the form shows them. What is typed is kept apart, so saving one group leaves the others alone. */
  const initial = $derived(
    Object.fromEntries(groups.flatMap((entry) => entry.fields.map((field) => [field.key, fieldValue(config, field)]))),
  );
  const changesOf = (entry: SettingsGroup) => configurationChanges(entry.fields, initial, { ...initial, ...edits });
  const editCount = (entry: SettingsGroup | undefined) => {
    if (!entry) return 0;
    const changes = changesOf(entry);
    return Object.keys(changes.set).length + changes.unset.length;
  };
  const refused = $derived(failure?.at === selected ? explain(failure.error) : null);
  /** The setting whose value akm refused, when it is on this page: the reason stands at the field. */
  const refusedField = $derived(group?.fields.find((field) => field.key === refused?.about)?.key);
  const sourceMap = $derived(new Map(config.entries.map((entry) => [entry.path, entry.source])));
  const typedInAdvanced = $derived(key.trim() !== "" || value !== "" || unset);
  /** The number of unsaved changes in a section of the list. What is being saved is not one: a refusal brings it back. */
  const unsaved = $derived(
    Object.fromEntries(
      sections.map(({ id }) => [
        id,
        id === saving
          ? 0
          : id === SEMANTIC_SEARCH
            ? semanticChanges
            : id === ADVANCED
              ? Number(typedInAdvanced)
              : editCount(groups.find((entry) => entry.id === id)),
      ]),
    ),
  );
  $effect(() => {
    workspace.guard.configuration = Object.values(unsaved).some(Boolean);
  });
  onDestroy(() => {
    workspace.guard.configuration = false;
  });

  // The section the address names is opened, with the keyboard on its heading.
  $effect(() => {
    const id = query.get("section");
    if (id) void tick().then(() => document.getElementById(id)?.focus({ preventScroll: true }));
  });

  async function save(change: { set?: Record<string, string>; unset?: string[] }) {
    if (busy) return false;
    const [here, at] = [stillHere(), selected];
    saving = at;
    failure = null;
    try {
      const result = await apiPost("/config/set", change);
      await saved(result.config);
      const written = [...Object.keys(change.set ?? {}), ...(change.unset ?? [])];
      edits = Object.fromEntries(
        Object.entries(edits).filter(([name]) => !written.some((path) => name === path || name.startsWith(`${path}.`))),
      );
      showToast({ title: result.saved === false ? "No setting needed to change" : "Settings saved" });
      return true;
    } catch (error) {
      if (!here()) showToast({ kind: "error", title: "Settings not saved", detail: explain(error).message });
      failure = { at, error };
      if (refusedField) void tick().then(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return false;
    } finally {
      saving = "";
      void focusAfterSave(() => document.getElementById(selected));
    }
  }
  async function saveAdvanced() {
    asked = true;
    if (!key.trim() || (!unset && !value.trim())) {
      await tick();
      advanced?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    if (await save(unset ? { unset: [key.trim()] } : { set: { [key.trim()]: value } })) {
      key = value = "";
      unset = asked = false;
    }
  }
  const reset = (entry: SettingsGroup) =>
    (edits = Object.fromEntries(
      Object.entries(edits).filter(([name]) => !entry.fields.some((field) => field.key === name)),
    ));
</script>

<Beside
  label="Configuration sections"
  roomy={selected === ADVANCED}
  items={sections.map((section) => ({
    href: appHref(`/settings/config?section=${section.id}`),
    title: section.title,
    current: selected === section.id,
    mark: unsaved[section.id] ? plural(unsaved[section.id], "unsaved change") : undefined,
  }))}
>
  <label class="field section-select"
    ><span class="field-label">Section</span><select
      value={selected}
      onchange={(event) => navigate(`/settings/config?section=${event.currentTarget.value}`)}
      >{#each sections as section (section.id)}<option value={section.id}
          >{section.title}{unsaved[section.id] ? " (unsaved)" : ""}</option
        >{/each}</select
    ></label
  >
  <div class="content">
    {#if group && selected !== SEMANTIC_SEARCH}
      {const count = $derived(editCount(group))}
      <section aria-labelledby={group.id}>
        <h2 id={group.id} tabindex="-1">{group.title}</h2>
        {#if group.description}<p class="muted">{group.description}</p>{/if}
        <form
          bind:this={form}
          novalidate
          onsubmit={(event) => {
            event.preventDefault();
            if (count) void save(changesOf(group));
          }}
        >
          <div class="settings-fields">
            {#each group.fields as field (field.key)}<SettingsFieldControl
                {field}
                bind:value={
                  () => edits[field.key] ?? initial[field.key] ?? "",
                  (next) => {
                    edits = { ...edits, [field.key]: next };
                    if (refusedField === field.key) failure = null;
                  }
                }
                source={sourceMap.get(field.key)}
                error={refusedField === field.key
                  ? refused?.message
                  : edits[field.key] === undefined
                    ? field.problem
                    : ""}
                disabled={busy}
              />{/each}
          </div>
          {#if failure?.at === selected && !refusedField}<ErrorBlock
              title="The change was not saved"
              error={failure.error}
            />{/if}
          <FormFooter save="Save changes" changes={count} {busy} discard={() => reset(group)} />
        </form>
      </section>
    {/if}
    <!-- Kept while another section is open, so what was typed is still there. -->
    <section aria-labelledby={SEMANTIC_SEARCH} hidden={selected !== SEMANTIC_SEARCH}>
      <h2 id={SEMANTIC_SEARCH} tabindex="-1">Semantic search</h2>
      <p class="muted">Finds assets by meaning as well as by words.</p>
      <EmbeddingSettings {config} index={listing.index} {reload} {saved} bind:unsaved={semanticChanges} />
    </section>
    {#if selected === ADVANCED}
      <section aria-labelledby={ADVANCED}>
        <h2 id={ADVANCED} tabindex="-1">All settings</h2>
        <p class="muted">
          {config.exists ? "Saved in" : "Saving creates"} <span class="mono wrap">{config.path}</span>
        </p>
        <form
          bind:this={advanced}
          novalidate
          onsubmit={(event) => {
            event.preventDefault();
            void saveAdvanced();
          }}
        >
          <div class="settings-fields one">
            <Field label="Key" error={asked && !key.trim() ? "Enter a key." : ""}>
              {#snippet children(field)}<input
                  {...field}
                  class="mono"
                  bind:value={key}
                  disabled={busy}
                  required
                  list="config-keys"
                  placeholder="improve.enabled"
                  autocomplete="off"
                  spellcheck="false"
                /><datalist id="config-keys"
                  >{#each config.entries as entry}<option value={entry.path}></option>{/each}</datalist
                >{/snippet}
            </Field>
            <Field
              label="Value"
              hint="Text, a number, true or false. A list or an object is written as JSON."
              error={asked && !unset && !value.trim() ? "Enter a value." : ""}
            >
              {#snippet children(field)}<input
                  {...field}
                  class="mono"
                  bind:value
                  disabled={busy || unset}
                  autocomplete="off"
                  spellcheck="false"
                />{/snippet}
            </Field>
            <label class="check-label"
              ><input type="checkbox" bind:checked={unset} disabled={busy} /> Remove the saved value instead</label
            >
          </div>
          {#if failure?.at === selected}<ErrorBlock title="The change was not saved" error={failure.error} />{/if}
          <div class="settings-footer">
            <div class="btn-row">
              <button aria-disabled={busy}>{busy ? "Saving…" : "Save setting"}</button>
            </div>
          </div>
        </form>
        <div class="section-head all">
          <h3>{plural(config.entries.length, "setting")} in use</h3>
          <input
            type="search"
            aria-label="Filter the settings"
            placeholder="Filter by key or value"
            bind:value={words}
          />
        </div>
        <div class="table-wrap">
          <table>
            <caption>All settings in use</caption>
            <thead><tr><th>Key</th><th>Value</th><th>Set by</th></tr></thead>
            <tbody>
              {#each listed as entry (entry.path)}<tr>
                  <!-- A long key wraps after a dot. -->
                  <th scope="row" class="mono"
                    >{#each entry.path.split(".") as part, position}{#if position}.<wbr />{/if}{part}{/each}</th
                  >
                  <td class="mono wrap">{valueText(entry.value)}</td>
                  <td class="muted set-by" title={provenance(entry.source)}
                    >{provenance(entry.source).replace(/\S*[\\/]/, "")}</td
                  >
                </tr>{:else}<tr><td colspan="3" class="muted">No setting matches “{words.trim()}”.</td></tr>{/each}
            </tbody>
          </table>
        </div>
        {#if config.env.length}
          <h3 class="env">Set by environment variables</h3>
          <div class="table-wrap">
            <table>
              <caption>Set by environment variables</caption>
              <thead><tr><th>Name</th><th>Value</th></tr></thead>
              <tbody>
                {#each config.env as entry}<tr>
                    <th scope="row" class="mono wrap">{entry.name}</th>
                    <td class="mono wrap">{entry.value}</td>
                  </tr>{/each}
              </tbody>
            </table>
          </div>{/if}
      </section>
    {/if}
  </div>
</Beside>

<style>
  .content {
    min-inline-size: 0;
  }
  section {
    margin: 0;
  }
  section[hidden] {
    display: none;
  }
  h2 {
    min-block-size: var(--control-height);
    margin: 0;
    line-height: var(--control-height);
  }
  h2 + p {
    margin: 0;
  }
  form {
    margin-block-start: var(--space-4);
  }
  .section-select {
    margin-block-end: var(--space-5);
  }
  /* The list stands beside it. */
  @container page (width >= 60rem) {
    .section-select {
      display: none;
    }
  }
  /* A key and its value stand side by side, and what goes with both under them. */
  @container page (width >= 48rem) {
    .set-by {
      white-space: nowrap;
    }
    .one {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      align-items: start;
    }
  }
  .all,
  .env {
    margin-block-start: var(--space-7);
  }
  h3 {
    margin-block-end: 0;
  }
</style>
