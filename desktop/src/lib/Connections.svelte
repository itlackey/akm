<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { explain } from "./messages";
  import { tick } from "svelte";
  import type { Answer } from "./answers.svelte";
  import { apiPost, appHref } from "./client";
  import { navigate, stillHere } from "./navigation";
  import { duration, number, plural } from "./format";
  import ConnectionCheck from "./ConnectionCheck.svelte";
  import ConnectionForm from "./ConnectionForm.svelte";
  import Icon from "./Icon.svelte";
  import Beside from "./ui/Beside.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import { formSource } from "./ui/form-source.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Unread from "./ui/Unread.svelte";
  import { rowLinks } from "./ui/row-links";
  import { learningSettings, type SettingsConfig } from "./settings-presenter";
  import type { Health } from "./state/health.svelte";
  import { showToast } from "./state/toasts.svelte";
  import {
    connectionChange,
    defaultFirst,
    defaultStatement,
    deletionImpact,
    entryOf,
    keyVariable,
    modelRows,
    modelsSummary,
    optionsText,
    requestOptions,
    usedFor,
    type ConnectionEntry,
    type ConnectionRow,
  } from "./connections-model";

  let {
    query,
    config: asked,
    health,
  }: { query: URLSearchParams; config: Answer<SettingsConfig>; health: Health } = $props();
  const LIST = "/settings/connections";
  const detailHref = (name: string) => `${LIST}?name=${encodeURIComponent(name)}`;

  let busy = $state(false),
    removing = $state(false),
    root = $state<HTMLElement>();

  const config = $derived(asked.current);
  const ready = $derived(config !== undefined);
  const adding = $derived(query.has("add"));
  const name = $derived(query.get("name") ?? "");
  const rows = $derived(defaultFirst(config?.connections ?? [], config?.defaultConnection ?? null));
  let failure = $derived.by((): unknown => (void name, null));
  const names = $derived(rows.map((row) => row.name));
  const row = $derived(rows.find((r) => r.name === name));
  const source = formSource(() => row);
  const view = $derived(adding ? "add" : name ? "detail" : "list");

  // In-section moves (list, detail, form) put keyboard focus on the new heading.
  $effect(() => {
    void view;
    void name;
    if (ready) void tick().then(() => root?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true }));
  });

  async function save(connection: string, entry: ConnectionEntry) {
    busy = true;
    failure = null;
    const [creating, here, answer] = [adding, stillHere(), asked];
    try {
      const result = await apiPost("/config/connections/save", connectionChange(connection, entry));
      showToast(
        result.saved === false
          ? { kind: "info", title: "No changes to save" }
          : {
              title: `Connection “${connection}” ${creating ? "added" : "saved"}`,
            },
      );
      await answer.refresh();
      if (creating && here()) await navigate(detailHref(connection), true);
      // The save bar goes once there is nothing to save, and the focus with it.
      await tick();
      if (document.activeElement === document.body)
        root?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    } catch (cause) {
      if (here()) failure = cause;
      else showToast({ kind: "error", title: `Connection “${connection}” not saved`, detail: explain(cause).message });
    } finally {
      busy = false;
    }
  }
  async function remove() {
    if (!row) return;
    const removed = row.name;
    const [here, answer] = [stillHere(), asked];
    const result = await apiPost("/config/connections/remove", { name: removed });
    if (here()) await navigate(LIST, true);
    // It leaves the list at once; akm's next answer confirms it.
    const known = answer.current;
    if (known) answer.current = { ...known, connections: known.connections.filter((one) => one.name !== removed) };
    showToast(
      result.references.length
        ? {
            kind: "warning",
            title: `Connection “${removed}” removed`,
            detail: `${plural(result.references.length, "setting still names it", "settings still name it")} and will fail until changed: ${result.references.join(", ")}.`,
            action: { label: "Choose another", run: () => navigate(learningSettings) },
          }
        : { title: `Connection “${removed}” removed` },
    );
    void answer.refresh();
  }
  const status = $derived(defaultStatement(names, config?.defaultConnection ?? null));
  const impact = $derived(row ? deletionImpact(row, names, config?.defaultConnection ?? null) : null);
  /** A connection named “default” says so already. */
  const marksDefault = (r: ConnectionRow) => config?.defaultConnection === r.name && r.name !== "default";
  const users = (r: ConnectionRow) => {
    const work = (r.usedBy ?? []).map((key) => usedFor(key) || key);
    if (config?.defaultConnection === r.name) work.unshift("Work that names no connection");
    return work.join(", ") || "Not used";
  };
  const usersOf = (r: ConnectionRow) => (users(r) === "Not used" ? "Not used" : `Used by: ${users(r)}`);
  /** The config this one extends that defines it, as AKM reports it (`extends:<ref>`). */
  const inheritedFrom = (r: ConnectionRow) =>
    r.source?.startsWith("extends:") ? r.source.slice("extends:".length) : "a config this one extends";
  const all = [{ label: "Connections", href: appHref(LIST) }];
  // The title and the way back do not wait for the config, so they keep their place when it arrives.
  const heading = $derived({
    level: 2 as const,
    titleHidden: !adding && !name,
    title: adding ? "Add a connection" : name || "Connections",
    crumbs: adding || name ? all : [],
  });
</script>

<div bind:this={root}>
  {#if config && asked.error}<ErrorBlock
      title="Connections could not load"
      error={asked.error}
      retry={() => asked.refresh()}
    />{/if}
  {#if !config}
    <PageHeader {...heading} />
    <Unread answer={asked} title="Connections could not load" label="Loading connections…" rows={4} />
  {:else if view === "list"}
    <PageHeader level={2} titleHidden title="Connections" />
    {#if status.kind === "ambiguous"}<Notice tone="warn" title="No default connection"
        ><p>Name one connection “default”. akm uses it for work that names no connection.</p></Notice
      >{/if}
    {#if !rows.length}<Empty text="No connections yet."
        ><a class="btn" href={appHref(`${LIST}?add`)}><Icon name="plus" /> Add connection</a></Empty
      >{:else}<div class="table-wrap">
        <table class="one-line" {@attach rowLinks}>
          <caption>Connections</caption>
          <thead
            ><tr
              ><th scope="col">Connection</th><th scope="col" class="wide">Endpoint</th><th scope="col">Models</th><th
                scope="col"
                class="wide">Used by</th
              ></tr
            ></thead
          >
          <tbody>
            {#each rows as r (r.name)}<tr>
                <th scope="row">
                  <span class="badges"
                    ><a href={appHref(detailHref(r.name))}>{r.name}</a>
                    {#if marksDefault(r)}<span class="badge">Default</span>{/if}
                    {#if r.inherited}<span class="badge">Inherited</span>{/if}
                    {#if config?.connectionWarnings?.[r.name]}<span class="badge" data-tone="fail">Cannot be used</span
                      >{/if}
                    {#if keyVariable(r)}<span class="badge" data-tone="warn" title="{keyVariable(r)} is not set"
                        >No key</span
                      >{/if}</span
                  >
                  <span class="row-more mono under">{r.endpoint ?? ""}</span>
                </th>
                <td class="muted mono wide">{r.endpoint ?? "Not recorded"}</td>
                <td class="muted">{modelsSummary(entryOf(r))}</td>
                <td class="muted wide">{users(r)}</td>
              </tr>{/each}
          </tbody>
        </table>
      </div>{/if}
  {:else}<Beside
      label="Connections"
      roomy
      items={rows.map((r) => ({
        href: appHref(detailHref(r.name)),
        title: r.name,
        note: modelsSummary(entryOf(r)),
        current: r.name === name,
      }))}
    >
      {#if view === "add"}
        <PageHeader {...heading} />
        <ConnectionForm name="" original={null} existing={names} inherited={false} {busy} {failure} {save} />
      {:else if row && config?.connectionWarnings?.[row.name]}
        <PageHeader level={2} title={row.name} crumbs={all} />
        <Notice tone="warn" title="akm cannot use this connection"><p>{config.connectionWarnings[row.name]}</p></Notice>
        <p>It is defined in <span class="mono wrap">{row.inherited ? inheritedFrom(row) : config.path}</span>.</p>
      {:else if row}
        <PageHeader level={2} title={row.name} crumbs={all}>
          {#snippet actions()}
            <button
              type="button"
              class="btn-quiet btn-delete"
              aria-disabled={!!row.inherited}
              aria-describedby={row.inherited ? "connection-remove-reason" : undefined}
              onclick={() => !row.inherited && (removing = true)}><Icon name="trash" />Remove connection…</button
            >
          {/snippet}
          {#if marksDefault(row)}<span class="badge">Default</span>{/if}
          <span>{usersOf(row)}</span>
          {#if row.inherited}<span id="connection-remove-reason"
              >From {inheritedFrom(row)}, which is where it can be removed</span
            >{/if}
        </PageHeader>
        {#key row.name}<ConnectionCheck {row} {health} />{/key}
        {#if !modelRows(entryOf(row)).length}<Notice tone="warn" title="This connection has no model">
            <p>Work that does not name an exact model fails. Add one below.</p>
          </Notice>{/if}
        {#key source.value}{#if source.value}<ConnectionForm
              name={source.value.name}
              original={entryOf(source.value)}
              existing={names}
              inherited={!!source.value.inherited}
              {busy}
              {failure}
              {save}
            />{/if}{/key}
        <ConfirmDialog
          bind:open={removing}
          title={`Remove connection “${row.name}”?`}
          confirm="Remove connection"
          danger
          onconfirm={remove}
        >
          {#if impact?.references.length}<p>These settings use it, and fail until you change them:</p>
            <ul>
              {#each impact.references as key}<li>{usedFor(key)} <span class="mono muted">{key}</span></li>{/each}
            </ul>{:else if !impact?.defaultLine}<p>No setting uses it.</p>{/if}
          {#if impact?.defaultLine}<p>{impact.defaultLine}</p>{/if}
        </ConfirmDialog>
      {:else if name}
        <PageHeader level={2} title="Connection not found" crumbs={all} />
        <Empty text={`There is no connection named “${name}”. It may have been removed.`} />
      {/if}
    </Beside>
  {/if}
</div>

<style>
  table {
    table-layout: fixed;
  }
  .wide {
    display: none;
  }
  .under {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @container page (width >= 60rem) {
    .under {
      display: none;
    }
    .wide {
      display: table-cell;
    }
  }
</style>
