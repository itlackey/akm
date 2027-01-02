<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import type { Setting } from "./all-settings-model";
  import AllSettings from "./AllSettings.svelte";
  import type { Answer } from "./answers.svelte";
  import { apiPost, appHref } from "./client";
  import EmbeddingSettings from "./EmbeddingSettings.svelte";
  import { plural } from "./format";
  import { explain } from "./messages";
  import { navigate, stillHere } from "./navigation";
  import type { RuleChoices } from "./projects-model";
  import SettingsFieldControl from "./SettingsField.svelte";
  import {
    ALL_SETTINGS,
    configurationChanges,
    configurationGroups,
    fieldValue,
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
  import FormFooter from "./ui/FormFooter.svelte";

  let {
    config,
    listing,
    query,
    settings,
    rules,
    reload,
    saved,
  }: {
    config: SettingsConfig;
    listing: SettingsBundleResponse;
    query: URLSearchParams;
    /** What All settings shows: there while that section is open. */
    settings?: Answer<Setting[]>;
    rules?: Answer<RuleChoices>;
    reload: () => Promise<void>;
    saved: (now: SettingsConfig) => Promise<void>;
  } = $props();
  let /** The section being saved; empty while none is. */
    saving = $state(""),
    /** Values typed and not saved, by key. */
    edits = $state<Record<string, string>>({}),
    semanticChanges = $state(0),
    failure = $state<{ at: string; error: unknown } | null>(null),
    /** What was typed in All settings and not saved. */
    drafts = $state<Record<string, string>>({}),
    form = $state<HTMLFormElement>();

  const busy = $derived(saving !== "");

  const groups = $derived(configurationGroups(config, listing));
  const sections = $derived([
    ...groups.map(({ id, title }) => ({ id, title })),
    { id: ALL_SETTINGS, title: "All settings" },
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
  const refusedDraft = $derived(
    selected === ALL_SETTINGS && refused?.about && refused.about in drafts ? refused.about : "",
  );
  /** The number of unsaved changes in a section of the list. What is being saved is not one: a refusal brings it back. */
  const unsaved = $derived(
    Object.fromEntries(
      sections.map(({ id }) => [
        id,
        id === saving
          ? 0
          : id === SEMANTIC_SEARCH
            ? semanticChanges
            : id === ALL_SETTINGS
              ? Object.keys(drafts).length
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
      if (at === ALL_SETTINGS)
        drafts = Object.fromEntries(Object.entries(drafts).filter(([name]) => !written.includes(name)));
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
  const reset = (entry: SettingsGroup) =>
    (edits = Object.fromEntries(
      Object.entries(edits).filter(([name]) => !entry.fields.some((field) => field.key === name)),
    ));
</script>

<Beside
  label="Configuration sections"
  roomy={selected === ALL_SETTINGS}
  items={sections.map((section) => ({
    href: appHref(`/settings/config?section=${section.id}`),
    title: section.title,
    current: selected === section.id,
    mark: unsaved[section.id] ? plural(unsaved[section.id], "unsaved change") : undefined,
  }))}
>
  <label class="field section-select">
    <span class="field-label">Section</span><select
      value={selected}
      onchange={(event) => navigate(`/settings/config?section=${event.currentTarget.value}`)}
    >
      {#each sections as section (section.id)}<option value={section.id}>
          {section.title}{unsaved[section.id] ? " (unsaved)" : ""}
        </option>{/each}
    </select>
  </label>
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
    {#if selected === ALL_SETTINGS && settings && rules}
      <section aria-labelledby={ALL_SETTINGS}>
        <AllSettings
          id={ALL_SETTINGS}
          {config}
          {listing}
          {settings}
          {rules}
          {query}
          bind:drafts={
            () => drafts,
            (next) => {
              drafts = next;
              if (failure?.at === ALL_SETTINGS) failure = null;
            }
          }
          failure={failure?.at === ALL_SETTINGS ? failure.error : null}
          refused={refusedDraft ? { key: refusedDraft, message: refused?.message ?? "" } : null}
          {busy}
          {save}
        />
        {#if config.env.length && !query.has("add") && !query.has("key")}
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
  .env {
    margin-block-start: var(--space-7);
  }
  h3 {
    margin-block-end: 0;
  }
</style>
