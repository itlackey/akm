<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount } from "svelte";
  import { api, appHref } from "./client";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import { number, plural } from "./format";
  import {
    assetCounts,
    COUNTS_UNKNOWN,
    scopeText,
    type BundleCount,
    type Overview,
    type RuleChoices,
    type ProjectRow,
  } from "./projects-model";
  import type { Bundle } from "./types";

  let { row, bundles }: { row: ProjectRow; bundles: Bundle[] } = $props();
  const base = $derived(`/projects/${encodeURIComponent(row.name)}`);
  let overview = $state<Overview | null>(null),
    error = $state("");

  async function load() {
    error = "";
    try {
      overview = await api("/projects/overview", { project: row.name });
    } catch (cause) {
      error = (cause as Error).message;
    }
  }
  let rules = $state<RuleChoices | null>(null);
  onMount(() => {
    void load();
    api("/rules/choices", { project: row.name })
      .then((found) => (rules = found))
      .catch(() => {});
  });

  const entry = $derived(row.entry);
  const providers: Record<string, string> = {
    filesystem: "Local",
    path: "Local",
    git: "Git",
    npm: "npm",
    website: "Website",
  };
  const provider = (name: string) => {
    const kind = bundles.find((b) => b.name === name)?.kind ?? "";
    return providers[kind] ?? (kind ? kind[0]!.toUpperCase() + kind.slice(1) : "Local");
  };
  const topTypes = (counts: BundleCount | null) => {
    const all = Object.entries(counts?.byType ?? {}).sort((a, b) => b[1] - a[1]);
    return {
      text:
        all
          .slice(0, 3)
          .map(([t, n]) => `${t} ${n}`)
          .join(", ") + (all.length > 3 ? ` and ${plural(all.length - 3, "more type")}` : ""),
      full: all.map(([t, n]) => `${t} ${n}`).join(", "),
    };
  };
  const metadata = $derived(overview?.project.write.metadata ?? {});
</script>

<PageHeader title={row.name} id="project-title" crumbs={[{ label: "Projects", href: appHref("/projects") }]}>
  {#snippet actions()}
    {#if row.inherited}<span class="badge">Inherited</span>{/if}
    <a class="btn btn-secondary" href={appHref(`${base}/edit`)}><Icon name="edit" /> Edit project</a>
    <a class="btn" href={appHref(`${base}/assets`)}>Browse assets</a>
  {/snippet}
</PageHeader>

{#if error}<ErrorBlock title="The project could not load" {error} retry={load} />{/if}

<section aria-labelledby="applies">
  <h2 id="applies">Applies in</h2>
  {#if entry.paths?.length}<ul class="paths mono">
      {#each entry.paths as path}<li>{path}</li>{/each}
    </ul>
    <p class="muted">When folders overlap, the closest one decides.</p>{:else}<p class="muted">
      No folders. Used only with --project.
    </p>{/if}
</section>

<section aria-labelledby="reads">
  <div class="section-head">
    <h2 id="reads">Reads</h2>
    {#if overview}<span class="muted"
        >{overview.fromImplicit
          ? "All enabled bundles"
          : `${plural(overview.bundles.length, "bundle")} chosen for this project`}</span
      >{/if}
  </div>
  {#if !overview && !error}<Loading label="Loading the project…" />{/if}
  <div class="bundle-grid">
    {#each overview?.bundles ?? [] as bundle (bundle.name)}
      {@const counts = assetCounts([bundle])}
      {@const types = topTypes(bundle.total)}
      <article class="card bundle-card">
        <header>
          <h3>{bundle.name}</h3>
          {#if overview?.writeBundle.name === bundle.name}<span class="badge">Saves here</span>{/if}
          {#if !bundle.configured}<span class="badge" data-tone="warn">Not added</span>{:else if !bundle.enabled}<span
              class="badge"
              data-tone="warn">Disabled</span
            >{/if}
        </header>
        {#if !bundle.configured}
          <p class="small">akm skips this bundle until it is added.</p>
          <a class="small" href={appHref("/settings/bundles")}>Open Bundles and index</a>
        {:else if !bundle.enabled}
          <p class="small">akm skips this bundle until it is enabled.</p>
          <a class="small" href={appHref(`/settings/bundles?manage=${encodeURIComponent(bundle.name)}`)}
            >Open Bundles and index</a
          >
        {:else}
          <p class="small muted">
            {provider(bundle.name)}{bundle.writable ? "" : ", read only"}
          </p>
          {#if counts}
            <p class="small">
              <strong>{number(counts.eligible)}</strong> of {plural(counts.total, "asset")} used
            </p>
            {#if counts.total > 0 && counts.eligible === 0}<p class="small muted">
                {counts.total === 1
                  ? "Its only asset does not match this project's filters."
                  : "None of its assets match this project's filters."}
              </p>{/if}
          {:else}<p class="small">{COUNTS_UNKNOWN}</p>{/if}
          {#if types.text}<p class="small muted" title={types.full}>{types.text}</p>{/if}
          {#if !counts}<a class="small" href={appHref(`${base}/assets?bundle=${encodeURIComponent(bundle.name)}`)}
              >Browse assets</a
            >{:else if counts.eligible > 0}<a
              class="small"
              href={appHref(`${base}/assets?bundle=${encodeURIComponent(bundle.name)}`)}
              >Browse {plural(counts.eligible, "asset")}</a
            >{/if}
        {/if}
      </article>
    {:else}{#if overview}<Empty text="There is no bundle to read." />{/if}{/each}
  </div>
</section>

<div class="two">
  <section aria-labelledby="filters">
    <h2 id="filters">Filters</h2>
    {#if entry.filters && Object.keys(entry.filters).length}<dl class="kv">
        {#each scopeText(entry.filters) as f}<dt>{f.key}</dt>
          <dd>
            {#each f.values as value}<span class="chip">{value === "" ? `(no ${f.key})` : value}</span>{/each}
          </dd>{/each}
      </dl>
      <p class="muted small">An asset is used when it matches one value of every key.</p>{:else}<p class="muted">
        No filters. Every asset in these bundles is used.
      </p>{/if}
  </section>
  <section aria-labelledby="prefer">
    <h2 id="prefer">Ranking preference</h2>
    {#if entry.prefer && Object.keys(entry.prefer).length}<dl class="kv">
        {#each scopeText(entry.prefer) as f}<dt>{f.key}</dt>
          <dd>
            {#each f.values as value}<span class="chip">{value === "" ? `(no ${f.key})` : value}</span>{/each}
          </dd>{/each}
      </dl>
    {:else}<dl class="kv">
        <dt>project</dt>
        <dd><span class="chip">{row.name}</span></dd>
      </dl>
    {/if}
    <p class="muted">Assets with these values come first in search.</p>
  </section>
</div>

<section aria-labelledby="rules">
  <h2 id="rules">Rules</h2>
  {#if entry.rules?.length}<ol class="plain">
      {#each entry.rules as ref}
        {@const item = rules?.listed.find((rule) => rule.ref === ref)}
        <li>
          <span class="mono wrap">{ref}</span>
          {#if item?.problem}<span class="badge" data-tone="fail">Not found</span>
            <span class="muted small">{item.problem}</span
            >{:else if item && "description" in item && item.description}<span class="muted small"
              >{item.description}</span
            >{/if}
        </li>
      {/each}
    </ol>
    <p class="muted">Only these rules load, in this order.</p>
  {:else}<p class="muted">
      The rules marked project={row.name} and the shared rules{#if rules}: {#if rules.applies.length}<span
            class="mono wrap">{rules.applies.map((rule) => rule.ref).join(", ")}</span
          >{:else}none are in the enabled bundles{/if}{/if}.
    </p>{/if}
</section>

<section aria-labelledby="writes">
  <h2 id="writes">Saves to</h2>
  <dl class="kv">
    <dt>Bundle</dt>
    <dd>
      {#if overview?.writeBundle.name}{overview.writeBundle.name}{#if overview.writeBundle.implicit}<span class="muted"
            >, the default bundle</span
          >{/if}{:else if overview}No bundle accepts changes.{/if}
    </dd>
    {#each [["User", entry.write?.user], ["Agent", entry.write?.agent], ["Channel", entry.write?.channel]] as [label, value]}{#if value}<dt
        >
          {label}
        </dt>
        <dd>{value}</dd>{/if}{/each}
    <dt>Metadata</dt>
    <dd>
      {#each Object.entries(overview ? metadata : (entry.write?.metadata ?? {})) as [key, value]}<span class="chip"
          >{key}: {String(value)}</span
        >{/each}
    </dd>
  </dl>
  {#if overview?.writeBundle.name && overview.writeBundle.writeBlocker !== null}<p class="notice notice-warn">
      {overview.writeBundle.name} does not accept changes, so nothing can be saved here. {overview.writeBundle
        .writeBlocker}
    </p>{/if}
</section>

<style>
  .paths {
    list-style: none;
    margin: 0 0 var(--space-1);
    padding: 0;
    overflow-wrap: anywhere;
  }
  section {
    margin-block: var(--space-5);
  }
  h2 {
    font-size: var(--text-l);
    margin: 0 0 var(--space-2);
  }
  .section-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-2);
  }
  .bundle-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
    gap: var(--space-4);
    margin-block-start: var(--space-2);
  }
  .bundle-card {
    display: grid;
    gap: var(--space-2);
    align-content: start;
    padding: var(--space-4);
    background: var(--surface);
    border: 1px solid var(--border);
  }
  .bundle-card p {
    margin: 0;
  }
  .bundle-card header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .bundle-card h3 {
    margin: 0;
    font-size: var(--text-s);
    flex: 1;
  }
  .two {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
    gap: var(--space-5);
  }
</style>
