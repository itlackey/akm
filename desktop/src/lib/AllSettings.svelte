<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // What the config holds, each setting drawn by what akm says it takes, and a list of the others to add one from.
  import { tick } from "svelte";
  import type { Answer } from "./answers.svelte";
  import {
    draftChanges,
    type Drafts,
    fieldFor,
    heldSettings,
    listItems,
    NAMED,
    type Row,
    type Setting,
    settingId,
  } from "./all-settings-model";
  import { appHref } from "./client";
  import { plural } from "./format";
  import Icon from "./Icon.svelte";
  import { navigate } from "./navigation";
  import type { RuleChoices } from "./projects-model";
  import ProjectRules from "./ProjectRules.svelte";
  import SettingsFieldControl from "./SettingsField.svelte";
  import { fieldText, type SettingsBundleResponse, type SettingsConfig } from "./settings-presenter";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import FormFooter from "./ui/FormFooter.svelte";
  import Unread from "./ui/Unread.svelte";

  let {
    id,
    config,
    listing,
    settings,
    rules,
    adding,
    drafts = $bindable(),
    failure,
    refused,
    busy,
    save,
  }: {
    /** The section's address, and its heading's id. */
    id: string;
    config: SettingsConfig;
    listing: SettingsBundleResponse;
    settings: Answer<Setting[]>;
    rules: Answer<RuleChoices>;
    /** The list to add one from is open. */
    adding: boolean;
    /** What was typed and not saved, by key. */
    drafts: Drafts;
    failure: unknown;
    /** What akm said of the value it refused, when it is one of these. */
    refused: { key: string; message: string } | null;
    busy: boolean;
    save: (change: ReturnType<typeof draftChanges>) => Promise<boolean>;
  } = $props();

  const here = $derived(`/settings/config?section=${id}`);
  let words = $state(""),
    asked = $state(false);

  const known = $derived(new Map(settings.current?.map((setting) => [setting.key, setting])));
  const held = $derived(heldSettings(config, known));
  const saved = $derived(new Map(held.map((row) => [row.setting.key, row])));
  const added = $derived(
    Object.keys(drafts)
      .filter((key) => !saved.has(key))
      .map((key): Row => ({ setting: known.get(key) ?? { key, kind: "text" }, text: "", source: null, state: null })),
  );
  const names = $derived({
    bundle: listing.bundles.map((bundle) => bundle.name),
    connection: config.connections.map((connection) => connection.name),
    harness: config.harnesses.map((harness) => harness.name),
    rule: [],
  });
  const wanted = (...texts: Array<string | undefined>) =>
    texts.join(" ").toLowerCase().includes(words.trim().toLowerCase());
  const listed = $derived(
    [...added, ...held].filter(
      ({ setting, text }) => drafts[setting.key] !== null && wanted(setting.key, setting.description, text),
    ),
  );
  const top = (key: string) => key.split(".")[0] as string;
  const own = $derived(listed.filter(({ setting }) => !NAMED.includes(top(setting.key))));
  const groups = $derived(
    NAMED.map((name) => ({ name, rows: listed.filter(({ setting }) => top(setting.key) === name) })).filter(
      (group) => group.rows.length,
    ),
  );
  const offered = $derived(
    (settings.current ?? []).filter(
      ({ key, description }) => (saved.has(key) ? drafts[key] === null : !(key in drafts)) && wanted(key, description),
    ),
  );
  /** A whole key was typed that the list does not have: one under a name, or a plugin's. */
  const typed = $derived(/^\w[\w-]*(\.[\w-]+)+$/.test(words.trim()) && !known.has(words.trim()) ? words.trim() : "");

  const missing = $derived(
    Object.entries(drafts).flatMap(([key, text]) =>
      text !== null && !text.trim() && known.get(key)?.kind !== "list" ? [key] : [],
    ),
  );
  const errorOf = (key: string) =>
    refused?.key === key ? refused.message : asked && missing.includes(key) ? "Enter a value." : "";

  const without = (key: string) => Object.fromEntries(Object.entries(drafts).filter(([other]) => other !== key));
  /** What is typed is a change only while it differs from what is saved. */
  const type = (key: string, text: string) =>
    (drafts = saved.get(key)?.text === text ? without(key) : { ...drafts, [key]: text });
  function remove(key: string) {
    drafts = saved.has(key) ? { ...drafts, [key]: null } : without(key);
    void tick().then(() => document.getElementById(id)?.focus());
  }
  async function add(key: string) {
    words = "";
    type(key, saved.get(key)?.text ?? "");
    await navigate(here);
    await focusOn(key);
  }
  async function focusOn(key: string) {
    await tick();
    const row = document.getElementById(`row-${settingId(key)}`);
    row?.closest("details")?.setAttribute("open", "");
    row?.querySelector<HTMLElement>("input, select, textarea")?.focus();
  }
  async function submit() {
    asked = true;
    if (missing[0]) return focusOn(missing[0]);
    if (await save(draftChanges(drafts, known))) {
      asked = false;
      await Promise.all([settings.refresh(), rules.refresh()]);
    } else if (refused) await focusOn(refused.key);
  }
</script>

{#snippet row(item: Row)}
  {const { setting, text, source } = $derived(item)}
  {const key = $derived(setting.key)}
  {const field = $derived(fieldFor(item, drafts[key] ?? text, names))}
  {const fixed = $derived(item.state === "fixed")}
  <li id="row-{settingId(key)}">
    {#if setting.names === "rule"}<ProjectRules
        legend={key}
        hint={[setting.description, (drafts[key] ?? text) ? "" : "None is chosen, so no rules load."].join(" ")}
        bind:rules={() => listItems(drafts[key] ?? text), (next) => type(key, fieldText(next, "list"))}
        offered={rules}
        project="none"
        name=""
        {busy}
      />{:else}<SettingsFieldControl
        {field}
        bind:value={() => drafts[key] ?? text, (next) => type(key, next)}
        {source}
        error={errorOf(key) || field.problem}
        disabled={busy || fixed}
      />{/if}
    {#if !fixed && !source?.startsWith("extends:")}<button
        type="button"
        class="btn-quiet icon-button"
        disabled={busy}
        aria-label={`Remove ${key}`}
        title={`Remove ${key}`}
        onclick={() => remove(key)}><Icon name="close" /></button
      >{/if}
  </li>
{/snippet}

{#if adding}
  <div class="section-head">
    <h2 {id} tabindex="-1">Add a setting</h2>
    <a href={appHref(here)}>Cancel</a>
  </div>
  <input type="search" aria-label="Find a setting to add" placeholder="Find a setting to add" bind:value={words} />
  {#if !settings.current}<Unread answer={settings} title="The settings could not load" label="Loading the settings…" />
  {:else}
    <ul class="row-list offer">
      {#if typed}<li>
          <button type="button" class="btn-link" onclick={() => add(typed)}>{typed}</button>
        </li>{/if}
      {#each offered as setting (setting.key)}<li>
          <button type="button" class="btn-link" onclick={() => add(setting.key)}>{setting.key}</button>
          <span class="row-more">{setting.description}</span>
        </li>{/each}
    </ul>
    {#if !typed && !offered.length}<p class="muted">No setting matches “{words.trim()}”.</p>{/if}
  {/if}
{:else}
  <div class="section-head">
    <h2 {id} tabindex="-1">All settings</h2>
    <a class="btn btn-secondary" href={appHref(`${here}&add`)}><Icon name="plus" /> Add a setting</a>
  </div>
  <p class="muted">
    {config.exists ? "What is set in" : "Saving creates"} <span class="mono wrap">{config.path}</span>
  </p>
  {#if !settings.current}<Unread answer={settings} title="The settings could not load" label="Loading the settings…" />
  {:else}
    <input type="search" aria-label="Filter the settings" placeholder="Filter by key or value" bind:value={words} />
    <form
      novalidate
      onsubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <ul class="row-list">
        {#each own as item (item.setting.key)}{@render row(item)}{/each}
      </ul>
      {#each groups as group (group.name)}<details open={words.trim() !== ""}>
          <summary>{group.name} <span class="muted">({plural(group.rows.length, "setting")})</span></summary>
          <ul class="row-list">
            {#each group.rows as item (item.setting.key)}{@render row(item)}{/each}
          </ul>
        </details>{/each}
      {#if !listed.length}<p class="muted">
          {words.trim() ? `No setting matches “${words.trim()}”.` : "Nothing is set. akm uses its defaults."}
        </p>{/if}
      {#if failure && !refused}<ErrorBlock title="The change was not saved" error={failure} />{/if}
      <FormFooter
        save="Save changes"
        changes={Object.keys(drafts).length}
        {busy}
        discard={() => {
          drafts = {};
          asked = false;
        }}
      />
    </form>
  {/if}
{/if}

<style>
  h2 {
    min-block-size: var(--control-height);
    line-height: var(--control-height);
  }
  p {
    margin-block-start: 0;
  }
  input[type="search"] {
    inline-size: 100%;
  }
  form {
    margin-block-start: var(--space-4);
  }
  form .row-list > li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: var(--space-3);
    align-items: start;
    padding-block: var(--space-3);
  }
  .offer {
    margin-block-start: var(--space-4);
  }
  .offer button {
    overflow-wrap: anywhere;
    text-align: start;
  }
  summary {
    padding-block: var(--space-3);
  }
</style>
