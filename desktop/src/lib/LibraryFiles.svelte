<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onDestroy, onMount, tick, untrack, type Snippet } from "svelte";
  import { api, ApiError, apiPost, appHref } from "./client";
  import { explain } from "./messages";
  import { ancestorPaths, directoryKey, followMove, keepEnding, nameProblem, parentPath } from "./library-files-model";
  import type {
    FileActions,
    FileEntry,
    FileListing,
    FileLocation,
    FileActionResult,
    FileRequest,
    Placement,
    FilesViewState,
    Uncommitted,
  } from "./library-files-model";
  import { FileTreeState } from "./file-tree-state.svelte";
  import { showToast } from "./state/toasts.svelte";
  import { refreshBundles, workspace } from "./state/workspace.svelte";
  import type { Bundle, Retirement } from "./types";
  import CommitDialog from "./CommitDialog.svelte";
  import CreateAsset from "./CreateAsset.svelte";
  import FileDialog from "./FileDialog.svelte";
  import FileMenu from "./FileMenu.svelte";
  import FileTree from "./FileTree.svelte";
  import Icon from "./Icon.svelte";
  import ConfirmDialog from "./ui/ConfirmDialog.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Field from "./ui/Field.svelte";
  import Loading from "./ui/Loading.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";
  import { bytes, number, plural } from "./format";
  let {
    bundles = [],
    bundleName = "",
    path = "",
    file = "",
    documentOpen = false,
    writing = false,
    revision = 0,
    viewState = {},
    onNavigate,
    onSearch,
    onChanged,
    onCreated,
    actions,
    children,
  }: {
    bundles?: Bundle[];
    bundleName?: string;
    path?: string;
    file?: string;
    documentOpen?: boolean;
    /** The open document is in an editor, whose own Save is then the one thing to do. */
    writing?: boolean;
    revision?: number;
    /** What the tree looked like when Files was last left; this view writes its own state back when it goes. */
    viewState?: FilesViewState;
    onNavigate?: (location: FileLocation) => void;
    onSearch?: (bundle: string) => void;
    /** A file operation finished; `moved` carries akm's answer to a move, a rename or a copy. */
    onChanged?: (change?: { moved?: Record<string, unknown> }) => void;
    /** A new file was made: it opens in the editor. */
    onCreated?: (created: { bundle: string; folder: string; file: string; ref: string | null }) => void;
    /** Links and buttons at the end of the location bar. */
    actions?: Snippet;
    /** The open document, with what the folder listing knows about its file. */
    children?: Snippet<[{ selectedFile?: FileEntry; indexAvailable?: boolean; loading: boolean; error?: unknown }]>;
  } = $props();
  // Read once, as this view starts: what the last Files view left behind, and the revision it starts from.
  const kept = untrack(() => viewState),
    startRevision = untrack(() => revision);
  const tree = new FileTreeState({
    listings: kept.revision === startRevision ? kept.listings : undefined,
    expanded: kept.expanded,
    showHidden: kept.showHidden,
  });
  let seen = "",
    seenRevision = startRevision;
  let focused = $state(kept.focused ?? ""),
    fileTree = $state<ReturnType<typeof FileTree>>(),
    treePane = $state<HTMLElement>(),
    contentPane = $state<HTMLElement>(),
    // The scrollbar's width, taken from the space beside it: the right edges stay in one line, and nothing moves as it comes.
    paneOuter = $state(0),
    paneInner = $state(0),
    foldersButton = $state<HTMLButtonElement>(),
    filter = $state(""),
    showTree = $state(false),
    showHidden = $state(kept.showHidden ?? false),
    failure = $state<unknown>(null);
  let menu = $state<{
      bundle: string;
      path: string;
      name: string;
      actions?: FileActions;
      folder?: FileListing;
      at: { x: number; y: number } | null;
      origin: HTMLElement;
    } | null>(null),
    request = $state<FileRequest | null>(null),
    requestOrigin: HTMLElement | undefined,
    renaming = $state<{ bundle: string; path: string; where: "tree" | "list" } | null>(null),
    dragging = $state<{ bundle: string; path: string; name: string; actions: FileActions } | null>(null),
    dropKey = $state("");
  /** The entry a change gave a new place: it gets focus when its folder has been read again. */
  let awaited = $state<{ bundle: string; path: string; where: "tree" | "list" } | null>(null);
  /** akm's own list of what a commit would take, read again when files changed. */
  let uncommitted = $state<Uncommitted | null>(null),
    committing = $state<Uncommitted | null>(null),
    listingChanges = $state(false),
    changesRead = 0;
  let creating = $state<{ kind: "new-file" | "new-folder"; bundle: string; path: string; type: string | null } | null>(
      null,
    ),
    folderName = $state(""),
    folderAsked = $state(false);
  let restoreLocation = kept.location;
  const names = $derived(bundles.filter((b) => b.enabled).map((b) => b.name));
  const key = $derived(directoryKey(bundleName, path));
  const listing = $derived(tree.listings.get(key));
  const selectedKey = $derived(directoryKey(bundleName, file || path));
  const selectedFile = $derived(listing?.entries.find((entry) => entry.path === file));
  const locationError = $derived(
    !names.length
      ? "No enabled bundles are available in Files."
      : bundleName && !names.includes(bundleName)
        ? "This bundle is disabled or no longer configured."
        : "",
  );
  const visibleEntries = $derived(
    (listing?.entries ?? []).filter(
      (entry) => !filter || entry.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
    ),
  );
  const showStatus = $derived(
    listing?.entries.some(
      (entry) =>
        entry.unavailable || (entry.kind !== "directory" && (!listing.indexAvailable || entry.assets.length !== 1)),
    ) ?? false,
  );
  // A column that says the same on every row, or nothing, is not shown.
  const showKind = $derived(new Set(listing?.entries.map(entryKind)).size > 1);
  const showSize = $derived(listing?.entries.some((entry) => entry.kind === "file") ?? false);
  const git = $derived(bundles.find((entry) => entry.name === bundleName)?.git);
  const changedFiles = $derived(uncommitted?.name === bundleName ? uncommitted.uncommitted : git?.uncommitted);
  const newFile = $derived(listing?.newFile);
  const newPlace = $derived(listing?.place);
  // Why a new asset or folder cannot be made here, each reason once.
  const refusals = $derived([
    ...new Set([newFile, newPlace].flatMap((verdict) => (verdict?.allowed === false ? [verdict.reason] : []))),
  ]);
  // The way to what is open. A folder is the end of its own path; an open file has its title below.
  const crumbs = $derived(
    (bundleName ? ancestorPaths(path) : []).map((folder) => ({
      folder,
      label: folder.split("/").at(-1) || bundleName,
    })),
  );
  const here = $derived(crumbs.at(-1)?.label ?? "");
  // A new location is revealed in the tree; the folder filter starts empty again, and what was asked of the last place closes.
  $effect(() => {
    const location = `${bundleName}\n${path}\n${file}`;
    if (location === seen) return;
    const moved = seen !== "";
    seen = location;
    filter = "";
    creating = committing = request = null;
    untrack(() => void revealLocation(moved));
  });
  // The files changed: the folders already opened are read again.
  $effect(() => {
    if (seenRevision === revision) return;
    seenRevision = revision;
    untrack(invalidate);
  });
  $effect(() => {
    void revision;
    if (bundleName && git && !git.error) untrack(readChanges);
  });
  $effect(() => {
    const place = awaited;
    if (!place || !entryOf(place)) return;
    awaited = null;
    void focusEntry(place);
  });
  /** Focus goes to an entry in the tree or the list, unless the person has it somewhere else by now. */
  async function focusEntry(place: { bundle: string; path: string; where: "tree" | "list" }) {
    await tick();
    if (document.activeElement !== document.body) return;
    if (place.where === "tree") await fileTree?.focus(directoryKey(place.bundle, place.path));
    else contentPane?.querySelector<HTMLElement>(`.file-link[data-path="${CSS.escape(place.path)}"]`)?.focus();
  }
  async function revealLocation(moved = false) {
    if (!bundleName || !names.includes(bundleName)) return;
    const requested = seen;
    for (const ancestor of ancestorPaths(path)) {
      await tree.open(directoryKey(bundleName, ancestor), bundleName, ancestor);
      if (requested !== seen) return;
    }
    focused = selectedKey;
    await tick();
    const selected = [...(fileTree?.container()?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])].find(
      (el) => el.dataset.key === focused,
    );
    selected?.scrollIntoView({ block: "nearest" });
    if (!documentOpen && file) {
      const row = contentPane?.querySelector<HTMLElement>("tr.selected");
      row?.scrollIntoView({ block: "nearest" });
      row?.querySelector<HTMLButtonElement>(".file-link")?.focus({ preventScroll: true });
    }
    // What was open is gone, and what had focus with it: the list it was in is next.
    if (!documentOpen && !file && moved && document.activeElement === document.body)
      contentPane?.focus({ preventScroll: true });
    if (restoreLocation === requested && treePane) treePane.scrollTop = viewState.scroll ?? 0;
    restoreLocation = undefined;
  }
  function invalidate() {
    tree.showHidden = showHidden;
    void tree.invalidate();
    void revealLocation();
  }
  /** Close the folder drawer a phone shows in place of the page; focus goes back to the button that opened it. */
  async function closeTree() {
    showTree = false;
    await tick();
    foldersButton?.focus();
  }
  function drawerKey(event: KeyboardEvent) {
    if (event.key === "Escape" && showTree && !event.defaultPrevented) void closeTree();
  }
  function open(bundle: string, entry: Pick<FileEntry, "kind" | "path" | "unavailable" | "assets">) {
    showTree = false;
    onNavigate?.(
      entry.kind === "directory" && !entry.unavailable
        ? { bundle, path: entry.path }
        : {
            bundle,
            path: parentPath(entry.path),
            file: entry.path,
            open: true,
            ...(entry.assets.length === 1 && !entry.unavailable ? { ref: entry.assets[0].ref } : {}),
          },
    );
  }
  function entryKind(entry: FileEntry) {
    if (entry.kind === "directory") return "Folder";
    if (entry.kind === "other") return "Other";
    const types = [...new Set(entry.assets.map((asset) => asset.type).filter(Boolean))];
    return types.length === 1
      ? types[0][0].toUpperCase() + types[0].slice(1)
      : entry.name.endsWith(".md")
        ? "Markdown"
        : "File";
  }
  /** akm's answer for a folder that is not there. */
  const isGone = (cause: unknown) => cause instanceof ApiError && cause.code === "FILE_NOT_FOUND";
  function focusName(input: HTMLInputElement) {
    input.focus();
    input.setSelectionRange(0, input.value.includes(".") ? input.value.lastIndexOf(".") : input.value.length);
  }
  function entryOf(node: { bundle: string; path: string }) {
    return tree.listings
      .get(directoryKey(node.bundle, parentPath(node.path)))
      ?.entries.find((entry) => entry.path === node.path);
  }
  // The menu: akm's verdicts for the entry, and for a folder the verdicts for what could be made in it.
  async function openMenu(
    target: { bundle: string; path: string; name: string; kind: string; actions?: FileActions; root?: boolean },
    at: { x: number; y: number } | null,
    origin: HTMLElement,
  ) {
    const isFolder = target.kind === "directory";
    if (isFolder) await tree.load(target.bundle, target.path);
    menu = {
      bundle: target.bundle,
      path: target.path,
      name: target.name,
      actions: target.root ? undefined : target.actions,
      folder: isFolder ? tree.listings.get(directoryKey(target.bundle, target.path)) : undefined,
      at,
      origin,
    };
  }
  async function closeMenu(restore = true) {
    const origin = menu?.origin;
    menu = null;
    await tick();
    if (restore && origin?.isConnected) origin.focus();
  }
  async function choose(action: string) {
    const target = menu;
    if (!target) return;
    requestOrigin = target.origin;
    menu = null;
    // A dialog gives focus back to what had it, which the menu's own item no longer can.
    await tick();
    if (target.origin.isConnected) target.origin.focus({ preventScroll: true });
    const allowed = target.actions;
    if (action === "rename")
      renaming = {
        bundle: target.bundle,
        path: target.path,
        where: target.origin.closest("[role=tree]") ? "tree" : "list",
      };
    else if (action === "move" || action === "copy" || action === "delete") {
      if (!allowed) return;
      request = {
        kind: action,
        bundle: target.bundle,
        path: target.path,
        name: target.name,
        actions: allowed,
        destination: { bundle: target.bundle, path: parentPath(target.path) },
      };
    } else if (action === "retire") await retire(target.bundle, target.path);
    else if (action === "reveal") await reveal(target.bundle, target.path);
    else if (action === "new-file" || action === "new-folder") await startCreate(action, target.bundle, target.path);
  }
  async function renameTo(node: { bundle: string; path: string; name: string; kind: string }, given: string) {
    const where = renaming?.where ?? "list";
    const name = given.trim() && node.kind !== "directory" ? keepEnding(given.trim(), node.name) : given.trim();
    renaming = null;
    void focusEntry({ ...node, where });
    if (!name || name === node.name) return;
    failure = nameProblem(name) || null;
    if (failure) return;
    try {
      const result = await apiPost("/desktop/files/move", {
        bundle: node.bundle,
        from: node.path,
        folder: parentPath(node.path),
        name,
      });
      awaited = { bundle: node.bundle, path: result.to, where };
      moved(node, result, `${node.name} renamed to ${name}`);
    } catch (cause) {
      failure = cause;
    }
  }
  /** A move, rename or copy happened: follow the open file to its new place and say what akm did. */
  function moved(
    node: { bundle: string; path: string; name: string },
    result: Placement,
    message: string,
    follow = true,
  ) {
    showToast({ title: message });
    if (result.indexError) failure = `The change was made, but akm could not index it: ${result.indexError}`;
    else if ("warnings" in result && result.warnings?.length) failure = result.warnings.join(" ");
    const { to, toBundle } = result;
    const next = follow && bundleName === node.bundle ? followMove(file, node.path, to) : null;
    onChanged?.({ moved: result });
    if (next !== null && file) {
      const assets = "assets" in result ? (result.assets ?? []) : [];
      onNavigate?.({
        bundle: toBundle,
        path: parentPath(next),
        file: next,
        open: true,
        ...(assets.length === 1 && next === to ? { ref: assets[0].ref } : {}),
      });
    }
  }
  async function retire(bundle: string, filePath: string) {
    failure = null;
    const entry = entryOf({ bundle, path: filePath });
    if (!entry) return;
    if (entry.assets.length !== 1) {
      failure = `${entry.name} holds ${plural(entry.assets.length, "asset")}. Open one to archive it.`;
      return;
    }
    try {
      const ref = entry.assets[0].ref;
      const { revision: current } = await api("/desktop/file", { ref });
      const receipt = await apiPost("/asset/retire", { ref, revision: current });
      showToast({
        title: `${entry.name} archived`,
        action: {
          label: "Undo",
          run: async () => {
            await apiPost(`/proposals/${encodeURIComponent(receipt.proposalId)}/revert`, {});
            awaited = { bundle, path: filePath, where: "list" };
            onChanged?.();
          },
        },
      });
      onChanged?.();
      if (file === filePath) onNavigate?.({ bundle, path: parentPath(filePath) });
      else contentPane?.focus({ preventScroll: true });
    } catch (cause) {
      failure = cause;
    }
  }
  async function reveal(bundle: string, filePath: string) {
    failure = null;
    try {
      await apiPost("/desktop/files/reveal", { bundle, path: filePath });
    } catch (cause) {
      failure = cause;
    }
  }
  async function requestDone(
    done: FileRequest,
    result: FileActionResult,
    destination: { bundle: string; path: string },
  ) {
    request = null;
    failure = null;
    if (done.kind === "delete") {
      showToast({ title: `${done.name} deleted` });
      onChanged?.();
      if (followMove(file, done.path, "") !== null) onNavigate?.({ bundle: done.bundle, path: parentPath(done.path) });
      // The row that opened the dialog is about to go.
      await tick();
      contentPane?.focus({ preventScroll: true });
      return;
    }
    if ("to" in result) {
      const where = destination.path || destination.bundle;
      moved(
        done,
        result,
        done.kind === "copy" ? `${done.name} copied to ${where}` : `${done.name} moved to ${where}`,
        done.kind !== "copy",
      );
    }
    await tick();
    if (requestOrigin?.isConnected) requestOrigin.focus();
  }
  async function cancelRequest() {
    request = null;
    await tick();
    if (requestOrigin?.isConnected) requestOrigin.focus();
  }
  // Drag: a file or folder dropped on a folder asks once, naming both; "Move to…" is the same without a pointer.
  const movable = (node: { actions?: FileActions }) => node.actions?.move.allowed === true;
  function startDrag(node: { bundle: string; path: string; name: string; actions?: FileActions }, event: DragEvent) {
    if (!node.actions) return;
    dragging = { bundle: node.bundle, path: node.path, name: node.name, actions: node.actions };
    event.dataTransfer?.setData("text/plain", node.name);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }
  function dropOnto(target: { bundle: string; path: string; kind: string }, event: DragEvent, over: boolean) {
    // A folder cannot go into itself, and dropping an entry on the folder it is in changes nothing.
    if (!dragging || target.kind !== "directory") return;
    if (
      dragging.bundle === target.bundle &&
      (followMove(target.path, dragging.path, "") !== null || parentPath(dragging.path) === target.path)
    )
      return;
    event.preventDefault();
    if (over) {
      dropKey = directoryKey(target.bundle, target.path);
      return;
    }
    const dropped = dragging;
    dragging = null;
    dropKey = "";
    requestOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    request = {
      kind: "drop",
      bundle: dropped.bundle,
      path: dropped.path,
      name: dropped.name,
      actions: dropped.actions,
      destination: { bundle: target.bundle, path: target.path },
    };
  }
  function endDrag() {
    dragging = null;
    dropKey = "";
  }
  async function readChanges() {
    const read = ++changesRead;
    const changes = await api("/bundles/status", { bundle: bundleName }).catch(() => null);
    // An answer that an older question gets late says what was true before a commit.
    if (changes && read === changesRead) uncommitted = changes;
  }
  /** Nothing commits before the person has seen what would be, so the list is read as the dialog opens. */
  async function askToCommit() {
    if (listingChanges) return;
    listingChanges = true;
    failure = null;
    changesRead++;
    try {
      const changes = await api("/bundles/status", { bundle: bundleName });
      uncommitted = changes;
      if (changes.uncommitted) committing = changes;
      else if (changes.uncommitted === 0) showToast({ kind: "info", title: "Nothing to commit" });
    } catch (cause) {
      failure = cause;
    } finally {
      listingChanges = false;
    }
  }
  async function committed() {
    committing = null;
    void readChanges();
    void refreshBundles().catch(() => undefined);
    // The button that opened the dialog may have nothing left to commit, and be gone.
    await tick();
    contentPane?.focus();
  }
  async function startCreate(kind: "new-file" | "new-folder", bundle: string, folder: string) {
    await tree.load(bundle, folder);
    const here = tree.listings.get(directoryKey(bundle, folder));
    if (!(kind === "new-file" ? here?.newFile : here?.place)?.allowed) return;
    folderName = "";
    folderAsked = false;
    creating = { kind, bundle, path: folder, type: here?.newFile.type ?? null };
  }
  async function createFolder() {
    const asked = creating;
    if (!asked) return;
    folderAsked = true;
    if (nameProblem(folderName)) return false;
    const { bundle, path: parent } = asked,
      name = folderName.trim();
    await apiPost("/desktop/files/folder", { bundle, folder: parent, name });
    showToast({ title: `Folder ${name} created` });
    onChanged?.();
    // Someone who went elsewhere meanwhile, which closed this, stays there.
    if (creating !== asked) return;
    creating = null;
    if (bundle !== bundleName || parent !== path) onNavigate?.({ bundle, path: parent });
  }
  onMount(() => {
    if (!focused) focused = names[0] ? directoryKey(names[0], "") : "";
  });
  onDestroy(() => {
    tree.abort();
    Object.assign(viewState, {
      listings: tree.listings,
      expanded: tree.expanded,
      focused,
      showHidden,
      location: seen,
      scroll: treePane?.scrollTop ?? 0,
      revision,
    });
  });
</script>

<svelte:window onkeydown={drawerKey} />
<div class="files-workspace" class:tree-open={showTree}>
  <aside class="files-tree-pane" aria-label="Bundle navigation">
    <div class="tree-heading">
      <span>Folders</span><button class="btn-quiet" onclick={closeTree}><Icon name="close" />Close</button>
    </div>
    <div class="tree-scroll" bind:this={treePane}>
      <FileTree
        bind:this={fileTree}
        bundles={names}
        {tree}
        label="Bundle files"
        {selectedKey}
        bind:focused
        renaming={renaming?.where === "tree" ? renaming : null}
        {dropKey}
        onOpen={(node) => open(node.bundle, node)}
        onMenu={(node, at, origin) => openMenu(node, at, origin)}
        onBeginRename={(node) =>
          node.actions?.move.allowed && (renaming = { bundle: node.bundle, path: node.path, where: "tree" })}
        onRename={(node, name) => renameTo(node, name)}
        onCancelRename={() => (renaming = null)}
        canDrag={movable}
        onDragStart={startDrag}
        onDragEnd={endDrag}
        onDragOver={(node, event) => dropOnto(node, event, true)}
        onDrop={(node, event) => dropOnto(node, event, false)}
      />
      {#if !names.length}<p class="muted small">No enabled bundles.</p>{/if}
    </div>
    <label class="hidden-files"
      ><input type="checkbox" bind:checked={showHidden} onchange={invalidate} /> Show hidden files</label
    >
  </aside>
  <div class="files-main">
    <div class="files-location">
      <button
        class="btn-secondary mobile-control"
        title="Folders"
        bind:this={foldersButton}
        onclick={() => {
          showTree = true;
          void fileTree?.focus(focused || selectedKey);
        }}><Icon name="folder" /><span class="sr-only">Folders</span></button
      >
      <nav aria-label="File location" class="file-breadcrumbs">
        {#each crumbs as { label, folder }, index (folder)}{#if index}<Icon
              name="chevron-right"
            />{/if}{#if folder === path && !documentOpen}<span title={label} aria-current="location">{label}</span
            >{:else}<button
              title={label}
              class:parent={index === crumbs.length - (documentOpen ? 1 : 2)}
              onclick={() => onNavigate?.({ bundle: bundleName, path: folder })}
              ><Icon name="arrow-left" /><span>{label}</span></button
            >{/if}{/each}
      </nav>
      {@render actions?.()}
      {#if git && !git.error && !writing}
        {#if changedFiles}<button
            class="btn-secondary"
            aria-disabled={listingChanges ? "true" : undefined}
            aria-busy={listingChanges || undefined}
            aria-label={`Commit ${plural(changedFiles, "file")}…`}
            onclick={askToCommit}
            ><span
              >Commit {number(changedFiles)}<span class="if-room">&nbsp;{changedFiles === 1 ? "file" : "files"}</span
              >…</span
            ></button
          >{:else if changedFiles !== 0}<span class="muted" id="commit-reason"
            >akm could not list the files to commit.</span
          ><button class="btn-secondary" aria-disabled="true" aria-describedby="commit-reason">Commit…</button>{/if}
      {/if}
    </div>
    {#if git?.error && !writing}<div class="files-failure">
        <ErrorBlock title="Git could not be read" error={git.error} />
      </div>{/if}
    {#if failure}<div class="files-failure"><ErrorBlock title="That did not work" error={failure} /></div>{/if}
    <div
      class="files-content"
      tabindex="-1"
      bind:this={contentPane}
      bind:offsetWidth={paneOuter}
      bind:clientWidth={paneInner}
      style:--scrollbar={`${paneOuter - paneInner}px`}
    >
      {#if locationError}<section class="folder-content">
          <PageHeader level={2} title="Files" />
          <ErrorBlock title="This folder could not open" error={locationError}
            ><a class="btn btn-secondary" href={appHref("/settings/bundles")}>Open Bundles</a></ErrorBlock
          >
        </section>
      {:else if documentOpen}{@render children?.({
          selectedFile,
          indexAvailable: listing?.indexAvailable,
          loading: tree.loading.has(key) || (!listing && !tree.errors.has(key)),
          error: tree.errors.get(key),
        })}
      {:else if !bundleName}<section class="folder-content">
          <PageHeader level={2} title="Files" />
          <Empty text="Select a bundle to see its folders." />
        </section>
      {:else if path && isGone(tree.errors.get(key))}<section class="folder-content">
          <ErrorBlock title="This folder no longer exists" error="It may have been moved, renamed or deleted."
            ><button class="btn-secondary" onclick={() => onNavigate?.({ bundle: bundleName, path: "" })}
              >Open {bundleName}</button
            ></ErrorBlock
          >
        </section>
      {:else}<section class="folder-content" aria-label="Folder contents" aria-busy={tree.loading.has(key)}>
          <!-- The path above names the folder; a phone's path has room only for the way back. -->
          <h2 class="folder-title">{here}</h2>
          <div class="folder-bar">
            <button
              aria-disabled={newFile?.allowed === false ? "true" : undefined}
              aria-describedby={newFile?.allowed === false ? "new-reason" : undefined}
              onclick={() => startCreate("new-file", bundleName, path)}><Icon name="plus" />Create asset</button
            ><button
              class="btn-secondary"
              aria-disabled={newPlace?.allowed === false ? "true" : undefined}
              aria-describedby={newPlace?.allowed === false ? "new-reason" : undefined}
              onclick={() => startCreate("new-folder", bundleName, path)}>New folder</button
            >
            {#if refusals.length}<span class="muted" id="new-reason"
                >{refusals.map((reason) => explain(reason).message).join(" ")}</span
              >{/if}
            <div class="folder-find">
              <label>Filter this folder<input type="search" bind:value={filter} /></label><button
                class="btn-quiet"
                onclick={() => onSearch?.(bundleName)}
                ><Icon name="search" /><span class="if-room">Search this bundle</span></button
              >
            </div>
          </div>
          {#if tree.errors.has(key)}<ErrorBlock
              title="The folder could not load"
              error={tree.errors.get(key)}
              retry={() => tree.load(bundleName, path, true)}
            />{:else if !listing}<Loading label="Loading the folder…" rows={8} />{:else}
            {#if !listing.indexAvailable}<p class="notice">
                The search index could not be read, so akm cannot say which files are assets.
              </p>{/if}
            {#if listing.entries.length}
              <table class="folder-table" class:with-status={showStatus}>
                <caption>Files in {here}</caption>
                <thead
                  ><tr
                    ><th>Name</th>{#if showKind}<th class="kind">Kind</th>{/if}{#if showSize}<th class="size num"
                        >Size</th
                      >{/if}<th class="modified">Modified</th>{#if showStatus}<th class="entry-status">Status</th
                      >{/if}<th class="row-actions"><span class="sr-only">Actions</span></th></tr
                  ></thead
                ><tbody>
                  {#each visibleEntries as entry (entry.path)}<tr
                      class:selected={entry.path === file}
                      class:drop-target={dropKey === directoryKey(bundleName, entry.path)}
                      draggable={movable(entry) ? "true" : undefined}
                      ondragstart={(event) => startDrag({ bundle: bundleName, ...entry }, event)}
                      ondragend={endDrag}
                      ondragover={(event) => dropOnto({ bundle: bundleName, ...entry }, event, true)}
                      ondrop={(event) => dropOnto({ bundle: bundleName, ...entry }, event, false)}
                      oncontextmenu={(event) => {
                        event.preventDefault();
                        void openMenu(
                          { bundle: bundleName, ...entry },
                          { x: event.clientX, y: event.clientY },
                          event.currentTarget as HTMLElement,
                        );
                      }}
                      ><td
                        ><div class="entry-name">
                          {#if renaming?.where === "list" && renaming.bundle === bundleName && renaming.path === entry.path}<input
                              class="row-rename"
                              aria-label={`New name for ${entry.name}`}
                              value={entry.name}
                              use:focusName
                              onkeydown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  void renameTo({ bundle: bundleName, ...entry }, event.currentTarget.value);
                                } else if (event.key === "Escape") {
                                  renaming = null;
                                  void focusEntry({ bundle: bundleName, path: entry.path, where: "list" });
                                }
                              }}
                              onblur={() => (renaming = null)}
                            />{:else}<button
                              class="file-link"
                              data-path={entry.path}
                              onclick={() => open(bundleName, entry)}
                              ><Icon name={entry.kind === "directory" ? "folder" : "file"} /><span>{entry.name}</span
                              >{#if entry.symlink}<Icon name="external" />{/if}</button
                            >{/if}
                        </div>
                      </td>{#if showKind}<td class="kind">{entryKind(entry)}</td>{/if}{#if showSize}<td class="size num"
                          >{bytes(entry.size)}</td
                        >{/if}<td class="modified"
                        >{#if entry.modified}<Time value={entry.modified} />{/if}</td
                      >{#if showStatus}<td class="entry-status"
                          >{#if entry.unavailable}Not available{:else if entry.kind !== "directory"}{#if !listing?.indexAvailable}Not
                              checked{:else if entry.assets.length > 1}{entry.assets.length} assets{:else if !entry.assets.length}Not
                              indexed{:else}<span class="sr-only">Indexed</span>{/if}{/if}</td
                        >{/if}<td class="row-actions"
                        ><button
                          class="btn-quiet"
                          aria-haspopup="menu"
                          aria-label={`Actions for ${entry.name}`}
                          title={`Actions for ${entry.name}`}
                          onclick={(event) =>
                            openMenu({ bundle: bundleName, ...entry }, null, event.currentTarget as HTMLElement)}
                          ><Icon name="more" /></button
                        ></td
                      ></tr
                    >{/each}
                </tbody>
              </table>
              <p class="folder-count" role="status">
                {filter
                  ? `${number(visibleEntries.length)} of ${plural(listing.entries.length, "item")}`
                  : plural(listing.entries.length, "item")}
              </p>
            {:else}<Empty text="This folder is empty." />{/if}{/if}
        </section>{/if}
    </div>
  </div>
</div>
{#if menu}<FileMenu
    name={menu.name}
    actions={menu.actions}
    folder={menu.folder}
    at={menu.at}
    origin={menu.origin}
    native={workspace.native}
    onChoose={choose}
    onClose={() => closeMenu(false)}
  />{/if}
{#if committing}<CommitDialog changes={committing} onDone={committed} onCancel={() => (committing = null)} />{/if}
{#if creating?.kind === "new-file"}<CreateAsset
    {bundles}
    bundle={creating.bundle}
    folder={creating.path}
    type={creating.type}
    onCreated={(created) => {
      creating = null;
      onChanged?.();
      onCreated?.(created);
    }}
    onCancel={() => (creating = null)}
  />{/if}
<ConfirmDialog
  bind:open={() => creating?.kind === "new-folder", (open) => !open && (creating = null)}
  title="New folder"
  confirm="Create folder"
  onconfirm={createFolder}
>
  <Field label="Name" error={folderAsked ? nameProblem(folderName) : ""}>
    {#snippet children(field)}<input
        {...field}
        bind:value={folderName}
        required
        autocomplete="off"
        spellcheck="false"
      />{/snippet}
  </Field>
</ConfirmDialog>
{#if request}<FileDialog {request} bundles={names} onDone={requestDone} onCancel={cancelRequest} />{/if}

<style>
  .files-workspace {
    display: grid;
    /* The tree is as wide as the window can spare, so a name four folders down is read whole. */
    grid-template-columns: clamp(18rem, 30vw, 21rem) minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    flex: 1;
    min-height: 0;
    min-width: 0;
    /* On the line under the tabs, not one more beside it. */
    margin-block-start: -1px;
    border-top: 1px solid var(--border);
  }
  .files-tree-pane {
    position: relative;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    min-height: 0;
    background: var(--surface-2);
    border-right: 1px solid var(--border);
    padding-inline-start: var(--space-2);
  }
  /* The first row is level with the path beside it. */
  .tree-scroll {
    position: relative;
    min-height: 0;
    flex: 1;
    overflow: auto;
    scrollbar-gutter: stable;
    padding: var(--space-2) var(--space-1) var(--space-2) 0;
  }
  /* Only the drawer a phone shows needs a name and a way to close it. */
  .tree-heading {
    display: none;
  }
  .hidden-files {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
    margin: 0;
    padding: var(--space-3) var(--space-3);
    font-size: var(--text-xs);
    color: var(--muted);
    border-top: 1px solid var(--border);
  }
  .files-main {
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
    background: var(--surface);
  }
  .files-content {
    /* Visually hidden text inside a long page is placed within the pane that scrolls it, not the document. */
    position: relative;
    /* The pane scrolls, so nothing covers its top. */
    --top-inset: 0px;
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  /* One band: where this is, and the one thing the bundle waits for. */
  .files-location {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    padding: var(--space-2) var(--space-5);
    border-block-end: 1px solid var(--border);
    container: location / inline-size;
  }
  @media (width >= 48rem) {
    .files-location,
    .folder-bar {
      --control-height: var(--control-height-small);
    }
  }
  .file-breadcrumbs {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--space-1);
    min-inline-size: 0;
    min-block-size: var(--control-height);
    margin-inline-start: calc(-1 * var(--space-1));
  }
  .file-breadcrumbs button {
    min-inline-size: 0;
    padding: 0 var(--space-1);
    border: 0;
    background: none;
    color: var(--muted);
    font-weight: normal;
  }
  .file-breadcrumbs button:hover {
    color: var(--text);
    text-decoration: underline;
  }
  .file-breadcrumbs button :global(svg) {
    display: none;
  }
  /* A long path stays on one line: its folders give way before the last one does. */
  .file-breadcrumbs span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file-breadcrumbs > span {
    min-inline-size: 4rem;
    padding-inline: var(--space-1);
    font-weight: var(--weight-strong);
  }
  .folder-content {
    padding: var(--space-4) calc(var(--space-5) - var(--scrollbar)) var(--space-5) var(--space-5);
    margin: 0;
    container: folder / inline-size;
  }
  .folder-title {
    margin: 0 0 var(--space-3);
  }
  /* What fits goes by the pane and not the window: the tree is beside it, and larger text takes more of it. */
  @container folder (width >= 36rem) {
    .folder-title {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      margin: 0;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }
  .folder-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    margin-block-end: var(--space-3);
  }
  .folder-find {
    display: flex;
    flex: 1 1 24rem;
    min-inline-size: 0;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-2);
    /* Its words end where the table does. */
    & button {
      margin-inline-end: calc(-1 * var(--space-4));
    }
  }
  .folder-find label {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--muted);
    white-space: nowrap;
  }
  .folder-find input {
    inline-size: 12rem;
    min-inline-size: 5rem;
  }
  .folder-count {
    margin: var(--space-3) 0 0;
    color: var(--muted);
    font-size: var(--text-xs);
  }
  .folder-table {
    width: 100%;
    table-layout: fixed;
  }
  .folder-table .kind {
    width: 9rem;
  }
  .folder-table .size {
    width: 6rem;
  }
  .folder-table .modified {
    width: 9rem;
    white-space: nowrap;
  }
  .folder-table .entry-status {
    width: 8rem;
    color: var(--muted);
  }
  .folder-table .row-actions {
    width: 48px;
    padding-inline: 0;
    text-align: end;
    & button {
      margin-inline-end: calc(-1 * var(--space-2));
      padding-inline: var(--space-2);
    }
  }
  .folder-table tr.drop-target {
    outline: 2px dashed var(--accent);
    outline-offset: -2px;
  }
  .files-failure {
    margin: var(--space-2) var(--space-5) 0;
  }
  .row-rename {
    flex: 1;
    min-width: 0;
    height: 32px;
    font-size: var(--text-s);
  }
  .folder-table td {
    position: relative;
    padding-block: 2px;
    vertical-align: middle;
  }
  .folder-table tbody tr {
    --fill: transparent;
    background: var(--fill);
    box-shadow:
      calc(-1 * var(--space-3)) 0 var(--fill),
      var(--space-3) 0 var(--fill);
  }
  .folder-table tbody tr:hover {
    --fill: var(--surface-2);
  }
  .folder-table tbody tr.selected {
    --fill: var(--accent-bg);
  }
  .entry-name {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .file-link {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--link);
    text-align: left;
    overflow-wrap: anywhere;
  }
  .file-link span {
    flex: 1;
    min-width: 0;
  }
  .file-link:hover {
    text-decoration: underline;
  }
  .mobile-control {
    display: none;
  }
  @container folder (width < 44rem) {
    .folder-find {
      flex-basis: 100%;
      & :is(label, input) {
        flex: 1;
        min-inline-size: 0;
      }
    }
    .folder-table :is(.kind, .size) {
      display: none;
    }
  }
  @container folder (width < 36rem) {
    .folder-table .modified {
      width: 6rem;
      padding-inline: var(--space-2) 0;
    }
    .folder-table.with-status .modified {
      display: none;
    }
  }
  /* The way back is the folder above; the page's own title says what is open. */
  @container location (width < 36rem) {
    .file-breadcrumbs > :global(:not(.parent)) {
      display: none;
    }
    .file-breadcrumbs button.parent :global(svg) {
      display: inline;
    }
  }
  /* Heard, and seen where there is room. */
  @container (width < 36rem) {
    .if-room {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }
  @media (width < 48rem) {
    /* From edge to edge, so that its words start where the page's do. */
    .files-workspace {
      display: block;
      margin-inline: calc(-1 * var(--page-inset));
    }
    .files-tree-pane {
      display: none;
    }
    .files-main {
      height: 100%;
    }
    .tree-open .files-tree-pane {
      display: flex;
      height: calc(100dvh - 210px);
      min-height: 280px;
      border: 0;
    }
    .tree-open .files-main {
      display: none;
    }
    .tree-heading {
      display: flex;
      flex: none;
      align-items: center;
      justify-content: space-between;
      padding: var(--space-1) var(--space-3);
      font-weight: var(--weight-strong);
    }
    .mobile-control {
      display: inline-flex;
      padding-inline: var(--space-3);
    }
    .files-location {
      flex-wrap: nowrap;
      gap: var(--space-2);
      padding: var(--space-2) var(--space-4);
    }
    .folder-content {
      padding: var(--space-4);
    }
    .folder-table td {
      padding-block: 0;
    }
    /* As high as a finger needs, with air around a name of two lines. */
    .file-link {
      min-block-size: 2.75rem;
      padding-block: var(--space-1);
    }
  }
</style>
