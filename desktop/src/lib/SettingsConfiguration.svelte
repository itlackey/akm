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
  import { navigate } from "./navigation";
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
  import { workspace } from "./state/workspace.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";

  let {
    config,
    listing,
    query,
    reload,
  }: {
    config: SettingsConfig;
    listing: SettingsBundleResponse;
    query: URLSearchParams;
    reload: () => Promise<void>;
  } = $props();
  const ADVANCED = "advanced-settings";
  let busy = $state(false),
    /** Values typed and not saved, by key. */
    edits = $state<Record<string, string>>({}),
    semanticChanges = $state(0),
    failure = $state<{ at: string; error: unknown } | null>(null),
    key = $state(""),
    value = $state(""),
    unset = $state(false),
    form = $state<HTMLFormElement>(),
    asked = $state(false),
    advanced = $state<HTMLFormElement>();

  const groups = $derived(configurationGroups(config, listing));
  const sections = $derived([...groups.map(({ id, title }) => ({ id, title })), { id: ADVANCED, title: "Advanced" }]);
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
  /** The number of unsaved changes in a section of the list. */
  const unsaved = $derived(
    Object.fromEntries(
      sections.map(({ id }) => [
        id,
        id === SEMANTIC_SEARCH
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
    busy = true;
    failure = null;
    try {
      const result = await apiPost("/config/set", change);
      await reload();
      const written = [...Object.keys(change.set ?? {}), ...(change.unset ?? [])];
      edits = Object.fromEntries(
        Object.entries(edits).filter(([name]) => !written.some((path) => name === path || name.startsWith(`${path}.`))),
      );
      showToast({ title: result.saved === false ? "No setting needed to change" : "Settings saved" });
      return true;
    } catch (error) {
      failure = { at: selected, error };
      if (refusedField) void tick().then(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return false;
    } finally {
      busy = false;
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

<div class="configuration">
  <div class="configuration-navigation">
    <nav aria-label="Configuration sections">
      {#each sections as section (section.id)}
        {@const count = unsaved[section.id]}
        <a
          href={appHref(`/settings/config?section=${section.id}`)}
          aria-current={selected === section.id ? "page" : undefined}
          >{section.title}{#if count}<span class="dot" aria-hidden="true"></span><span class="sr-only"
              >{plural(count, "unsaved change")}</span
            >{/if}</a
        >{/each}
    </nav>
    <label class="field section-select"
      ><span class="field-label">Section</span><select
        value={selected}
        onchange={(event) => navigate(`/settings/config?section=${event.currentTarget.value}`)}
        >{#each sections as section (section.id)}<option value={section.id}
            >{section.title}{unsaved[section.id] ? " (unsaved)" : ""}</option
          >{/each}</select
      ></label
    >
  </div>

  <div class="content">
    {#if group && selected !== SEMANTIC_SEARCH}
      {@const count = editCount(group)}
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
          <div class="settings-footer">
            <span class="muted small">{count ? plural(count, "unsaved change") : ""}</span>
            <div class="btn-row">
              {#if count}<button class="btn-secondary" type="button" onclick={() => reset(group)}>Reset changes</button
                >{/if}
              <button aria-disabled={busy || !count}>{busy ? "Saving…" : "Save changes"}</button>
            </div>
          </div>
        </form>
      </section>
    {/if}
    <!-- Kept while another section is open, so what was typed is still there. -->
    <section aria-labelledby={SEMANTIC_SEARCH} hidden={selected !== SEMANTIC_SEARCH}>
      <h2 id={SEMANTIC_SEARCH} tabindex="-1">Semantic search</h2>
      <p class="muted">Finds assets by meaning as well as by words.</p>
      <EmbeddingSettings {config} index={listing.index} {reload} bind:unsaved={semanticChanges} />
    </section>
    {#if selected === ADVANCED}
      <section aria-labelledby={ADVANCED}>
        <h2 id={ADVANCED} tabindex="-1">Advanced</h2>
        <p class="muted">Change one setting by its key. akm checks the value before it saves it.</p>
        <form
          bind:this={advanced}
          novalidate
          onsubmit={(event) => {
            event.preventDefault();
            void saveAdvanced();
          }}
        >
          <div class="settings-fields">
            <Field label="Key" error={asked && !key.trim() ? "Enter a key." : ""}>
              {#snippet children(field)}<input
                  {...field}
                  class="mono"
                  bind:value={key}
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
                  disabled={unset}
                  autocomplete="off"
                  spellcheck="false"
                />{/snippet}
            </Field>
            <label class="check-label"
              ><input type="checkbox" bind:checked={unset} /> Remove the saved value instead</label
            >
          </div>
          {#if failure?.at === selected}<ErrorBlock title="The change was not saved" error={failure.error} />{/if}
          <div class="settings-footer">
            <div class="btn-row">
              <button aria-disabled={busy}>{busy ? "Saving…" : "Save setting"}</button>
            </div>
          </div>
        </form>
        <p class="muted path">
          {config.exists ? "Settings are saved in" : "Saving creates"} <span class="mono">{config.path}</span>.
        </p>
        <TechnicalDetails label="All current settings">
          <div class="table-wrap">
            <table>
              <caption>All current settings</caption>
              <thead><tr><th>Key</th><th>Value</th><th>Set by</th></tr></thead>
              <tbody>
                {#each config.entries as entry}<tr>
                    <!-- A long key wraps after a dot. -->
                    <th scope="row" class="mono"
                      >{#each entry.path.split(".") as part, position}{#if position}.<wbr />{/if}{part}{/each}</th
                    >
                    <td class="mono wrap"
                      >{typeof entry.value === "string" ? entry.value : JSON.stringify(entry.value)}</td
                    >
                    <td>{provenance(entry.source)}</td>
                  </tr>{/each}
              </tbody>
            </table>
          </div>
        </TechnicalDetails>
        {#if config.env.length}<TechnicalDetails label="Set by environment variables">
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
            </div>
          </TechnicalDetails>{/if}
      </section>
    {/if}
  </div>
</div>

<style>
  .configuration {
    display: grid;
    grid-template-columns: 12rem minmax(0, 1fr);
    gap: var(--space-4) var(--space-7);
    align-items: start;
  }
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
  nav {
    position: sticky;
    inset-block-start: calc(var(--top-inset) + var(--space-5));
    display: grid;
    gap: var(--space-1);
  }
  nav a {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-block-size: var(--control-height);
    padding-inline: var(--space-3);
    border-radius: var(--radius-small);
    color: var(--muted);
    font-weight: var(--weight-medium);
    text-decoration: none;
  }
  nav a:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  nav a[aria-current="page"] {
    background: var(--accent-bg);
    color: var(--link);
  }
  .dot {
    inline-size: 0.5rem;
    block-size: 0.5rem;
    border-radius: 50%;
    background: var(--accent);
  }
  .section-select {
    display: none;
  }
  .path {
    margin-block: var(--space-6) var(--space-4);
    overflow-wrap: anywhere;
  }
  @media (width < 48rem) {
    .configuration {
      grid-template-columns: minmax(0, 1fr);
    }
    nav {
      display: none;
    }
    .section-select {
      display: flex;
    }
  }
</style>
