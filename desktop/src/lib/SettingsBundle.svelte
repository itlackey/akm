<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import { apiPost, appHref } from "./client";
  import { number, plural } from "./format";
  import Icon from "./Icon.svelte";
  import { explain } from "./messages";
  import { wayOn } from "./navigation";
  import type { SettingsBundle } from "./settings-presenter";
  import type { gitOf } from "./state/library.svelte";
  import { showToast } from "./state/toasts.svelte";
  import { bundleRemoved } from "./state/workspace.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";

  let {
    bundle,
    git: answer,
    crumbs,
    reload,
    children,
  }: {
    bundle: SettingsBundle;
    /** What git says of it, for one that is in Git. */
    git: ReturnType<typeof gitOf>;
    crumbs: { label: string; href: string }[];
    reload: () => Promise<void>;
    /** Its settings. */
    children: Snippet;
  } = $props();
  let updating = $state(false),
    failure = $state<unknown>(null),
    removing = $state(false);

  const counts = $derived(
    Object.entries(bundle.byType ?? {})
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([type, count]) => `${type} ${number(count)}`)
      .join(", "),
  );
  const gitError = $derived(answer?.error ?? answer?.current?.error);
  const git = $derived(gitError ? null : answer?.current);
  /** Commits that origin does not have yet, where akm may push them. */
  const toPush = $derived((bundle.writable && git?.ahead) || 0);

  let left = false;
  onDestroy(() => (left = true));
  async function update() {
    if (updating) return;
    const { name } = bundle;
    updating = true;
    failure = null;
    try {
      await apiPost("/bundles/update", { bundle: name });
      showToast({ title: `Bundle “${name}” updated` });
      await reload();
    } catch (error) {
      // A download takes long enough to go elsewhere meanwhile.
      if (left) showToast({ kind: "error", title: `Bundle “${name}” not updated`, detail: explain(error).message });
      else failure = error;
    } finally {
      updating = false;
    }
  }
  async function remove() {
    const { name } = bundle;
    const goOn = wayOn();
    await apiPost("/bundles/remove", { bundle: name, confirm: true });
    await goOn("/settings/bundles");
    bundleRemoved(name);
    showToast({ title: `Bundle “${name}” removed` });
    void reload();
  }
</script>

<PageHeader level={2} title={bundle.name} {crumbs}>
  {#snippet actions()}
    <button
      type="button"
      class="btn-secondary"
      aria-disabled={updating}
      title="Gets the latest files and refreshes search"
      onclick={update}><Icon name="refresh" />{updating ? "Updating…" : "Update"}</button
    >
    <button type="button" class="btn-quiet btn-delete" onclick={() => (removing = true)}
      ><Icon name="trash" />Remove bundle…</button
    >
  {/snippet}
  {#if bundle.default && bundle.name !== "default"}<span class="badge">Default</span>{/if}
  {#if !bundle.enabled}<span class="badge" data-tone="warn">Turned off</span>{/if}
  {#if bundle.exists && !bundle.writable}<span class="badge">Read only</span>{/if}
  {#if updating}<span role="status" class="sr-only">Updating…</span>{/if}
</PageHeader>
{#if failure}<ErrorBlock title="The bundle was not updated" error={failure} retry={update} />{/if}

{#if !bundle.exists}<Notice tone="warn" title="The folder is missing"
    ><p>akm cannot read this bundle until the folder is back, or you remove the bundle and add it again.</p></Notice
  >{/if}
{#if gitError}<ErrorBlock title="Git could not be read" error={gitError} retry={() => answer?.refresh()} />{/if}

{@render children()}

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
    {number(bundle.itemCount)}
    {#if bundle.enabled && bundle.itemCount}<a
        href={appHref(`/library/search?bundle=${encodeURIComponent(bundle.name)}`)}>Browse assets</a
      >{/if}
    {#if counts}<span class="muted counts">{counts}</span>{/if}
  </dd>
  {#if git}
    <dt>Git branch</dt>
    <dd>
      {git.branch ?? "No branch"}{#if git.upstream}<span class="muted counts"
          >{git.upstream}{git.ahead && !toPush ? `, ${git.ahead} ahead` : ""}{git.behind
            ? `, ${git.behind} behind`
            : ""}</span
        >{/if}
    </dd>
    <dt>To commit</dt>
    <dd>
      {#if git.uncommitted}{plural(git.uncommitted, "file")}
        <a href={appHref(`/library/files?bundle=${encodeURIComponent(bundle.name)}`)}>Open in Files</a>
      {:else}{git.uncommitted === 0 ? "Nothing" : "No data"}{/if}
    </dd>
    {#if toPush}<dt>To push</dt>
      <dd>
        {plural(toPush, "commit")}
        {#if !git.uncommitted}<a href={appHref(`/library/files?bundle=${encodeURIComponent(bundle.name)}`)}
            >Open in Files</a
          >{/if}
      </dd>{/if}
    <dt>Last commit</dt>
    <dd>
      {#if git.lastCommit}{git.lastCommit.subject}
        <span class="muted"><Time value={git.lastCommit.time} /></span>{:else}None yet{/if}
    </dd>
  {/if}
</dl>

<ConfirmDialog
  bind:open={removing}
  title={`Remove ${bundle.name}?`}
  confirm="Remove bundle"
  cancel="Keep bundle"
  danger
  onconfirm={remove}
>
  <p>
    akm will stop using it. {bundle.kind === "filesystem"
      ? "Your files stay where they are."
      : "The copy akm downloaded is deleted."} You can add the bundle again.
  </p>
</ConfirmDialog>

<style>
  .kv {
    margin-block-start: var(--space-6);
  }
  .counts {
    display: block;
  }
</style>
