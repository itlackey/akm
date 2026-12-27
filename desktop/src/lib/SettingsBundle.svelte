<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref, date } from "./client";
  import Icon from "./Icon.svelte";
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
    confirm = $state(false),
    removing = $state(false);
  let heading = $state<HTMLHeadingElement>();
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
    <header class="manage-heading">
      <div>
        <h2 tabindex="-1" bind:this={heading}>Manage {bundle.name}</h2>
        <p class="muted">{bundle.path ?? bundle.source?.locator ?? "Source path unavailable"}</p>
        <p class="muted">
          Adapter: {bundle.adapter}{bundle.detected ? " (detected)" : ""}{bundle.root === "."
            ? ""
            : ` · Root: ${bundle.root}`}
        </p>
      </div>
      <a
        href={appHref(`/library/search?bundle=${encodeURIComponent(bundle.name)}`)}
        aria-label={`Browse ${bundle.name} assets`}>Browse assets <Icon name="arrow-right" size={16} /></a
      >
    </header>
    <BundleRename bundle={bundle.name} {action} disabled={busy} />
    <form
      class="bundle-settings"
      onsubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div class="setting-row">
        <label class="check-label"
          ><input type="checkbox" role="switch" class="switch" bind:checked={enabled} disabled={busy} /> Enabled</label
        >
        <p class="muted">Include this bundle in AKM. Choose another default before disabling the default bundle.</p>
      </div>
      <div class="setting-row">
        <label class="check-label"
          ><input
            type="checkbox"
            role="switch"
            class="switch"
            bind:checked={writable}
            disabled={busy || !writableKind}
          /> Writable</label
        >
        <p class="muted">Allow supported AKM writes.</p>
      </div>
      <div class="manage-save">
        <p class="muted small">{provenance(bundle.settingsSource)}. Saving creates a local override.</p>
        <button disabled={busy}>Save {bundle.name} settings</button>
      </div>
    </form>
    <section class="bundle-maintenance">
      <div>
        <h3>Refresh the bundle</h3>
        <p class="muted">Use AKM’s update process to synchronize and rebuild this bundle’s index.</p>
      </div>
      <button class="btn-secondary" disabled={busy} onclick={() => action("/bundles/update", { bundle: bundle.name })}
        ><Icon name="refresh" size={16} /> Update / reindex {bundle.name}</button
      >
    </section>
    <section class="bundle-removal">
      <div>
        <h3>Unregister this bundle</h3>
        <p class="muted">Remove it from AKM’s configured sources.</p>
      </div>
      {#if !removing}<button
          class="quiet danger-action"
          onclick={() => {
            removing = true;
            confirm = false;
          }}>Unregister {bundle.name}…</button
        >{:else}<form
          class="removal-confirmation"
          onsubmit={(event) => {
            event.preventDefault();
            void action("/bundles/remove", { bundle: bundle.name, confirm });
          }}
        >
          <p>
            Registration and managed installed cache may be removed. Filesystem source files remain on disk. This is not
            a generic source-file delete.
          </p>
          <label class="check-label"
            ><input type="checkbox" bind:checked={confirm} required /> Remove {bundle.name} registration</label
          >
          <div class="btn-row">
            <button type="button" class="btn-secondary" disabled={busy} onclick={() => (removing = false)}
              >Keep bundle</button
            ><button class="btn-danger" disabled={busy || !confirm}>Confirm removal</button>
          </div>
        </form>{/if}
    </section>
  {:else}
    <header class="card-head">
      <div class="bundle-title">
        <h3>{bundle.name}</h3>
        <a
          class="btn btn-secondary"
          href={appHref(`/settings/bundles?manage=${encodeURIComponent(bundle.name)}`)}
          aria-label={`Manage ${bundle.name}`}><Icon name="sliders" size={16} /> Manage</a
        >
      </div>
      <div class="bundle-badges">
        <span class="badge">{bundle.kind}</span>{#if bundle.default}<span class="badge">Default</span>{/if}<span
          class="badge">{bundle.enabled ? "Enabled" : "Disabled"}</span
        ><span class="badge">{bundle.writable ? "Writable" : "Read-only"}</span>{#if !bundle.exists}<span
            class="badge badge-fail">Missing source</span
          >{/if}
      </div>
    </header>
    <dl class="bundle-facts">
      <dt>Path</dt>
      <dd class="mono wrap">{bundle.path ?? "Not available"}</dd>
      <dt>Source</dt>
      <dd class="wrap">
        {bundle.source?.locator ?? "Not available"} <span class="muted">({bundle.source?.kind ?? "Unknown"})</span>
      </dd>
      <dt>Version</dt>
      <dd>{bundle.version ?? "Not recorded"}</dd>
      <dt>Indexed assets</dt>
      <dd>{bundle.itemCount}</dd>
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
      </ul>{:else}<p class="muted">No indexed assets.</p>{/if}
    <h4>Git status</h4>
    {#if bundle.git?.error}<p class="notice notice-warn" role="alert">
        Git could not be read: {bundle.git.error}
      </p>{:else if bundle.git}<dl class="bundle-facts">
        <dt>Branch</dt>
        <dd>{bundle.git.branch ?? "Detached HEAD"}</dd>
        <dt>Upstream</dt>
        <dd class="wrap">
          {bundle.git.upstream === null
            ? "No upstream"
            : `${bundle.git.upstream} · ${bundle.git.ahead} ahead / ${bundle.git.behind} behind`}
        </dd>
        <dt>Uncommitted</dt>
        <dd>
          {bundle.git.uncommitted === null || bundle.git.uncommitted === undefined
            ? "Unknown: akm could not list the changes"
            : bundle.git.uncommitted === 0
              ? "Clean"
              : `${bundle.git.uncommitted} ${bundle.git.uncommitted === 1 ? "file" : "files"}`}
        </dd>
        <dt>Last commit</dt>
        <dd>
          {#if bundle.git.lastCommit}<code>{bundle.git.lastCommit.sha.slice(0, 8)}</code> · {date(
              bundle.git.lastCommit.time,
            )}
            <p>{bundle.git.lastCommit.subject}</p>{:else}No commits{/if}
        </dd>
      </dl>{:else}<p class="muted">Not a Git repository.</p>{/if}
    <footer class="bundle-actions">
      <a
        href={appHref(`/library/search?bundle=${encodeURIComponent(bundle.name)}`)}
        aria-label={`Browse ${bundle.name} assets`}>Browse assets <Icon name="arrow-right" size={16} /></a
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
  .bundle-badges {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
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
  .bundle-facts p {
    margin: var(--space-1) 0;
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
  .bundle-actions a,
  .manage-heading > a {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }
  .bundle-management {
    max-width: 900px;
    padding: var(--space-5) var(--space-6);
    gap: var(--space-5);
  }
  .manage-heading {
    display: flex;
    justify-content: space-between;
    align-items: start;
    gap: var(--space-5);
  }
  .manage-heading h2 {
    font-size: var(--text-title);
    margin: 0;
  }
  .manage-heading h2:focus {
    outline: 0;
  }
  .manage-heading p {
    margin: var(--space-2) 0 0;
    overflow-wrap: anywhere;
    font-size: var(--text-s);
  }
  .manage-heading > a {
    flex: none;
    font-size: var(--text-s);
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
  .danger-action {
    color: var(--fail);
  }
  .removal-confirmation {
    flex-basis: 100%;
    display: grid;
    gap: var(--space-4);
  }
  .removal-confirmation .btn-row {
    justify-content: flex-end;
  }
  .badge-fail {
    color: var(--fail);
  }
  @media (width < 48rem) {
    .bundle-card,
    .bundle-management {
      padding: var(--space-4);
    }
    .manage-heading,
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
