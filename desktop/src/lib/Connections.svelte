<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { api, apiPost, type GetResult, type ApiError, appHref } from "./client";
  import { navigate } from "./navigation";
  import { number, plural } from "./format";
  import ConnectionForm from "./ConnectionForm.svelte";
  import Icon from "./Icon.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { showToast } from "./state/toasts.svelte";
  import {
    connectionChange,
    defaultFirst,
    connectionSummary,
    defaultStatement,
    deletionImpact,
    entryOf,
    optionsText,
    requestOptions,
    type ConnectionEntry,
    type ConnectionRow,
  } from "./connections-model";

  let { query }: { query: URLSearchParams } = $props();
  const LIST = "/settings/connections";
  const detailHref = (name: string) => `${LIST}?name=${encodeURIComponent(name)}`;

  let config = $state<GetResult<"/config"> | null>(null);
  let loadError = $state(""),
    loading = $state(true),
    busy = $state(false),
    failure = $state(""),
    deleting = $state(false),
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
    loadError = "";
    try {
      config = await api("/config");
    } catch (cause) {
      loadError = (cause as Error).message;
    } finally {
      loading = false;
    }
  }
  onMount(load);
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
    failure = "";
    const creating = adding;
    try {
      const result = await apiPost("/config/connections/save", connectionChange(connection, entry));
      await load();
      showToast(
        result.saved === false
          ? { kind: "info", title: "No changes to save" }
          : {
              title: `${creating ? "Added" : "Saved"} connection “${connection}”`,
            },
      );
      await navigate(detailHref(connection), true);
      return true;
    } catch (cause) {
      failure = (cause as ApiError).message;
      return false;
    } finally {
      busy = false;
    }
  }
  async function confirmDelete() {
    if (!row) return;
    const removed = row.name;
    const result = await apiPost("/config/connections/remove", { name: removed });
    await load();
    showToast(
      result.references.length
        ? {
            kind: "warning",
            title: `Deleted connection “${removed}”`,
            detail: `${plural(result.references.length, "setting still names it", "settings still name it")} and will fail until changed: ${result.references.join(", ")}.`,
            action: { label: "Open Advanced", run: () => navigate("/settings/config?section=advanced-settings") },
          }
        : { title: `Deleted connection “${removed}”` },
    );
    await navigate(LIST, true);
  }
  const status = $derived(defaultStatement(names, config?.defaultConnection ?? null));
  const impact = $derived(row ? deletionImpact(row, names, config?.defaultConnection ?? null) : null);
  /** The config this one extends that defines it, as AKM reports it (`extends:<ref>`). */
  const inheritedFrom = (r: ConnectionRow) =>
    r.source?.startsWith("extends:") ? r.source.slice("extends:".length) : "a config this one extends";
  const amount = (value: unknown, fallback: string, unit = "") =>
    typeof value === "number" ? `${number(value)}${unit}` : fallback;
  const all = [{ label: "Connections", href: appHref(LIST) }];
</script>

<div class="connections" bind:this={root}>
  {#if loading && !config}<Loading label="Loading connections…" />
  {:else if loadError && !config}<ErrorBlock title="Connections could not load" error={loadError} retry={load} />
  {:else if view === "add"}
    <PageHeader level={2} title="Add a connection" crumbs={all} />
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
    <p class="notice notice-warn" role="alert">{config.connectionWarnings[row.name]}</p>
    <p>{row.inherited ? `Inherited from ${inheritedFrom(row)}` : config.path}</p>
  {:else if view === "edit" && row}
    <PageHeader
      level={2}
      title={`Edit ${row.name}`}
      crumbs={[...all, { label: row.name, href: appHref(detailHref(row.name)) }]}
    />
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
        <a class="btn btn-secondary" href={appHref(`${detailHref(row.name)}&edit`)}><Icon name="edit" /> Edit</a>
        {#if !row.inherited}<button class="btn-delete" onclick={() => (deleting = true)}>Delete connection…</button
          >{/if}
      {/snippet}
      {#if config?.defaultConnection === row.name}<span>The default connection</span>{/if}
    </PageHeader>
    {#if row.inherited}<p class="muted">It comes from {inheritedFrom(row)}. Delete it there.</p>{/if}
    <dl class="kv conn-facts">
      <dt>Endpoint</dt>
      <dd class="mono wrap">{row.endpoint ?? "Not set"}</dd>
      <dt>API key</dt>
      <dd>
        {#if row.apiKey}<span class="mono">{row.apiKey}</span>
          <span class="muted">from the environment</span>{:else}No key{/if}
      </dd>
      <dt>Models</dt>
      <dd>
        {#if Object.keys(row.models ?? {}).length}<table class="models-table">
            <thead><tr><th>Alias</th><th>Model</th><th>Request options</th></tr></thead>
            <tbody>
              {#each Object.entries(row.models ?? {}) as [alias, value]}<tr>
                  <th scope="row">{alias}</th>
                  <td class="mono wrap">{typeof value === "string" ? value : value.model}</td>
                  <td class="mono wrap"
                    >{typeof value === "string"
                      ? "—"
                      : optionsText(Object.fromEntries(Object.entries(value).filter(([k]) => k !== "model"))) ||
                        "—"}</td
                  >
                </tr>{/each}
            </tbody>
          </table>{:else}None{/if}
      </dd>
      <dt>Context length</dt>
      <dd>{amount(row.contextLength, "Not set", " tokens")}</dd>
      <dt>Timeout</dt>
      <dd>{row.timeoutMs === null ? "No timeout" : amount(row.timeoutMs, "Default", " ms")}</dd>
      <dt>Concurrency</dt>
      <dd>{amount(row.concurrency, "Not set")}</dd>
      <dt>Request options</dt>
      <dd class="mono wrap">
        {Object.keys(requestOptions(entryOf(row))).length ? optionsText(requestOptions(entryOf(row))) : "None"}
      </dd>
      <dt>Used by</dt>
      <dd>
        {#each row.usedBy ?? [] as key}<div class="mono wrap">{key}</div>{/each}
        {#if config?.defaultConnection === row.name}Model work that names no connection{:else if !row.usedBy?.length}Nothing{/if}
      </dd>
      <dt>Saved in</dt>
      <dd class="mono wrap">{row.inherited ? inheritedFrom(row) : config?.path}</dd>
    </dl>
    <ConfirmDialog
      bind:open={deleting}
      title={`Delete connection “${row.name}”?`}
      confirm="Delete connection"
      danger
      onconfirm={confirmDelete}
    >
      {#if impact?.references.length}<p>
          These settings use it. They stop with “Connection is not configured” until you change them:
        </p>
        <ul class="mono">
          {#each impact.references as key}<li>{key}</li>{/each}
        </ul>{:else if !impact?.defaultLine}<p>No setting uses it.</p>{/if}
      {#if impact?.defaultLine}<p>{impact.defaultLine}</p>{/if}
    </ConfirmDialog>
  {:else if name}
    <PageHeader level={2} title="Connection not found" crumbs={all} />
    <Empty text={`There is no connection named “${name}”. It may have been deleted.`} />
  {:else}
    {#snippet add()}<a class="btn" href={appHref(`${LIST}?add`)}><Icon name="plus" /> Add connection</a>{/snippet}
    <PageHeader level={2} title="Connections">
      {#snippet actions()}{#if rows.length}{@render add()}{/if}{/snippet}
      The model services akm sends its work to.
    </PageHeader>
    {#if status.kind === "ambiguous"}<Notice tone="warn" title="No default connection"
        ><p>Name one connection “default”. akm uses it for work that names no connection.</p></Notice
      >{/if}
    {#if !rows.length}<Empty text="No connections yet.">{@render add()}</Empty>{:else}<ul class="conn-list">
        {#each rows as r (r.name)}<li>
            <a href={appHref(detailHref(r.name))}>
              <span class="row-main"
                ><strong>{r.name}</strong>{#if config?.defaultConnection === r.name}<span class="badge">Default</span
                  >{/if}{#if r.inherited}<span class="badge">Inherited</span>{/if}</span
              >
              {#if config?.connectionWarnings?.[r.name]}<span class="muted small"
                  >{config.connectionWarnings[r.name]}</span
                >
              {:else}<span class="mono small endpoint" title={r.endpoint}>{r.endpoint ?? "No endpoint"}</span>
                <span class="muted small">{connectionSummary(r)}</span>{/if}
            </a>
          </li>{/each}
      </ul>{/if}
  {/if}
</div>

<style>
  .conn-list {
    list-style: none;
    margin: var(--space-4) 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .conn-list li + li {
    border-top: 1px solid var(--border);
  }
  .conn-list a {
    display: grid;
    gap: var(--space-1);
    padding: var(--space-3) var(--space-4);
    color: inherit;
    text-decoration: none;
    background: var(--surface);
  }
  .conn-list a:hover {
    background: var(--surface-2);
  }
  .conn-list a:focus-visible {
    outline: none;
    box-shadow: var(--focus-halo) inset;
  }
  .row-main {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .endpoint {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .conn-facts {
    margin-block: var(--space-4);
  }
  .models-table {
    border-collapse: collapse;
    font-size: var(--text-s);
    width: 100%;
  }
  .models-table th,
  .models-table td {
    text-align: left;
    padding: var(--space-1) var(--space-3) var(--space-1) 0;
    vertical-align: top;
  }
  @media (width < 48rem) {
    .conn-facts :global(dt) {
      display: block;
    }
    .models-table thead {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
    }
    .models-table tr {
      display: block;
      margin-block-end: var(--space-2);
    }
    .models-table th,
    .models-table td {
      display: block;
    }
    .models-table th {
      font-weight: var(--weight-strong);
    }
  }
</style>
