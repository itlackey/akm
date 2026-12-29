<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, tick, type Snippet } from "svelte";
  import { afterNavigate, beforeNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import { api, apiPost, type GetResult, appHref, appPath, hosted, watchSession } from "../lib/client";
  import { hasStoredDrafts, hasUnsaved } from "../lib/drafts";
  import Icon from "../lib/Icon.svelte";
  import { navigate } from "../lib/navigation";
  import { plural } from "../lib/format";
  import { pageHead, pageTitle, viewTitle } from "../lib/page-title";
  import { usagePage } from "../lib/page-names";
  import ThemeMenu from "../lib/ThemeMenu.svelte";
  import Toasts from "../lib/Toasts.svelte";
  import ConfirmDialog from "../lib/ui/ConfirmDialog.svelte";
  import ErrorBlock from "../lib/ui/ErrorBlock.svelte";
  import Loading from "../lib/ui/Loading.svelte";
  import PageHeader from "../lib/ui/PageHeader.svelte";
  import { explain } from "../lib/messages";
  import { applyTheme, refreshBundles, refreshPending, workspace } from "../lib/state/workspace.svelte";
  import { readAhead, readSections } from "../lib/state/answers";
  import { showToast } from "../lib/state/toasts.svelte";
  import "@fontsource-variable/ibm-plex-sans/wght.css";
  import "@fontsource-variable/ibm-plex-sans/wght-italic.css";
  import "@fontsource/ibm-plex-mono/400.css";
  import "../lib/ui/tokens.css";
  import "../lib/ui/base.css";
  import "../lib/ui/components.css";
  import "../lib/ui/utilities.css";

  let { children }: { children: Snippet } = $props();

  const sections = [
    { name: "Home", prefix: "", icon: "home" },
    { name: "Library", prefix: "library", icon: "library" },
    { name: "Projects", prefix: "projects", icon: "folder" },
    { name: "Review", prefix: "review", icon: "review" },
    { name: "Activity", prefix: "activity", icon: "activity" },
    { name: "Settings", prefix: "settings", icon: "settings" },
  ] as const;
  type Metadata = GetResult<"/desktop">;

  let ready = $state(false);
  /** Why the library could not be read; the page then says this in place of its content. */
  let error = $state<unknown>(null);
  let metadata = $state<Metadata | null>(null);
  // True for a person logged in with a session cookie; not in Desktop or behind a proxy that sends the header.
  let session = $state(false);
  let main: HTMLElement;
  let pending = $state<{ href: string; delta?: number; discards: string } | null>(null);
  /** What becomes of the text that is not saved, once the session has ended. */
  let loggedOut = $state("");
  let leaving = false;
  let approved = "";

  const path = $derived(appPath(page.url.pathname));
  const address = $derived({ pathname: path, searchParams: page.url.searchParams });
  const prefix = $derived(path.split("/")[1] ?? "");
  const section = $derived(sections.find((item) => item.prefix === prefix) ?? sections[0]);
  // First-run setup and an address that leads nowhere belong to no section, so none is current there.
  const current = $derived(prefix === "setup" || page.error ? undefined : section);
  // Without a library the other sections have nothing to show, so they lead to the setup that makes one.
  const needsLibrary = (sectionPrefix: string) => workspace.unconfigured && sectionPrefix !== "settings";
  const toSetup = $derived(prefix !== "setup" && !page.error && needsLibrary(prefix));
  // Settings reads what it shows by itself, and is where a library that cannot be read is put right.
  const opens = $derived(page.error || ((ready || (error && prefix === "settings")) && !toSetup));
  $effect(() => {
    if (ready && toSetup) void navigate("/setup", true);
  });
  const view = $derived(path.split("/")[2] ?? "");
  const editing = $derived(prefix === "library" && ["edit"].includes(view));
  const workspaceActive = $derived(
    prefix === "review" || (prefix === "library" && ["files", "edit", "new-sensitive", "compare"].includes(view)),
  );

  /** What leaving for `to` would discard, in the words of the question; empty when it discards nothing. */
  const discards = (to: URL | undefined) =>
    [
      workspace.guard.dirty && workspace.guard.what,
      workspace.guard.configuration &&
        appPath(to?.pathname ?? "").split("/")[1] !== "settings" &&
        "Your changes in Configuration have not been saved.",
    ]
      .filter(Boolean)
      .join(" ");
  beforeNavigate((navigation) => {
    if (leaving) return;
    if (approved && navigation.to?.url.href === approved) {
      approved = "";
      return;
    }
    const lost = discards(navigation.willUnload ? undefined : navigation.to?.url);
    if (!lost && (!editing || !hasUnsaved())) return;
    if (navigation.to?.url.href === page.url.href && !navigation.willUnload) return;
    navigation.cancel();
    if (navigation.willUnload || pending || !navigation.to) return;
    pending = {
      href: navigation.to.url.href,
      discards: lost,
      ...(navigation.type === "popstate" ? { delta: navigation.delta } : {}),
    };
  });
  afterNavigate((navigation) => {
    // The page opened, by its name in the usage counts (lib/page-names.ts); a failed count is not the person's concern.
    // A view kept in the address (a filter, the replay's playhead) is still the same page.
    if (navigation.from?.url.pathname !== navigation.to?.url.pathname)
      void apiPost("/desktop/usage/page", { page: usagePage(page.route.id, page.params) }).catch(() => {});
    // A completed save may open its reader while a leave prompt is pending.
    // Once there is no unsaved work, that prompt no longer describes reality.
    if (pending && !hasUnsaved() && !workspace.guard.dirty && !workspace.guard.configuration) {
      pending = null;
      approved = "";
    }
    if (section.prefix) workspace.sectionHref[section.name] = path + page.url.search;
    if (section.name === "Review") void refreshPending();
    if (navigation.type !== "enter" && navigation.from) void focusHeading(navigation.from.url);
  });
  /**
   * A section starts at its title, unless the page has put the focus on what it opened. Inside a section, a link that is
   * gone with the list it stood in leaves the focus nowhere, so the heading of what it opened has it, or the list of a
   * folder.
   */
  async function focusHeading(from: URL) {
    const before = { pathname: appPath(from.pathname), searchParams: from.searchParams };
    await tick();
    const at = document.activeElement;
    if (at !== main && main.contains(at)) return;
    const entered = before.pathname.split("/")[1] !== prefix && !editing;
    if (!entered && (at !== document.body || viewTitle(before) === viewTitle(address))) return;
    const heading = entered
      ? main?.querySelector<HTMLElement>("h1")
      : [...(main?.querySelectorAll<HTMLElement>(".page-header :is(h1, h2), .files-content") ?? [])].at(-1);
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  async function leaveAndKeep() {
    const destination = pending;
    if (!destination) return;
    pending = null;
    workspace.guard.dirty = false;
    approved = destination.href;
    // Kit has already cancelled/restored the original traversal. Retry the same
    // user-requested history delta, letting Kit own the history bookkeeping.
    if (destination.delta) history.go(destination.delta);
    else
      try {
        await navigate(destination.href);
      } catch (cause) {
        approved = "";
        failed("The page could not open", cause);
      }
  }
  const failed = (title: string, cause: unknown) =>
    showToast({ kind: "error", title, detail: explain(cause).message, key: title });
  async function load() {
    error = null;
    const [, bundles] = await Promise.allSettled([
      api("/desktop").then((value) => {
        metadata = value;
        workspace.native = value.native;
      }),
      refreshBundles(),
      !hosted &&
        api("/session").then((value) => {
          session = value.session;
          // Later, because a form that is being saved counts as unsaved again once the failure has reached it.
          watchSession(value.session ? () => setTimeout(sessionEnded) : null);
        }),
    ]);
    if (bundles.status === "rejected") error = bundles.reason;
    else ready = true;
    void refreshPending();
    if (ready && !workspace.unconfigured) setTimeout(() => void readSections(), 1000);
  }
  /** The login form stands at every address, and comes back to it. */
  function logIn() {
    leaving = true;
    location.reload();
  }
  function sessionEnded() {
    if (editing && hasUnsaved() && hasStoredDrafts()) loggedOut = "Your draft is kept.";
    else if (hasUnsaved() || discards(undefined))
      loggedOut = "What you have not saved is lost when you log in. Copy it first.";
    else if (!leaving) logIn();
  }
  async function logout() {
    try {
      await apiPost("/session/logout", {});
      // The session is gone, so a reload shows the login form.
      location.reload();
    } catch (cause) {
      failed("You are still logged in", cause);
    }
  }
  async function saveTheme(theme: string) {
    workspace.theme = theme;
    applyTheme();
    try {
      const saved = await apiPost("/desktop/preferences", { theme: workspace.theme });
      if (saved.movedAside)
        showToast({
          kind: "warning",
          title: "Saved preferences were unreadable",
          detail: `The old file was moved to ${saved.movedAside}. Desktop's update and plugin channels are back to their defaults.`,
          key: "preferences-unreadable",
        });
    } catch {
      showToast({ kind: "warning", title: "Appearance changed for this window, but could not be saved", key: "theme" });
    }
  }
  async function shortcuts(event: KeyboardEvent) {
    // The Library page handles its own search shortcut, which keeps the current results.
    if (event.defaultPrevented || prefix === "library") return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      try {
        await navigate("/library/search");
        await tick();
        main.querySelector<HTMLInputElement>('.library-page input[type="search"]')?.focus();
      } catch (cause) {
        failed("Search could not open", cause);
      }
    }
  }
  let aimed: ReturnType<typeof setTimeout> | undefined;
  /** The pointer rests on a link: what the link opens is read now. Moving across a list reads nothing. */
  function aim(event: PointerEvent) {
    clearTimeout(aimed);
    const link = event.target instanceof Element && event.target.closest("a[href]");
    if (!ready || !(link instanceof HTMLAnchorElement) || link.origin !== location.origin) return;
    aimed = setTimeout(() => void readAhead(appPath(link.pathname), new URL(link.href).searchParams), 60);
  }
  function unload(event: BeforeUnloadEvent) {
    if (!leaving && (hasUnsaved() || hasStoredDrafts() || discards(undefined))) {
      event.preventDefault();
      event.returnValue = "";
    }
  }
  onMount(() => {
    try {
      const saved = localStorage.getItem("akm-ui-theme");
      if (saved && ["light", "dark", "system"].includes(saved)) workspace.theme = saved;
    } catch {
      /* System is the default. */
    }
    applyTheme();
    const loading = load();
    const initialTheme = workspace.theme;
    void api("/desktop/preferences")
      .then((saved) => {
        if (saved.unreadable)
          showToast({
            kind: "warning",
            title: "Saved preferences could not be read",
            detail: `${saved.unreadable.error} Channels show their defaults until you save a choice, which moves that file aside.`,
            key: "preferences-unreadable",
          });
        if (workspace.theme === initialTheme) {
          workspace.theme = saved.theme;
          applyTheme();
        }
      })
      .catch(async () => {
        // Where the library cannot be read either, the page says so.
        await loading;
        if (!error) showToast({ kind: "warning", title: "Saved appearance could not be loaded", key: "theme" });
      });
  });
</script>

<svelte:head
  ><title>{page.error ? "Page not found · AKM Desktop" : pageTitle(address, workspace.opened)}</title><meta
    name="color-scheme"
    content="light dark"
  /></svelte:head
>
<svelte:window onpointerover={aim} onkeydown={shortcuts} onbeforeunload={unload} />
<a
  href="#main"
  class="skip-link"
  onclick={(event) => {
    event.preventDefault();
    main.focus();
  }}>Skip to content</a
>
<div class="shell" class:workspace-active={workspaceActive}>
  <header class="sidebar">
    <div class="identity">
      <a class="brand" href={appHref("/")} aria-label="akm, go to Home">akm<span aria-hidden="true">.</span></a>
      <span class="host" title="The computer this library is on: {metadata?.hostname}">{metadata?.hostname ?? ""}</span>
      <div class="session">
        <ThemeMenu value={workspace.theme} onchange={saveTheme} />
        {#if session}<button class="btn-quiet icon-button" aria-label="Log out" title="Log out" onclick={logout}
            ><Icon name="log-out" size={18} /></button
          >{/if}
      </div>
    </div>
    <nav aria-label="Primary navigation" data-sveltekit-preload-code="eager">
      {#each sections as item (item.name)}
        {@const blocked = needsLibrary(item.prefix)}
        <a
          href={appHref(blocked ? "/setup" : workspace.sectionHref[item.name])}
          aria-current={current === item ? "page" : undefined}
          onclick={() =>
            blocked &&
            showToast({
              kind: "info",
              title: "Set up your library first",
              detail: `${item.name} opens once there is one.`,
              key: "needs-library",
            })}
          ><span class="nav-icon"><Icon name={item.icon} size={20} /></span
          >{item.name}{#if item.name === "Review" && workspace.pendingCount !== null && workspace.pendingCount > 0}<span
              class="nav-count num"
              ><span aria-hidden="true">{workspace.pendingCount > 99 ? "99+" : workspace.pendingCount}</span><span
                class="sr-only">{plural(workspace.pendingCount, "suggested change")} waiting</span
              ></span
            >{/if}</a
        >
      {/each}
    </nav>
    {#if metadata?.version}<a
        class="version"
        href={appHref("/settings/software")}
        title={`AKM Desktop ${metadata.version}${metadata.commit ? `, build ${metadata.commit}` : ""}. Opens Software, where updates are.`}
        ><span class="word">Version&nbsp;</span>{metadata.version}</a
      >{/if}
  </header>
  <main id="main" tabindex="-1" bind:this={main}>
    {#if opens}{@render children()}
    {:else}
      <!-- What the address already says is there from the first moment, and stays in place. -->
      <PageHeader {...pageHead(toSetup ? { ...address, pathname: "/setup" } : address)} />
      {#if error}<ErrorBlock title="Your library could not load" {error} retry={load} />
      {:else}<Loading label="Opening your library…" />{/if}
    {/if}
  </main>
  <Toasts />
</div>
<ConfirmDialog
  bind:open={() => loggedOut !== "", (open) => !open && (loggedOut = "")}
  title="You were logged out"
  confirm="Log in"
  onconfirm={logIn}
>
  <p>{loggedOut}</p>
</ConfirmDialog>
<ConfirmDialog
  bind:open={() => pending !== null, (open) => !open && (pending = null)}
  title={pending?.discards ? "Discard unsaved changes?" : "Leave this draft?"}
  confirm={pending?.discards ? "Discard changes" : "Leave and keep draft"}
  cancel={pending?.discards ? "Keep editing" : "Stay in editor"}
  danger={!!pending?.discards}
  onconfirm={leaveAndKeep}
>
  <p>
    {pending?.discards
      ? pending.discards
      : "Your unsaved changes stay in this window. Open this editor again to continue."}
  </p>
</ConfirmDialog>

<style>
  .shell {
    display: grid;
    grid-template-columns: var(--sidebar) minmax(0, 1fr);
    min-block-size: 100dvh;
    padding-block-end: var(--bottom-inset);
  }
  .skip-link {
    position: absolute;
    inset-block-start: var(--space-2);
    inset-inline-start: var(--space-2);
    z-index: 20;
    padding: var(--space-2) var(--space-4);
    border-radius: var(--radius-small);
    background: var(--accent);
    color: var(--on-accent);
    font-weight: var(--weight-strong);
    text-decoration: none;
    transform: translateY(-300%);
  }
  .skip-link:focus {
    transform: none;
  }
  .sidebar {
    position: sticky;
    inset-block-start: 0;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    block-size: 100dvh;
    padding: var(--space-4) var(--space-3) var(--space-3);
    border-inline-end: 1px solid var(--border);
    background: var(--surface-2);
    overflow-y: auto;
  }
  /* The name with the computer under it, and at the end of the same line how the window looks. */
  .identity {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    padding-inline-start: var(--space-3);
    line-height: var(--leading-tight);
  }
  .session {
    --control-height: 2.25rem;
    display: flex;
    grid-area: 1 / 2 / span 2;
  }
  .brand {
    color: var(--text);
    font-size: var(--text-title);
    font-weight: var(--weight-strong);
    letter-spacing: var(--tracking-snug);
    text-decoration: none;
  }
  .brand span {
    color: var(--link);
  }
  .host {
    grid-column: 1;
    overflow: hidden;
    color: var(--muted);
    font-size: var(--text-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  nav {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 2px;
  }
  nav a {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--space-3);
    min-block-size: 2.25rem;
    padding-inline: var(--space-3);
    border-radius: var(--radius-small);
    color: var(--text);
    font-weight: var(--weight-medium);
    text-decoration: none;
  }
  /* The words look the same whether their section is open or not: only what is behind them changes. */
  nav a:hover {
    background: var(--border);
  }
  nav a[aria-current="page"] {
    background: var(--bg);
    box-shadow: 0 0 0 1px var(--border);
  }
  .nav-icon {
    display: flex;
  }
  .nav-count {
    margin-inline-start: auto;
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--text-xs);
  }
  .version {
    padding-inline: var(--space-3);
    color: var(--muted);
    font-size: var(--text-xs);
    text-decoration: none;
  }
  .version:hover {
    text-decoration: underline;
  }
  main {
    min-inline-size: 0;
    padding: var(--space-5) var(--page-inset) var(--space-7);
    container: page / inline-size;
  }
  /* A list beside its open item uses the whole window and scrolls inside its panes. */
  @media (width >= 48rem) {
    .workspace-active > main {
      display: flex;
      flex-direction: column;
      block-size: 100dvh;
      padding-block-end: 0;
    }
  }
  /* A narrow window: each section is its icon with the name under it. */
  @media (width < 64rem) {
    .sidebar {
      padding-inline: var(--space-1);
      text-align: center;
    }
    .identity {
      grid-template-columns: minmax(0, 1fr);
      padding: 0;
    }
    .session {
      grid-area: auto;
      justify-content: center;
    }
    .version {
      padding: 0;
    }
    .version .word {
      display: none;
    }
    nav a {
      position: relative;
      flex-direction: column;
      justify-content: center;
      gap: 2px;
      min-block-size: 3.25rem;
      padding: 0;
      font-size: var(--text-xs);
      line-height: var(--leading-tight);
    }
    .nav-count {
      position: absolute;
      inset-block-start: var(--space-1);
      inset-inline-start: calc(50% + var(--space-1));
      padding: 0 var(--space-1);
      line-height: var(--leading-tight);
    }
  }
  /* Phones: the name, the version and the appearance at the top, and the six sections in a bar at the bottom, in reach of a thumb. */
  @media (width < 48rem) {
    .shell {
      display: block;
    }
    .sidebar {
      position: static;
      flex-direction: row;
      align-items: center;
      gap: var(--space-2);
      block-size: var(--topbar-h);
      padding: 0 var(--space-1) 0 var(--page-inset);
      border-inline-end: 0;
      overflow: visible;
      text-align: start;
    }
    .identity {
      display: contents;
    }
    .host {
      min-inline-size: 0;
    }
    .version {
      margin-inline-start: auto;
    }
    .session {
      --control-height: 2.75rem;
      order: 1;
    }
    nav {
      position: fixed;
      inset: auto 0 0;
      z-index: 10;
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 0;
      min-block-size: var(--bottom-inset);
      padding-block-end: env(safe-area-inset-bottom);
      border-block-start: 1px solid var(--border);
      background: var(--surface);
    }
    nav a {
      min-block-size: var(--bottom-inset);
      border-radius: 0;
    }
    nav a[aria-current="page"] {
      background: none;
      box-shadow: inset 0 2px 0 var(--accent);
    }
    nav a:focus-visible {
      outline-offset: -2px;
    }
  }
  @media (forced-colors: active) {
    nav a[aria-current="page"] {
      outline: 2px solid Highlight;
      outline-offset: -2px;
    }
  }
</style>
