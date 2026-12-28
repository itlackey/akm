<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { api, apiPost, type GetResult, appHref } from "./client";
  import { navigate } from "./navigation";
  import { duration, number, plural } from "./format";
  import ConnectionCheck from "./ConnectionCheck.svelte";
  import ConnectionForm from "./ConnectionForm.svelte";
  import Icon from "./Icon.svelte";
  import Beside from "./ui/Beside.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import MoreMenu from "./ui/MoreMenu.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { rowLinks } from "./ui/row-links";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  import { learningSettings } from "./settings-presenter";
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
    none = $bindable(false),
  }: {
    query: URLSearchParams;
    /** There is no connection yet: the button that adds one is in the page. */
    none?: boolean;
  } = $props();
  const LIST = "/settings/connections";
  const detailHref = (name: string) => `${LIST}?name=${encodeURIComponent(name)}`;

  let config = $state<GetResult<"/config"> | null>(null);
  let loadError = $state<unknown>(null),
    loading = $state(true),
    busy = $state(false),
    failure = $state<unknown>(null),
    removing = $state(false),
    root = $state<HTMLElement>();

  const adding = $derived(query.has("add"));
  const name = $derived(query.get("name") ?? "");
  const editing = $derived(!!name && query.has("edit"));
  const rows = $derived(defaultFirst(config?.connections ?? [], config?.defaultConnection ?? null));
  const names = $derived(rows.map((row) => row.name));
  const row = $derived(rows.find((r) => r.name === name));
  const view = $derived(adding ? "add" : name ? (editing ? "edit" : "detail") : "list");

  async function load() {
    loading = true;
    loadError = null;
    try {
      config = await api("/config");
    } catch (cause) {
      loadError = cause;
    } finally {
      loading = false;
    }
  }
  onMount(load);
  $effect(() => {
    none = !!config && !config.connections?.length;
  });
  // In-section moves (list, detail, form) put keyboard focus on the new heading.
  $effect(() => {
    void view;
    void name;
    void loading;
    if (!loading)
      untrack(() => void tick().then(() => root?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true })));
  });

  async function save(connection: string, entry: ConnectionEntry): Promise<boolean> {
    busy = true;
    failure = null;
    const creating = adding;
    try {
      const result = await apiPost("/config/connections/save", connectionChange(connection, entry));
      await load();
      showToast(
        result.saved === false
          ? { kind: "info", title: "No changes to save" }
          : {
              title: `Connection “${connection}” ${creating ? "added" : "saved"}`,
            },
      );
      await navigate(detailHref(connection), true);
      return true;
    } catch (cause) {
      failure = cause;
      return false;
    } finally {
      busy = false;
    }
  }
  async function remove() {
    if (!row) return;
    const removed = row.name;
    const result = await apiPost("/config/connections/remove", { name: removed });
    await load();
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
    await navigate(LIST, true);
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
  /** The config this one extends that defines it, as AKM reports it (`extends:<ref>`). */
  const inheritedFrom = (r: ConnectionRow) =>
    r.source?.startsWith("extends:") ? r.source.slice("extends:".length) : "a config this one extends";
  /** What the connection sets beyond its address, key and models. */
  const limits = $derived.by(() => {
    if (!row) return [];
    const options = optionsText(requestOptions(entryOf(row)));
    return [
      ["Context length", row.contextLength === undefined ? "" : `${number(row.contextLength)} tokens`],
      ["Timeout", row.timeoutMs === null ? "None" : row.timeoutMs === undefined ? "" : duration(row.timeoutMs)],
      ["Requests at once", row.concurrency === undefined ? "" : number(row.concurrency)],
      ["Request options", options],
    ].filter(([, value]) => value);
  });
  const all = [{ label: "Connections", href: appHref(LIST) }];
  // The title and the way back do not wait for the config, so they keep their place when it arrives.
  const heading = $derived({
    level: 2 as const,
    titleHidden: !adding && !name,
    title: adding ? "Add a connection" : !name ? "Connections" : editing ? `Edit ${name}` : name,
    crumbs: adding ? all : !name ? [] : editing ? [...all, { label: name, href: appHref(detailHref(name)) }] : all,
  });
</script>

<div bind:this={root}>
  {#if !config}
    <PageHeader {...heading} />
    {#if loading}<Loading label="Loading connections…" />
    {:else}<ErrorBlock title="Connections could not load" error={loadError} retry={load} />{/if}
  {:else if view === "list"}
    <PageHeader level={2} titleHidden title="Connections" />
    {#if status.kind === "ambiguous"}<Notice tone="warn" title="No default connection"
        ><p>Name one connection “default”. akm uses it for work that names no connection.</p></Notice
      >{/if}
    {#if !rows.length}<Empty text="No connections yet."
        ><a class="btn" href={appHref(`${LIST}?add`)}><Icon name="plus" /> Add connection</a></Empty
      >{:else}<div class="table-wrap">
        <table {@attach rowLinks}>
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
                    {#if keyVariable(r)}<span class="badge" data-tone="warn">No key: {keyVariable(r)} is not set</span
                      >{/if}</span
                  >
                  <span class="row-more mono under">{r.endpoint ?? ""}</span>
                </th>
                <td class="muted mono wide wrap">{r.endpoint ?? "Not recorded"}</td>
                <td class="muted">{modelsSummary(entryOf(r))}</td>
                <td class="muted wide">{users(r)}</td>
              </tr>{/each}
          </tbody>
        </table>
      </div>{/if}
  {:else}<Beside
      label="Connections"
      items={rows.map((r) => ({
        href: appHref(detailHref(r.name)),
        title: r.name,
        note: modelsSummary(entryOf(r)),
        current: r.name === name,
      }))}
    >
      {#if view === "add"}
        <PageHeader {...heading} />
        <ConnectionForm
          name=""
          original={null}
          existing={names}
          inherited={false}
          {busy}
          {failure}
          cancelHref={LIST}
          {save}
        />
      {:else if row && config?.connectionWarnings?.[row.name]}
        <PageHeader level={2} title={row.name} crumbs={all} />
        <Notice tone="warn" title="akm cannot use this connection"><p>{config.connectionWarnings[row.name]}</p></Notice>
        <TechnicalDetails text={row.inherited ? inheritedFrom(row) : config.path} />
      {:else if view === "edit" && row}
        <PageHeader {...heading} />
        {#key row.name}<ConnectionForm
            name={row.name}
            original={entryOf(row)}
            existing={names}
            inherited={!!row.inherited}
            {busy}
            {failure}
            cancelHref={detailHref(row.name)}
            {save}
          />{/key}
      {:else if view === "detail" && row}
        <PageHeader level={2} title={row.name} crumbs={all}>
          {#snippet actions()}
            <a class="btn btn-secondary" href={appHref(`${detailHref(row.name)}&edit`)}><Icon name="edit" />Edit</a>
            <MoreMenu label="Connection actions">
              <button
                type="button"
                class="btn-delete"
                aria-disabled={!!row.inherited}
                aria-describedby={row.inherited ? "connection-remove-reason" : undefined}
                onclick={() => !row.inherited && (removing = true)}>Remove connection…</button
              >{#if row.inherited}<span class="menu-reason" id="connection-remove-reason"
                  >It comes from {inheritedFrom(row)}. Remove it there.</span
                >{/if}
            </MoreMenu>
          {/snippet}
          {#if marksDefault(row)}<span class="badge">Default</span>{/if}
          {#if row.inherited}<span>From a config file this one extends</span>{/if}
        </PageHeader>
        {#key row.name}<ConnectionCheck {row} />{/key}
        <dl class="kv">
          <dt>Endpoint</dt>
          <dd class={{ mono: row.endpoint }}>{row.endpoint ?? "Not recorded"}</dd>
          {#if row.apiKey}<dt>API key</dt>
            <dd class="mono">{row.apiKey}</dd>{/if}
          {#each limits as [label, value]}<dt>{label}</dt>
            <dd>{value}</dd>{/each}
          <dt>Used by</dt>
          <dd>
            {#if config?.defaultConnection === row.name}<div>
                Work that names no connection
              </div>{:else if !row.usedBy?.length}Not used{/if}
            {#each row.usedBy ?? [] as key}<div>
                {usedFor(key)} <span class="mono muted">{key}</span>
              </div>{/each}
          </dd>
        </dl>
        {#if modelRows(entryOf(row)).length}<div class="table-wrap models">
            <table>
              <caption>Models</caption>
              <thead><tr><th scope="col">Name</th><th scope="col">Model</th></tr></thead>
              <tbody>
                {#each modelRows(entryOf(row)) as { alias, model, options } (alias)}<tr>
                    <th scope="row">{alias}</th>
                    <td
                      >{model}{#if options}<span class="row-more">{options}</span>{/if}</td
                    >
                  </tr>{/each}
              </tbody>
            </table>
          </div>{:else}<Notice tone="warn" title="This connection has no model">
            <p>
              Work that does not name an exact model fails. <a href={appHref(`${detailHref(row.name)}&edit`)}
                >Add a model</a
              >
            </p>
          </Notice>{/if}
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
  .models {
    margin-block-start: var(--space-5);
  }
  .wide {
    display: none;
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
