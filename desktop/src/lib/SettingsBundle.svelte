<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { apiPost, appHref, type PostResponses } from "./client";
  import { number, plural } from "./format";
  import BundleRename from "./BundleRename.svelte";
  import { navigate } from "./navigation";
  import type { SettingsBundle } from "./settings-presenter";
  import { showToast } from "./state/toasts.svelte";
  import { workspace } from "./state/workspace.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";

  let {
    bundle,
    crumbs,
    reload,
    rename,
  }: {
    bundle: SettingsBundle;
    crumbs: { label: string; href: string }[];
    reload: () => Promise<void>;
    rename: (name: string) => Promise<void>;
  } = $props();
  const LIST = "/settings/bundles";
  const saved = $derived({ enabled: bundle.enabled, writable: bundle.writableSetting ?? bundle.kind === "filesystem" });
  // The form starts from the bundle as read and keeps what the person changed when it is read again.
  let enabled = $state(untrack(() => saved.enabled)),
    writable = $state(untrack(() => saved.writable)),
    busy = $state(""),
    failure = $state<{ at: string; title: string; error: unknown } | null>(null),
    removing = $state(false);

  /** akm writes only to a folder or a Git bundle; the others are copies it downloads. */
  const canWrite = $derived(["filesystem", "git"].includes(bundle.kind));
  const dirty = $derived(enabled !== saved.enabled || (canWrite && writable !== saved.writable));
  $effect(() => {
    workspace.guard.dirty = dirty && busy !== "settings";
    workspace.guard.what = `Your changes to “${bundle.name}” have not been saved.`;
  });
  onDestroy(() => {
    workspace.guard.dirty = false;
  });
  const counts = $derived(
    Object.entries(bundle.byType ?? {})
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([type, count]) => `${type} ${number(count)}`)
      .join(", "),
  );
  const inherited = $derived(
    bundle.settingsSource?.startsWith("extends:") ? bundle.settingsSource.slice("extends:".length) : "",
  );
  const git = $derived(bundle.git && !bundle.git.error ? bundle.git : null);

  /** One change at a time; a failure is shown where it was started. */
  async function run(at: string, title: string, path: keyof PostResponses, body: unknown, receipt: string) {
    if (busy) return;
    busy = at;
    failure = null;
    try {
      await apiPost(path, body);
      await reload();
      showToast({ title: receipt });
    } catch (error) {
      failure = { at, title, error };
    } finally {
      busy = "";
    }
  }
  const save = () =>
    dirty &&
    run(
      "settings",
      "The change was not saved",
      "/bundles/settings",
      { bundle: bundle.name, enabled, ...(canWrite ? { writable } : {}) },
      `Bundle “${bundle.name}” saved`,
    );
  async function remove() {
    const { name } = bundle;
    await apiPost("/bundles/remove", { bundle: name, confirm: true });
    // Its settings went with it.
    workspace.guard.dirty = false;
    await navigate(LIST, true);
    showToast({ title: `Bundle “${name}” removed` });
    await reload();
  }
</script>

{#snippet failed(at: string)}{#if failure?.at === at}<ErrorBlock
      title={failure.title}
      error={failure.error}
    />{/if}{/snippet}

<PageHeader level={2} title={bundle.name} {crumbs}>
  {#snippet actions()}<a
      class="btn btn-secondary"
      href={appHref(`/library/search?bundle=${encodeURIComponent(bundle.name)}`)}>Browse assets</a
    >{/snippet}
</PageHeader>

{#if !bundle.exists}<Notice tone="warn" title="The folder is missing"
    ><p>akm cannot read this bundle until the folder is back, or you remove the bundle and add it again.</p></Notice
  >{/if}
{#if bundle.git?.error}<ErrorBlock title="Git could not be read" error={bundle.git.error} />{/if}

<dl class="kv">
  <dt>Folder</dt>
  <dd class="mono">{bundle.path ?? "Not recorded"}</dd>
  {#if bundle.source && bundle.source.locator !== bundle.path}<dt>Source</dt>
    <dd class="mono">{bundle.source.locator}</dd>{/if}
  {#if bundle.version}<dt>Version</dt>
    <dd>{bundle.version}</dd>{/if}
  {#if bundle.root !== "."}<dt>Content folder</dt>
    <dd class="mono">{bundle.root}</dd>{/if}
  {#if bundle.adapter !== "akm"}<dt>Format</dt>
    <dd>{bundle.adapter}</dd>{/if}
  <dt>Assets</dt>
  <dd>
    {number(bundle.itemCount)}{#if counts}<span class="muted counts">{counts}</span>{/if}
  </dd>
  {#if git}
    <dt>Git branch</dt>
    <dd>
      {git.branch ?? "No branch"}{#if git.upstream}<span class="muted counts"
          >{git.upstream}{git.ahead ? `, ${git.ahead} ahead` : ""}{git.behind ? `, ${git.behind} behind` : ""}</span
        >{/if}
    </dd>
    <dt>To commit</dt>
    <dd>
      {#if git.uncommitted}{plural(git.uncommitted, "file")}
        <a href={appHref(`/library/files?bundle=${encodeURIComponent(bundle.name)}`)}>Open in Files</a>
      {:else}{git.uncommitted === 0 ? "Nothing" : "No data"}{/if}
    </dd>
    <dt>Last commit</dt>
    <dd>
      {#if git.lastCommit}{git.lastCommit.subject}
        <span class="muted"><Time value={git.lastCommit.time} /></span>{:else}None yet{/if}
    </dd>
  {/if}
</dl>

<form
  aria-label="Settings of {bundle.name}"
  onsubmit={(event) => {
    event.preventDefault();
    void save();
  }}
>
  <div>
    <label class="check-label">
      <input
        type="checkbox"
        bind:checked={enabled}
        disabled={bundle.default && bundle.enabled}
        aria-describedby={bundle.default ? "bundle-enabled-hint" : undefined}
      /> akm uses this bundle</label
    >
    {#if bundle.default && bundle.enabled}<p class="field-hint check-hint" id="bundle-enabled-hint">
        It is the default bundle. <a href={appHref("/settings/config")}>Choose another one</a> before you turn it off.
      </p>{/if}
  </div>
  <div>
    <label class="check-label">
      <input
        type="checkbox"
        bind:checked={writable}
        disabled={!canWrite}
        aria-describedby={canWrite ? undefined : "bundle-writable-hint"}
      /> akm can change files in this bundle</label
    >
    {#if !canWrite}<p class="field-hint check-hint" id="bundle-writable-hint">
        akm downloads this bundle, so it cannot be changed here.
      </p>{/if}
  </div>
  {#if inherited}<p class="field-hint">These come from {inherited}. Saving makes a copy of them here.</p>{/if}
  {@render failed("settings")}
  <div class="btn-row at-end">
    <button aria-disabled={!dirty || !!busy}>{busy === "settings" ? "Saving…" : "Save changes"}</button>
  </div>
</form>

<div class="rows">
  <BundleRename bundle={bundle.name} {rename} disabled={!!busy} unsaved={dirty} />
  <section class="row" aria-labelledby="bundle-update">
    <div>
      <h3 id="bundle-update">Update</h3>
      <p class="field-hint" id="bundle-update-hint">Get the latest files and refresh search.</p>
    </div>
    <button
      class="btn-secondary"
      aria-disabled={!!busy}
      aria-describedby="bundle-update-hint"
      onclick={() =>
        run(
          "update",
          "The bundle was not updated",
          "/bundles/update",
          { bundle: bundle.name },
          `Bundle “${bundle.name}” updated`,
        )}>{busy === "update" ? "Updating…" : "Update"}</button
    >
    {@render failed("update")}
  </section>
  <section class="row" aria-labelledby="bundle-remove">
    <div>
      <h3 id="bundle-remove">Remove</h3>
      <p class="field-hint">
        akm will stop using this bundle{canWrite && bundle.kind === "filesystem"
          ? ". Your files stay on disk."
          : ", and the copy it downloaded is deleted."}
      </p>
    </div>
    <button class="btn-delete" aria-disabled={!!busy} onclick={() => !busy && (removing = true)}>Remove…</button>
    <ConfirmDialog
      bind:open={removing}
      title={`Remove ${bundle.name}?`}
      confirm="Remove bundle"
      cancel="Keep bundle"
      danger
      onconfirm={remove}
    >
      <p>
        {bundle.kind === "filesystem"
          ? "Your files stay where they are. You can add the bundle again."
          : "The copy akm downloaded is deleted. You can add the bundle again."}
      </p>
    </ConfirmDialog>
  </section>
</div>

<style>
  .counts {
    display: block;
  }
  form {
    display: grid;
    gap: var(--space-3);
    margin-block: var(--space-6);
    padding-block-start: var(--space-5);
    border-block-start: 1px solid var(--border);
  }
  .btn-row {
    margin-block-start: var(--space-2);
  }
  /* Rename (its own component), Update and Remove: one row each, the button at the end. */
  .rows :global(.row) {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-2) var(--space-5);
    margin: 0;
    padding-block: var(--space-4);
    border-block-start: 1px solid var(--border);
  }
  .rows :global(.row h3) {
    margin: 0;
    font-size: var(--text-s);
  }
  .rows :global(.row > :is(form, .notice)) {
    grid-column: 1 / -1;
    margin: 0;
  }
</style>
