<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { tick, untrack } from "svelte";
  import { ApiError, apiPost } from "./client";
  import { number, plural } from "./format";
  import { commitMessage, type Uncommitted } from "./library-files-model";
  import PushFailed from "./PushFailed.svelte";
  import { showToast } from "./state/toasts.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Field from "./ui/Field.svelte";
  let {
    changes,
    onDone,
    onCancel,
  }: {
    /** What akm would commit now, read as this opens. */
    changes: Uncommitted;
    onDone: () => void;
    onCancel: () => void;
  } = $props();
  let open = $state(true),
    message = $state(untrack(() => commitMessage(changes))),
    asked = $state(false),
    /** Why the new commit stays here, when akm could not push it. */
    unsent = $state.raw<ApiError | null>(null);
  const files = $derived(changes.uncommittedFiles);
  /** Env and secret files that this commit would put into Git. */
  const held = $derived(files.filter((file) => file.protected && file.change !== "deleted").map((file) => file.path));
  const total = $derived(changes.uncommitted ?? files.length);
  const words = { added: "Added", modified: "Modified", deleted: "Deleted" };

  async function commit() {
    asked = true;
    if (!message.trim()) return false;
    const result = await apiPost("/bundles/commit", { bundle: changes.name, message });
    const left = result.partiallyStaged ?? [],
      detail = leftOut(left),
      failure = result.publication && result.reason ? new ApiError(result.reason, result.publication) : null;
    if (!result.committed)
      showToast({
        kind: "warning",
        title: "Nothing was committed",
        detail: failure ? detail : (result.reason ?? detail),
      });
    else if (detail || !failure) {
      const title = `${plural(total - left.length, "file")} committed${result.pushed ? " and pushed" : ""}`;
      showToast(detail ? { kind: "warning", title, detail } : { title });
    }
    if (!failure) return onDone();
    // Closed before the next dialog opens: focus then goes back to the control that opened this one.
    open = false;
    await tick();
    unsent = failure;
  }
  /** The suggested message is selected as the dialog opens, so that typing replaces it. */
  function selectOnce(input: HTMLInputElement) {
    input.addEventListener("focus", () => input.select(), { once: true });
  }
  const leftOut = (paths: string[]) =>
    paths.length ? `Left out because only part of the change is staged in Git: ${paths.join(", ")}` : "";
</script>

<ConfirmDialog
  bind:open
  wide
  title={`Commit changes in ${changes.name}`}
  confirm={`Commit ${plural(total, "file")}`}
  onconfirm={commit}
  oncancel={onCancel}
>
  <Field label="Message" error={asked && !message.trim() ? "Enter a message." : ""}>
    {#snippet children(field)}<input
        {...field}
        bind:value={message}
        {@attach selectOnce}
        required
        autocomplete="off"
        maxlength="200"
      />{/snippet}
  </Field>
  {#if held.length}<p class="notice notice-warn">
      This commit includes environment files or secrets: {held.slice(0, 3).join(", ")}{held.length > 3
        ? ` and ${number(held.length - 3)} more`
        : ""}
    </p>{/if}
  <!-- A long list scrolls inside the dialog, so it takes focus: the arrow keys then scroll it. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="files" role="region" aria-label="Files to commit" tabindex="0">
    <ul class="plain">
      {#each files as file (file.path + file.change)}<li>
          <span class="path">{file.path}</span>
          <span class="change" data-change={file.change}>{words[file.change]}</span>
        </li>{/each}
      {#if total > files.length}<li class="change">and {plural(total - files.length, "more file")}</li>{/if}
    </ul>
  </div>
  {#if changes.publishes}<p class="muted">
      The commit is also pushed{changes.upstream ? ` to ${changes.upstream}` : ""}.
    </p>{/if}
</ConfirmDialog>
{#if unsent}<PushFailed bundle={changes.name} error={unsent} {onDone} onCancel={onDone} />{/if}

<style>
  .files {
    max-block-size: min(22rem, 40vh);
    margin-block-start: var(--space-4);
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
  }
  .files:focus-visible {
    outline-offset: -2px;
  }
  li {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-4);
    padding: var(--space-1) var(--space-3);
  }
  li + li {
    border-block-start: 1px solid var(--border);
  }
  .path {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  .change {
    flex: none;
    color: var(--muted);
    font-size: var(--text-xs);
  }
  .change[data-change="deleted"] {
    color: var(--fail);
  }
  p {
    margin: var(--space-3) 0 0;
    overflow-wrap: anywhere;
  }
</style>
