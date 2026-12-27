<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { number, plural } from "./format";
  import Icon from "./Icon.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";
  import BundleRename from "./BundleRename.svelte";
  import { provenance } from "./settings-presenter";
  import type { SettingsBundle } from "./settings-presenter";
  let {
    bundle,
    action,
    busy = false,
    managing = false,
    hidden = false,
  }: {
    bundle: SettingsBundle;
    action: (path: keyof import("./client").PostResponses, body: unknown) => Promise<void>;
    busy?: boolean;
    managing?: boolean;
    hidden?: boolean;
  } = $props();
  let enabled = $state(true),
    writable = $state(false),
    removing = $state(false);
  let heading = $state<HTMLElement>();
  // Managing the bundle moves focus to its heading, once it is drawn.
  $effect(() => {
    if (managing) heading?.focus({ preventScroll: true });
  });
  const writableKind = $derived(["filesystem", "git"].includes(bundle.kind));
  // The bundle as read again (after a save, or a refresh) is what its settings form starts from; this runs before the
  // page updates, so the form is never drawn with the settings of the bundle before.
  $effect.pre(() => {
    enabled = bundle.enabled;
    writable = bundle.writableSetting ?? bundle.kind === "filesystem";
  });
  const counts = $derived(
    Object.entries(bundle.byType ?? {})
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1]),
  );
  const total = $derived(counts.reduce((sum, [, count]) => sum + count, 0));
  async function save() {
    await action("/bundles/settings", {
      bundle: bundle.name,
      enabled,
      ...(writableKind ? { writable } : {}),
    });
  }
</script>

<article
  class="bundle-card"
  class:bundle-management={managing}
  {hidden}
  aria-label={managing ? `Manage bundle ${bundle.name}` : `Bundle ${bundle.name}`}
>
  {#if managing}
    <PageHeader
      level={2}
      title={bundle.name}
      crumbs={[{ label: "Bundles", href: appHref("/settings/bundles") }]}
      bind:heading
    >
      {#snippet actions()}<a
          class="btn btn-secondary"
          href={appHref(`/library/search?bundle=${encodeURIComponent(bundle.name)}`)}
          aria-label={`Browse ${bundle.name} assets`}>Browse assets</a
        >{/snippet}
      <span class="mono wrap">{bundle.path ?? bundle.source?.locator ?? "No folder"}</span>
      <span>Adapter: {bundle.adapter}{bundle.detected ? " (found by akm)" : ""}</span>
      {#if bundle.root !== "."}<span>Root: {bundle.root}</span>{/if}
    </PageHeader>
    <BundleRename bundle={bundle.name} {action} disabled={busy} />
    <form
      class="bundle-settings"
      onsubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div class="setting-row">
        <label class="check-label"><input type="checkbox" bind:checked={enabled} disabled={busy} /> Enabled</label>
        <p class="muted">
          {bundle.default ? "Choose another default bundle before you turn this one off." : "akm reads this bundle."}
        </p>
      </div>
      <div class="setting-row">
        <label class="check-label"
          ><input type="checkbox" bind:checked={writable} disabled={busy || !writableKind} /> Writable</label
        >
        <p class="muted">akm can save changes in this bundle.</p>
      </div>
      <div class="manage-save">
        <p class="muted small">{provenance(bundle.settingsSource)}</p>
        <button disabled={busy}>Save {bundle.name} settings</button>
      </div>
    </form>
    <section class="bundle-maintenance">
      <div>
        <h3>Update</h3>
        <p class="muted">Gets the newest files and rebuilds the search index.</p>
      </div>
      <button class="btn-secondary" disabled={busy} onclick={() => action("/bundles/update", { bundle: bundle.name })}
        ><Icon name="refresh" /> Update {bundle.name}</button
      >
    </section>
    <section class="bundle-removal">
      <div>
        <h3>Remove</h3>
        <p class="muted">akm stops using this bundle.</p>
      </div>
      <button class="btn-delete" disabled={busy} onclick={() => (removing = true)}>Remove {bundle.name}…</button>
      <ConfirmDialog
        bind:open={removing}
        title={`Remove ${bundle.name}?`}
        confirm="Remove bundle"
        cancel="Keep bundle"
        danger
        onconfirm={() => action("/bundles/remove", { bundle: bundle.name, confirm: true })}
      >
        <p>
          {bundle.kind === "filesystem"
            ? "Your files stay where they are. You can add the bundle again."
            : "The copy akm downloaded is deleted. You can add the bundle again."}
        </p>
      </ConfirmDialog>
    </section>
  {:else}
    <header class="card-head">
      <div class="bundle-title">
        <h3>{bundle.name}</h3>
        <a
          class="btn btn-secondary"
          href={appHref(`/settings/bundles?manage=${encodeURIComponent(bundle.name)}`)}
          aria-label={`Manage ${bundle.name}`}><Icon name="sliders" /> Manage</a
        >
      </div>
      <div class="badges">
        {#if bundle.default}<span class="badge">Default</span>{/if}{#if !bundle.enabled}<span
            class="badge"
            data-tone="warn">Disabled</span
          >{/if}{#if !bundle.writable}<span class="badge">Read only</span>{/if}{#if !bundle.exists}<span
            class="badge"
            data-tone="fail">Folder missing</span
          >{/if}
      </div>
    </header>
    <dl class="bundle-facts">
      <dt>Path</dt>
      <dd class="mono wrap">{bundle.path ?? "No data"}</dd>
      {#if bundle.source && bundle.source.locator !== bundle.path}<dt>Source</dt>
        <dd class="mono wrap">{bundle.source.locator}</dd>{/if}
      {#if bundle.version}<dt>Version</dt>
        <dd>{bundle.version}</dd>{/if}
      <dt>Assets</dt>
      <dd>{number(bundle.itemCount)}</dd>
    </dl>
    {#if total}<div
        class="stacked-bar"
        role="img"
        aria-label={counts.map(([name, count]) => `${name}: ${count}`).join(", ")}
      >
        {#each counts as [name, count], i}<span
            class={`series-${(i % 6) + 1}`}
            style={`flex:${count}`}
            title={`${name}: ${count}`}
          ></span>{/each}
      </div>
      <ul class="bundle-counts">
        {#each counts as [name, count]}<li>{name} <strong>{count}</strong></li>{/each}
      </ul>{:else}<p class="muted">No assets yet.</p>{/if}
    {#if bundle.git?.error}<ErrorBlock title="Git could not be read" error={bundle.git.error} />{:else if bundle.git}<h4
      >
        Git
      </h4>
      <dl class="bundle-facts">
        <dt>Branch</dt>
        <dd>{bundle.git.branch ?? "No branch"}</dd>
        {#if bundle.git.upstream}<dt>Remote</dt>
          <dd class="wrap">
            {bundle.git.upstream}{bundle.git.ahead ? `, ${bundle.git.ahead} ahead` : ""}{bundle.git.behind
              ? `, ${bundle.git.behind} behind`
              : ""}
          </dd>{/if}
        <dt>To commit</dt>
        <dd>
          {bundle.git.uncommitted === null || bundle.git.uncommitted === undefined
            ? "No data"
            : bundle.git.uncommitted === 0
              ? "Nothing"
              : plural(bundle.git.uncommitted, "file")}
        </dd>
        <dt>Last commit</dt>
        <dd>
          {#if bundle.git.lastCommit}{bundle.git.lastCommit.subject}
            <span class="muted"><Time value={bundle.git.lastCommit.time} /></span>{:else}No commits{/if}
        </dd>
      </dl>{/if}
    <footer class="bundle-actions">
      <a
        href={appHref(`/library/search?bundle=${encodeURIComponent(bundle.name)}`)}
        aria-label={`Browse ${bundle.name} assets`}>Browse assets <Icon name="arrow-right" /></a
      >
    </footer>
  {/if}
</article>

<style>
  .bundle-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    width: 100%;
  }
  .bundle-title h3 {
    flex: 1;
    margin: 0;
    overflow-wrap: anywhere;
  }
  .bundle-title a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
  }
  .bundle-card {
    min-width: 0;
    background: var(--surface);
    padding: var(--space-5);
    border-radius: var(--radius);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .card-head {
    flex-wrap: wrap;
    gap: var(--space-2) var(--space-3);
  }
  .card-head h3 {
    flex-basis: 100%;
    font-size: var(--text-l);
  }
  .bundle-facts {
    display: grid;
    grid-template-columns: minmax(5rem, 0.25fr) minmax(0, 1fr);
    gap: var(--space-2) var(--space-4);
    font-size: var(--text-s);
    margin: 0;
  }
  .bundle-facts dt {
    color: var(--muted);
  }
  .bundle-facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .bundle-counts {
    display: flex;
    flex-wrap: wrap;
    list-style: none;
    gap: var(--space-1) var(--space-4);
    padding: 0;
    margin: 0;
    font-size: var(--text-s);
  }
  .stacked-bar {
    height: 6px;
    display: flex;
    overflow: hidden;
    border-radius: var(--radius-xs);
  }
  .bundle-card h4 {
    margin: var(--space-1) 0 0;
  }
  .bundle-card > p {
    margin: 0;
  }
  .bundle-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    margin-top: auto;
    padding-top: var(--space-2);
  }
  .bundle-actions a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }
  .bundle-management {
    max-width: var(--reading-max);
    padding: 0;
    gap: var(--space-5);
    background: none;
  }
  .bundle-settings {
    display: grid;
    gap: var(--space-5);
    margin: 0;
  }
  .setting-row p {
    margin: var(--space-2) 0 0;
    font-size: var(--text-s);
    max-width: 65ch;
  }
  .check-label {
    align-items: center;
  }
  .manage-save {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-5);
    padding-top: var(--space-2);
  }
  .manage-save p {
    margin: 0;
    max-width: 45ch;
  }
  .bundle-maintenance,
  .bundle-removal {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-4) var(--space-5);
    border-top: 1px solid var(--border);
    padding-top: var(--space-5);
    margin: 0;
  }
  .bundle-maintenance h3,
  .bundle-removal h3 {
    font-size: var(--text-m);
  }
  .bundle-maintenance p,
  .bundle-removal p {
    font-size: var(--text-s);
    margin: var(--space-2) 0 0;
    max-width: 55ch;
  }
  @media (width < 48rem) {
    .bundle-card {
      padding: var(--space-4);
    }
    .manage-save {
      align-items: start;
      flex-direction: column;
    }
    .bundle-facts {
      grid-template-columns: 5rem minmax(0, 1fr);
    }
    .bundle-actions {
      flex-wrap: wrap;
    }
  }
</style>
