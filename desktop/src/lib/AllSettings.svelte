<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // What the config sets, a line each; one of them open, with the control akm says it takes; and a list of the rest.
  import { draftChange, fieldFor, heldSettings, listItems, type Row, type Setting, textOf } from "./all-settings-model";
  import type { Answer } from "./answers.svelte";
  import { appHref } from "./client";
  import Icon from "./Icon.svelte";
  import { navigate } from "./navigation";
  import type { RuleChoices } from "./projects-model";
  import ProjectRules from "./ProjectRules.svelte";
  import SettingsFieldControl from "./SettingsField.svelte";
  import { type SettingsBundleResponse, type SettingsConfig } from "./settings-presenter";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import FormFooter from "./ui/FormFooter.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { rowLinks } from "./ui/row-links";
  import Unread from "./ui/Unread.svelte";

  let {
    id,
    config,
    listing,
    settings,
    rules,
    query,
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
    /** `key`: the setting that is open. `add`: the list to add one from. */
    query: URLSearchParams;
    /** What was typed and not saved, by key. */
    drafts: Record<string, string>;
    failure: unknown;
    /** What akm said of the value it refused, when it is one of these. */
    refused: { key: string; message: string } | null;
    busy: boolean;
    save: (change: { set?: Record<string, string>; unset?: string[] }) => Promise<boolean>;
  } = $props();

  const here = $derived(`/settings/config?section=${id}`);
  const hrefOf = (key: string) => appHref(`${here}&key=${encodeURIComponent(key)}`);
  const open = $derived(query.get("key") ?? "");
  let /** What the list is filtered by, and what is looked for to add. */
    words = $state(""),
    find = $state(""),
    removing = $state(false),
    /** The setting that was sent without a value. */
    empty = $state("");

  const known = $derived(new Map(settings.current?.map((setting) => [setting.key, setting])));
  const held = $derived(heldSettings(config, known));
  const names = $derived({
    bundle: listing.bundles.map((bundle) => bundle.name),
    connection: config.connections.map((connection) => connection.name),
    harness: config.harnesses.map((harness) => harness.name),
    rule: [],
  });
  const has = (looked: string, ...texts: Array<string | undefined>) =>
    texts.join(" ").toLowerCase().includes(looked.trim().toLowerCase());
  const blank = (key: string): Row => ({
    setting: known.get(key) ?? { key, kind: "text" },
    text: "",
    source: null,
    state: null,
  });
  const added = $derived(
    Object.keys(drafts)
      .filter((key) => !held.some((row) => row.setting.key === key))
      .map(blank),
  );
  const listed = $derived(
    [...added, ...held].filter(({ setting, text }) => has(words, setting.key, setting.description, text)),
  );
  const offered = $derived(
    (settings.current ?? []).filter(
      ({ key, description }) =>
        !held.some((row) => `${row.setting.key}.`.startsWith(`${key}.`)) && has(find, key, description),
    ),
  );
  /** A whole key was typed that the list does not have: one under a name, or a plugin's. */
  const typed = $derived(/^\w[\w-]*(\.[\w-]+)+$/.test(find.trim()) && !known.has(find.trim()) ? find.trim() : "");

  const saved = $derived(held.find((row) => row.setting.key === open));
  const row = $derived(saved ?? blank(open));
  const value = $derived(drafts[open] ?? row.text);
  const field = $derived(fieldFor(row, value, names));
  const fixed = $derived(row.state === "fixed");
  const without = (key: string) => Object.fromEntries(Object.entries(drafts).filter(([other]) => other !== key));
  /** What is typed is a change only while it differs from what is saved. */
  const type = (text: string) => (drafts = saved?.text === text ? without(open) : { ...drafts, [open]: text });
  const discard = () => (drafts = without(open));
  async function submit() {
    if (saved && !(open in drafts)) return;
    empty = value.trim() || row.setting.kind === "list" || row.setting.lines ? "" : open;
    const sent = !empty && (await save({ set: { [open]: draftChange(row.setting, value) } }));
    if (sent) {
      find = "";
      await reread();
    } else if (empty || refused) document.getElementById(`setting-${open.replace(/[^a-zA-Z0-9-]/g, "-")}`)?.focus();
  }
  const reread = () => Promise.all([settings.refresh(), rules.refresh()]);
</script>

{#if open}
  <p class="back"><a href={appHref(here)}>Back to all settings</a></p>
  <PageHeader level={2} {id} title={open}>
    {#snippet actions()}{#if saved && !fixed && !saved.source?.startsWith("extends:")}<button
          type="button"
          class="btn-quiet btn-delete"
          disabled={busy}
          onclick={() => (removing = true)}
        >
          <Icon name="trash" />Remove setting…
        </button>{/if}{/snippet}
  </PageHeader>
  {#if !settings.current}<Unread answer={settings} title="The setting could not load" label="Loading the setting…" />
  {:else}
    <form
      novalidate
      onsubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {#if row.setting.names === "rule"}<ProjectRules
          hint={[
            row.setting.description,
            value ? "" : saved ? "None is chosen, so no rules load." : "Added with none chosen, no rules load.",
          ].join(" ")}
          bind:rules={() => listItems(value), (next) => type(textOf(next, "list"))}
          offered={rules}
          project="none"
          name=""
          {busy}
        />{:else}<SettingsFieldControl
          {field}
          bind:value={() => value, type}
          source={row.source}
          error={refused?.key === open ? refused.message : empty === open && !value ? "Enter a value." : field.problem}
          disabled={busy || fixed}
        />{/if}
      {#if failure && !refused}<ErrorBlock title="The change was not saved" error={failure} />{/if}
      <FormFooter
        save={saved ? "Save changes" : "Add setting"}
        changes={open in drafts ? 1 : 0}
        {busy}
        cancelHref={saved ? undefined : appHref(here)}
        cancelled={discard}
        {discard}
      />
    </form>
  {/if}
  <ConfirmDialog
    bind:open={removing}
    title={`Remove “${open}”?`}
    confirm="Remove setting"
    danger
    onconfirm={async () => {
      if (!(await save({ unset: [open] }))) return;
      await navigate(here, true);
      await reread();
    }}
  >
    <p>It is taken out of config.json, and akm uses its default.</p>
  </ConfirmDialog>
{:else if query.has("add")}
  <div class="section-head">
    <h2 {id} tabindex="-1">Add a setting</h2>
    <a href={appHref(here)}>Cancel</a>
  </div>
  <input type="search" aria-label="Find a setting to add" placeholder="Find a setting to add" bind:value={find} />
  {#if !settings.current}<Unread answer={settings} title="The settings could not load" label="Loading the settings…" />
  {:else if !typed && !offered.length}<p class="muted none">No setting matches “{find.trim()}”.</p>
  {:else}<ul class="row-list offer" {@attach rowLinks}>
      {#if typed}<li><a href={hrefOf(typed)}>{typed}</a></li>{/if}
      {#each offered as setting (setting.key)}<li>
          <a href={hrefOf(setting.key)}>{setting.key}</a>
          <span class="row-more">{setting.description}</span>
        </li>{/each}
    </ul>{/if}
{:else}
  <div class="section-head">
    <h2 {id} tabindex="-1">All settings</h2>
    <a class="btn btn-secondary" href={appHref(`${here}&add`)}><Icon name="plus" /> Add a setting</a>
  </div>
  <p class="muted">Saved in <span class="mono wrap">{config.path}</span></p>
  {#if failure}<ErrorBlock title="The change was not saved" error={failure} />{/if}
  <input type="search" aria-label="Filter the settings" placeholder="Filter your settings" bind:value={words} />
  {#if !settings.current}<Unread answer={settings} title="The settings could not load" label="Loading the settings…" />
  {:else if !listed.length}<p class="muted none">
      {words.trim() ? `No setting matches “${words.trim()}”.` : "Nothing is set. akm uses its defaults."}
    </p>
  {:else}<div class="table-wrap">
      <table {@attach rowLinks}>
        <caption>Settings in use</caption>
        <thead><tr><th scope="col">Setting</th><th scope="col">Value</th></tr></thead>
        <tbody>
          {#each listed as item (item.setting.key)}
            {const key = $derived(item.setting.key)}
            {const shown = $derived(item.state === "hidden" ? "Hidden" : (drafts[key] ?? item.text) || "None")}
            <tr>
              <th scope="row">
                <span class="badges">
                  <a href={hrefOf(key)}>{key}</a>
                  {#if key in drafts}<span class="badge" data-tone="warn">Not saved</span>{/if}
                  {#if fieldFor(item, item.text, names).problem}<span class="badge" data-tone="fail">
                      Not found
                    </span>{/if}
                </span>
              </th>
              <td class="muted" title={shown}>{shown}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>{/if}
{/if}

<style>
  h2 {
    min-block-size: var(--control-height);
    line-height: var(--control-height);
  }
  .back,
  .section-head + p {
    margin-block-start: 0;
  }
  input[type="search"] {
    inline-size: 100%;
  }
  .table-wrap,
  .none,
  .offer {
    margin-block-start: var(--space-4);
  }
  table {
    table-layout: fixed;
  }
  /* The key tells one row from the next, so it is never cut; the value is, and is whole once opened. */
  th {
    overflow-wrap: anywhere;
  }
  td {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .offer a {
    overflow-wrap: anywhere;
  }
</style>
