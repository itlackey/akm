<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { shown } from "./answers.svelte";
  import { apiPost } from "./client";
  import { explain } from "./messages";
  import { ancestorPaths, directoryKey, keepEnding, nameProblem, parentPath } from "./library-files-model";
  import type { FileActionResult, FileRequest, TreeNode } from "./library-files-model";
  import { FileTreeState } from "./file-tree-state.svelte";
  import FileTree from "./FileTree.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Field from "./ui/Field.svelte";
  let {
    request,
    bundles,
    onDone,
    onCancel,
  }: {
    request: FileRequest;
    bundles: string[];
    onDone: (request: FileRequest, result: FileActionResult, destination: { bundle: string; path: string }) => void;
    onCancel: () => void;
  } = $props();
  const tree = new FileTreeState();
  // What akm will copy, said before it happens: a skill's manifest copies as the skill's folder.
  const copiesAs = $derived(
    request.kind === "copy" && request.actions.copy.allowed ? request.actions.copy.as : undefined,
  );
  let open = $state(true),
    destination = $state(untrack(() => request.destination)),
    name = $state(untrack(() => copiesAs?.split("/").at(-1) ?? request.name)),
    asked = $state(false),
    focused = $state(""),
    picker = $state<HTMLElement>();
  const key = $derived(directoryKey(destination.bundle, destination.path));
  const listing = $derived(tree.listings.get(key));
  const own = $derived(
    request.kind === "copy"
      ? request.actions.copy
      : request.kind === "delete"
        ? request.actions.delete
        : request.actions.move,
  );
  // akm's sentence for what stops this: the entry, then the folder it goes into.
  const refusal = $derived(
    !own.allowed
      ? own.reason
      : request.kind !== "delete" && listing && !listing.place.allowed
        ? listing.place.reason
        : "",
  );
  // Where it already is, under the name it already has: there is nothing to do until another place is chosen.
  const unmoved = $derived(
    request.kind !== "delete" &&
      destination.bundle === request.bundle &&
      destination.path === parentPath(copiesAs ?? request.path) &&
      (request.kind !== "copy" || name === (copiesAs ?? request.path).split("/").at(-1)),
  );
  const title = $derived(
    {
      move: `Move ${request.name}`,
      copy: `Copy ${request.name}`,
      drop: `Move ${request.name} into ${destination.path.split("/").at(-1) || destination.bundle}?`,
      delete: `Delete ${request.name}?`,
    }[request.kind],
  );
  onMount(async () => {
    if (request.kind === "delete") return;
    focused = key;
    const { bundle, path: folder } = request.destination;
    tree.expand(...ancestorPaths(folder).map((path) => directoryKey(bundle, path)));
    await shown(...tree.way(bundle, folder));
    await tick();
    picker?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "center" });
  });
  function choose(node: TreeNode) {
    if (node.kind !== "directory") return;
    destination = { bundle: node.bundle, path: node.path };
    void tree.read(node.bundle, node.path);
  }
  async function confirm() {
    asked = true;
    if (request.kind === "copy" && nameProblem(name)) return false;
    // A skill copies as its folder; a file keeps its ending, which makes it an asset.
    const copyName = copiesAs ? name.trim() : keepEnding(name.trim(), request.name);
    const result =
      request.kind === "delete"
        ? await apiPost("/desktop/files/delete", { bundle: request.bundle, path: request.path })
        : await apiPost(`/desktop/files/${request.kind === "copy" ? "copy" : "move"}`, {
            bundle: request.bundle,
            from: request.path,
            toBundle: destination.bundle,
            folder: destination.path,
            name: request.kind === "copy" ? copyName : request.name,
          });
    onDone(request, result, destination);
  }
</script>

<ConfirmDialog
  bind:open
  {title}
  confirm={request.kind === "delete" ? "Delete" : request.kind === "copy" ? "Copy here" : "Move here"}
  danger={request.kind === "delete"}
  disabled={!!refusal || unmoved}
  onconfirm={confirm}
  oncancel={onCancel}
>
  {#if request.kind === "delete"}
    {#if !refusal}<p>This cannot be undone.</p>{/if}
  {:else if request.kind !== "drop"}
    {#if copiesAs}<p>This copies the whole folder {copiesAs}.</p>{/if}
    <div class="picker" bind:this={picker}>
      <FileTree {bundles} {tree} label="Folders" selectedKey={key} foldersOnly bind:focused onOpen={choose} />
    </div>
    <p class="where" role="status">
      {unmoved ? "It is in" : "To"}
      <strong>{[destination.bundle, destination.path].filter(Boolean).join("/")}</strong>{unmoved ? " now." : ""}
    </p>
    {#if request.kind === "copy"}<Field label="Name of the copy" error={asked ? nameProblem(name) : ""}>
        {#snippet children(field)}<input {...field} bind:value={name} required />{/snippet}
      </Field>{/if}
  {/if}
  {#if refusal && !unmoved}<p class="notice">{explain(refusal).message}</p>{/if}
</ConfirmDialog>

<style>
  .where {
    margin: var(--space-3) 0 0;
    overflow-wrap: anywhere;
  }
  .picker {
    max-block-size: 40vh;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
    padding: var(--space-1);
  }
</style>
