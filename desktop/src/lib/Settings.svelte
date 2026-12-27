<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { api, apiPost, type PostResponses, appHref, pickFolder } from "./client";
  import SettingsBundleCard from "./SettingsBundle.svelte";
  import SettingsFieldControl from "./SettingsField.svelte";
  import Connections from "./Connections.svelte";
  import EmbeddingSettings from "./EmbeddingSettings.svelte";
  import Software from "./Software.svelte";
  import Icon from "./Icon.svelte";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Time from "./ui/Time.svelte";
  import { number, percent, plural } from "./format";
  import { configurationChanges, fieldText, provenance, valueAt } from "./settings-presenter";
  import type { SettingsBundleResponse, SettingsConfig, SettingsGroup } from "./settings-presenter";
  import type { Bundle } from "./types";
  import { navigate } from "./navigation";
  import { showToast } from "./state/toasts.svelte";
  import { bundleRenamed, refreshBundles } from "./state/workspace.svelte";
  let {
    bundles = [],
    route = "bundles",
    query = new URLSearchParams(),
  }: { bundles?: Bundle[]; route?: string; query?: URLSearchParams } = $props();
  let config = $state<SettingsConfig | null>(null),
    listing = $state<SettingsBundleResponse | null>(null);
  let error = $state<unknown>(null),
    busy = $state(false),
    loading = $state(true),
    generation = 0;
  let refreshButton = $state<HTMLButtonElement>();
  let sourceInput = $state<HTMLInputElement>(),
    source = $state(""),
    name = $state(""),
    writable = $state(false),
    key = $state(""),
    value = $state(""),
    unset = $state(false);
  let initial = $state<Record<string, string>>({}),
    drafts = $state<Record<string, string>>({});
  let resetKeys = new Set<string>();
  let renameNotes = $state<string[]>([]);
  const groups = $derived(buildGroups(config, listing, bundles));
  const selectedGroup = $derived(query.get("section") || "library-settings");
  const manageName = $derived(route === "bundles" ? (query.get("manage") ?? "") : "");
  /** A newly loaded configuration becomes the form's baseline; edits not yet saved in other groups are kept. */
  function resetDrafts(loaded: SettingsConfig) {
    const next = Object.fromEntries(
      groups.flatMap((group) =>
        group.fields.map((field) => [field.key, fieldText(valueAt(loaded.config, field.key), field.kind)]),
      ),
    );
    const retained = Object.fromEntries(
      Object.entries(drafts).filter(
        ([key, value]) =>
          key in next &&
          value !== (initial[key] ?? "") &&
          ![...resetKeys].some((saved) => key === saved || key.startsWith(`${saved}.`)),
      ),
    );
    initial = next;
    drafts = { ...next, ...retained };
    resetKeys = new Set();
  }
  const sourceMap = $derived(new Map(config?.entries.map((entry) => [entry.path, entry.source]) ?? []));
  const editCounts = $derived(Object.fromEntries(groups.map((group) => [group.id, changed(group, initial, drafts)])));
  const effectiveGroups = $derived(
    [...new Set((config?.entries ?? []).map((entry) => entry.path.split(".")[0]))].sort(),
  );
  const filteredEffective = $derived(
    (config?.entries ?? []).filter(
      (entry) => !query.get("filter") || entry.path.toLowerCase().includes(query.get("filter")!.toLowerCase()),
    ),
  );
  // The section the address names is opened, focused and scrolled to once the configuration is on screen.
  $effect(() => {
    if (config && route === "config") void revealSection(query.get("section"));
  });
  async function revealSection(id: string | null) {
    if (!id) return;
    await tick();
    const heading = document.getElementById(id);
    if (!heading) return;
    const disclosure = heading.closest("details");
    if (disclosure) disclosure.open = true;
    heading.tabIndex = -1;
    heading.focus();
    heading.scrollIntoView({ block: "start" });
  }
  function buildGroups(
    config: SettingsConfig | null,
    listing: SettingsBundleResponse | null,
    bundles: Bundle[],
  ): SettingsGroup[] {
    const names = listing?.bundles.map((bundle) => bundle.name) ?? bundles.map((bundle) => bundle.name);
    const options: Array<[string, string]> = [
      ["", "Automatic"],
      ...names.map((name) => [name, name] as [string, string]),
    ];
    const target = config?.automaticWriteTarget;
    const blockers = new Map((listing?.bundles ?? bundles).map((bundle) => [bundle.name, bundle.writeBlocker]));
    const unavailableWrites = [...blockers].filter(([, blocker]) => blocker !== null).map(([name]) => name);
    const groups: SettingsGroup[] = [
      {
        id: "search-settings",
        title: "Search",
        description: "How search finds and ranks assets.",
        fields: [
          {
            key: "semanticSearchMode",
            label: "Semantic search",
            kind: "select",
            options: [
              ["off", "Off"],
              ["auto", "Auto"],
            ],
            hint: "Auto uses embeddings when available and keyword search otherwise.",
          },
          {
            key: "search.defaultExcludeTypes",
            label: "Hide these types by default",
            kind: "list",
            placeholder: "memory, script",
            hint: "Comma-separated types excluded unless explicitly requested.",
          },
        ],
      },
      {
        id: "library-settings",
        title: "Library defaults",
        description: "Where akm reads by default and saves new content.",
        fields: [
          { key: "defaultBundle", label: "Default bundle", kind: "select", options },
          {
            key: "defaultWriteTarget",
            label: "Save new content in",
            kind: "select",
            disabledOptions: unavailableWrites,
            hint: blockers.get(String(config?.config.defaultWriteTarget ?? "")) ?? "The bundle has to accept changes.",
            options: [
              [
                "",
                target
                  ? target.workingStash
                    ? "Automatic (default folder)"
                    : `Automatic (${target.name})`
                  : "None (create a library first)",
              ],
              ...names.map(
                (name) => [name, unavailableWrites.includes(name) ? `${name} (read only)` : name] as [string, string],
              ),
            ],
          },
          { key: "archiveRetentionDays", label: "Keep archived assets for (days)", kind: "number" },
          {
            key: "feedback.requireReason",
            label: "Require a reason with positive feedback too",
            kind: "boolean",
            hint: "Negative feedback always requires a reason.",
          },
        ],
      },
      {
        id: "usage-report-settings",
        title: "Usage reports",
        description:
          "A count of what is used and set up, sent with a random install id. It never holds content or names.",
        fields: [
          {
            key: "usage.report",
            label: "Send a daily usage report",
            kind: "boolean",
            hint: "At most once a day each from akm and AKM Desktop. The setting applies to both.",
          },
        ],
      },
      {
        id: "output-settings",
        title: "Command output",
        description: "What the akm command prints when it is given no format or detail option.",
        fields: [
          {
            key: "output.format",
            label: "Format",
            kind: "select",
            options: [
              ["", "Automatic"],
              ...["json", "yaml", "text", "jsonl", "md"].map((value) => [value, value] as [string, string]),
            ],
          },
          {
            key: "output.detail",
            label: "Detail",
            kind: "select",
            options: [
              ["", "Automatic"],
              ...["brief", "normal", "full"].map((value) => [value, value] as [string, string]),
            ],
          },
        ],
      },
    ];
    return groups.sort((a, b) => (a.id === "library-settings" ? -1 : b.id === "library-settings" ? 1 : 0));
  }
  function changed(group: SettingsGroup, initial: Record<string, string>, drafts: Record<string, string>) {
    const changes = configurationChanges(group.fields, initial, drafts);
    return Object.keys(changes.set).length + changes.unset.length;
  }
  async function load() {
    const mine = ++generation;
    loading = true;
    error = null;
    try {
      const [nextConfig, nextListing] = await Promise.all([api("/config"), api("/bundles")]);
      if (mine === generation) {
        listing = nextListing;
        config = nextConfig;
        resetDrafts(nextConfig);
      }
    } catch (cause) {
      if (mine === generation) {
        error = cause;
      }
    } finally {
      if (mine === generation) loading = false;
    }
  }
  async function action(path: keyof PostResponses, body: unknown) {
    busy = true;
    error = null;
    renameNotes = [];
    try {
      const result = path === "/bundles/rename" ? await apiPost(path, body) : null;
      const changed = path === "/bundles/rename" ? result : await apiPost(path, body);
      let receipt =
        changed && typeof changed === "object" && "saved" in changed && changed.saved === false
          ? "No setting needed to change"
          : path === "/config/set"
            ? "Settings saved"
            : path === "/bundles/add"
              ? "Bundle added"
              : "Bundle saved";
      if (path === "/config/set" && body && typeof body === "object") {
        const submitted = body as { set?: Record<string, unknown>; unset?: string[] };
        resetKeys = new Set([...Object.keys(submitted.set ?? {}), ...(submitted.unset ?? [])]);
      }
      await refreshBundles();
      await load();
      if (path === "/bundles/remove") await navigate("/settings/bundles");
      if (result?.oldId && result.newId) {
        receipt = `Renamed ${result.oldId} to ${result.newId}`;
        renameNotes = [
          ...(result.contentRefs ?? []).map((file) => `${file} still uses the old name.`),
          ...(result.activeWorkflowRuns?.length
            ? [`${plural(result.activeWorkflowRuns.length, "running workflow")} will finish with the old name.`]
            : []),
          ...(result.taskSync?.ok === false
            ? ["The schedules still use the old name. Run akm doctor scheduler sync in a terminal."]
            : []),
        ];
        bundleRenamed(result.oldId, result.newId);
        await navigate("/settings/bundles?manage=" + encodeURIComponent(result.newId));
      }
      showToast({ title: receipt });
    } catch (cause) {
      error = cause;
    } finally {
      busy = false;
    }
  }
  /** Refresh is disabled while it loads, which drops focus: the button has it again when the page is back. */
  async function refresh() {
    await refreshBundles();
    await load();
    await tick();
    if (document.activeElement === document.body) refreshButton?.focus();
  }
  async function browse() {
    error = null;
    try {
      const folder = await pickFolder(source);
      if (folder !== null) source = folder;
    } catch (cause) {
      error = cause;
    }
    await tick();
    sourceInput?.focus();
  }
  const views = [
    { route: "bundles", name: "Bundles and index" },
    { route: "connections", name: "Connections" },
    { route: "config", name: "Configuration" },
    { route: "software", name: "Software" },
  ];
  onMount(load);
  onDestroy(() => {
    generation++;
  });
</script>

<PageHeader
  title="Settings"
  tabs={views.map((view) => ({ name: view.name, href: appHref(`/settings/${view.route}`) }))}
  current={views.find((view) => view.route === route)?.name}
>
  {#snippet actions()}
    {#if route !== "software" && route !== "connections"}<button
        class="btn-quiet"
        bind:this={refreshButton}
        disabled={busy || loading}
        onclick={refresh}><Icon name="refresh" /> Refresh</button
      >{/if}
  {/snippet}
</PageHeader>
{#if route === "software"}<Software />{:else if route === "connections"}<Connections {query} />{:else}
  {#if error}{#if config}<ErrorBlock title="The change was not saved" {error} />{:else}<ErrorBlock
        title="Settings could not load"
        {error}
        retry={load}
      />{/if}{/if}
  {#if renameNotes.length}<Notice tone="warn" title="The rename needs a follow-up"
      ><ul>
        {#each renameNotes as note}<li>{note}</li>{/each}
      </ul></Notice
    >{/if}
  {#if loading && !config}<Loading label="Loading settings…" rows={8} />{:else if route !== "config"}
    <p class="muted" hidden={!!manageName}>
      Default bundle: <strong>{listing?.defaultBundle ?? "none yet"}</strong>. Save new content in:
      <strong>{listing?.defaultWriteTarget ?? "a bundle chosen automatically"}</strong>.
      <a href={appHref("/settings/config")}>Change library defaults</a>
      <a href={appHref("/setup")}>Run setup again</a>
    </p>
    {#if manageName}<a class="bundle-back" href={appHref("/settings/bundles")}
        ><Icon name="arrow-left" size={16} /> Back to bundles</a
      >{/if}
    <section
      class="settings-section bundle-section"
      class:manage-view={!!manageName}
      aria-label={manageName ? "Bundle management" : "Configured bundles"}
    >
      <div class="settings-intro" hidden={!!manageName}>
        <h2 id="configured-bundles">Bundles</h2>
      </div>
      <div class="bundle-panels" class:managing={!!manageName}>
        {#if listing?.workingStash}<article class="card" hidden={!!manageName}>
            <h3>Default folder</h3>
            <p class="mono wrap">{listing.workingStash.path}</p>
            <p>
              {listing.workingStash.git?.error
                ? `Git could not be read: ${listing.workingStash.git.error}`
                : listing.workingStash.git
                  ? `Branch ${listing.workingStash.git.branch ?? "detached HEAD"}${listing.workingStash.git.uncommitted ? `, ${plural(listing.workingStash.git.uncommitted, "uncommitted file")}` : ""}`
                  : "Not a Git repository."}
            </p>
          </article>{/if}{#each listing?.bundles ?? [] as bundle (bundle.name)}<SettingsBundleCard
            {bundle}
            {action}
            busy={busy || loading}
            managing={manageName === bundle.name}
            hidden={!!manageName && manageName !== bundle.name}
          />{/each}{#if manageName && listing && !listing.bundles.some((bundle) => bundle.name === manageName)}<Empty
            text="This bundle was removed."><a href={appHref("/settings/bundles")}>View bundles</a></Empty
          >{:else if listing && !listing.bundles.length}<Empty text="No bundles yet. Add one below." />{/if}
      </div>
    </section>
    <div hidden={!!manageName}>
      <section class="settings-section" aria-labelledby="register-bundle">
        <div class="settings-intro">
          <h2 id="register-bundle">Add a bundle</h2>
          <p>akm finds the format, checks the content and indexes it.</p>
        </div>
        <form
          class="card settings-card"
          onsubmit={(event) => {
            event.preventDefault();
            void action("/bundles/add", { source, name, writable });
          }}
        >
          <div class="settings-fields">
            <div class="field">
              <label class="field-label" for="bundle-source">Location</label>
              <div class="field-control">
                <input
                  id="bundle-source"
                  bind:this={sourceInput}
                  bind:value={source}
                  required
                  placeholder="A folder, a Git address, an npm package or a website"
                  autocomplete="off"
                /><button class="btn-secondary" type="button" onclick={browse}>Browse folders…</button>
              </div>
            </div>
            <label class="field">Name<input bind:value={name} placeholder="Taken from the location" /></label>
            <div>
              <label class="check-label"
                ><input type="checkbox" bind:checked={writable} /> Allow changes to a Git bundle</label
              >
              <p class="field-hint">A folder on this computer always accepts changes.</p>
            </div>
          </div>
          <div class="settings-footer"><button disabled={busy}>Add bundle</button></div>
        </form>
      </section>
      {#if listing}<section class="settings-section" aria-labelledby="index-status">
          <div class="settings-intro">
            <h2 id="index-status">Search index</h2>
          </div>
          <div class="card">
            <dl class="index-facts">
              <dt>Assets</dt>
              <dd>{number(listing.index.entryCount)}</dd>
              <dt>Last built</dt>
              <dd><Time value={listing.index.lastBuiltAt} missing="Never" /></dd>
              <dt>Embeddings</dt>
              <dd>
                {listing.index.embeddingCount === 0
                  ? "Not built"
                  : `${number(listing.index.embeddingCount)}${listing.index.embeddingCoverage === null ? "" : `, ${percent(listing.index.embeddingCoverage)} of the assets`}`}
              </dd>
              <dt>Semantic search</dt>
              <dd>
                {listing.index.semanticSearch
                  ? listing.index.semanticSearch.mode === "off"
                    ? "Off"
                    : `${listing.index.semanticSearch.mode === "auto" ? "Automatic" : listing.index.semanticSearch.mode}, ${listing.index.semanticSearch.status}`
                  : "No data"}
              </dd>
            </dl>
            {#if listing.index.unavailable}<p class="notice notice-warn">
                Index unavailable: {typeof listing.index.unavailable === "string"
                  ? listing.index.unavailable
                  : JSON.stringify(listing.index.unavailable)}
              </p>{/if}{#if listing.index.unreadable}<p class="notice notice-warn">
                Index unreadable: {typeof listing.index.unreadable === "string"
                  ? listing.index.unreadable
                  : JSON.stringify(listing.index.unreadable)}
              </p>{/if}
            <table>
              <caption>Indexed asset types</caption><thead><tr><th>Type</th><th class="num">Assets</th></tr></thead
              ><tbody
                >{#each Object.entries(listing.index.byType) as [type, count]}<tr
                    ><th>{type}</th><td class="num">{number(count)}</td></tr
                  >{/each}</tbody
              >
            </table>
          </div>
        </section>{/if}
    </div>
  {:else if config}
    <div class="configuration-workspace">
      <aside class="configuration-navigation">
        <nav aria-label="Configuration sections">
          {#each groups as group}<a
              href={appHref(`/settings/config?section=${group.id}`)}
              aria-current={selectedGroup === group.id ? "page" : undefined}
              >{group.title}{#if editCounts[group.id]}<span aria-label="Unsaved changes">•</span>{/if}</a
            >{/each}<a
            href={appHref("/settings/config?section=embedding-settings")}
            aria-current={selectedGroup === "embedding-settings" ? "page" : undefined}>Embeddings</a
          ><a
            href={appHref("/settings/config?section=advanced-settings")}
            aria-current={selectedGroup === "advanced-settings" ? "page" : undefined}>Advanced</a
          >
        </nav>
        <label class="configuration-select"
          >Settings section<select
            value={selectedGroup}
            onchange={(event) => navigate(`/settings/config?section=${event.currentTarget.value}`)}
            >{#each groups as group}<option value={group.id}>{group.title}</option>{/each}<option
              value="embedding-settings">Embeddings</option
            ><option value="advanced-settings">Advanced</option></select
          ></label
        >
      </aside>
      <div class="configuration-content">
        <p class="config-location muted small">Saved in <span class="mono wrap">{config.path}</span></p>
        {#if !config.exists}<p class="notice">There is no config file yet. Saving creates one.</p>{/if}
        {#each groups as group (group.id)}<section
            class="settings-section configuration-group"
            aria-labelledby={group.id}
            hidden={selectedGroup !== group.id}
          >
            <div class="settings-intro">
              <h2 id={group.id}>{group.title}</h2>
              <p>{group.description}</p>
            </div>
            <form
              class="card settings-card"
              onsubmit={(event) => {
                event.preventDefault();
                void action("/config/set", configurationChanges(group.fields, initial, drafts));
              }}
            >
              <div class="settings-fields">
                {#each group.fields as field (field.key)}<SettingsFieldControl
                    {field}
                    bind:value={drafts[field.key]}
                    source={sourceMap.get(field.key)}
                    disabled={busy || loading}
                  />{/each}
              </div>
              <div class="settings-footer">
                <span class="muted small"
                  >{editCounts[group.id] ? plural(editCounts[group.id]!, "unsaved change") : "No unsaved changes"}</span
                >
                <div class="btn-row">
                  <button
                    class="btn-secondary"
                    type="button"
                    disabled={busy || !editCounts[group.id]}
                    onclick={() =>
                      (drafts = {
                        ...drafts,
                        ...Object.fromEntries(group.fields.map((field) => [field.key, initial[field.key]])),
                      })}>Reset changes</button
                  ><button disabled={busy || !editCounts[group.id]}>Save {group.title.toLowerCase()}</button>
                </div>
              </div>
            </form>
          </section>{/each}
        <section
          class="settings-section configuration-group"
          aria-labelledby="embedding-settings"
          hidden={selectedGroup !== "embedding-settings"}
        >
          <div class="settings-intro">
            <h2 id="embedding-settings">Embeddings</h2>
            <p>The model that turns assets into vectors for semantic search.</p>
          </div>
          <EmbeddingSettings
            {config}
            saved={async () => {
              showToast({ title: "Embedding settings saved" });
              await load();
            }}
          />
        </section>
        <div hidden={selectedGroup !== "advanced-settings"}>
          <section class="settings-section configuration-group" aria-labelledby="advanced-settings">
            <div class="settings-intro">
              <h2 id="advanced-settings">Advanced</h2>
              <p>Set any configuration key. Objects and lists take JSON.</p>
            </div>
            <form
              class="card settings-card"
              onsubmit={(event) => {
                event.preventDefault();
                void action("/config/set", unset || !value.trim() ? { unset: [key] } : { set: { [key]: value } });
              }}
            >
              <div class="settings-fields">
                <label class="field"
                  >Configuration key<input
                    bind:value={key}
                    required
                    list="config-keys"
                    placeholder="improve.processes.reflect.enabled"
                  /></label
                ><datalist id="config-keys"
                  >{#each config.entries as entry}<option value={entry.path}></option>{/each}</datalist
                ><label class="field"
                  >Value<input bind:value disabled={unset} placeholder="String, boolean, number or JSON" /></label
                ><label class="check-label"><input type="checkbox" bind:checked={unset} /> Remove the saved value</label
                >
              </div>
              <div class="settings-footer"><button disabled={busy}>Save setting</button></div>
            </form>
          </section>
          <section class="effective-config">
            <h2>All settings in use</h2>
            <p class="muted">Read only. Secrets are hidden.</p>
            {#each effectiveGroups as group}<details class="group">
                <summary>{group}</summary>
                <div class="table-wrap">
                  <table>
                    <caption>{group} settings</caption><thead><tr><th>Key</th><th>Value</th><th>Set by</th></tr></thead
                    ><tbody
                      >{#each filteredEffective.filter((entry) => entry.path.split(".")[0] === group) as entry}<tr
                          ><th class="mono wrap">{entry.path}</th><td class="mono wrap"
                            >{typeof entry.value === "string" ? entry.value : JSON.stringify(entry.value)}</td
                          ><td>{provenance(entry.source)}</td></tr
                        >{/each}</tbody
                    >
                  </table>
                </div>
              </details>{/each}
          </section>
          {#if config.harnesses.length}<details class="group">
              <summary>Configured agents</summary>
              <table>
                <caption>Agents</caption><thead><tr><th>Name</th><th>Platform</th></tr></thead><tbody
                  >{#each config.harnesses as harness}<tr
                      ><th>{harness.name}</th><td
                        >{("platform" in harness ? harness.platform : undefined) ?? "Not recorded"}</td
                      ></tr
                    >{/each}</tbody
                >
              </table>
            </details>{/if}
          <details class="group">
            <summary>akm environment ({plural(config.env.length, "variable")})</summary>
            <div class="table-wrap">
              <table>
                <caption>Environment variables</caption><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody
                  >{#each config.env as entry}<tr
                      ><th class="mono wrap">{entry.name}</th><td class="mono wrap">{entry.value}</td></tr
                    >{/each}</tbody
                >
              </table>
            </div>
          </details>
        </div>
      </div>
    </div>
  {/if}
{/if}

<style>
  .settings-section {
    margin-block-start: var(--space-6);
  }
  .settings-section[hidden] {
    display: none;
  }
  .settings-intro {
    margin-block-end: var(--space-4);
  }
  .settings-intro h2 {
    margin-block-end: var(--space-1);
  }
  .settings-intro p {
    max-width: 65ch;
    margin: 0;
    color: var(--muted);
  }
  .settings-card {
    max-width: var(--reading-max);
    padding: 0;
    background: none;
  }
  .settings-card .settings-fields {
    max-width: 35rem;
  }
  p a {
    margin-inline-start: var(--space-3);
  }
  .bundle-back {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    margin-block-end: var(--space-4);
  }
  .bundle-panels {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
    gap: var(--space-4);
    min-width: 0;
  }
  .manage-view {
    margin: 0;
  }
  .bundle-panels.managing {
    display: block;
  }
  .configuration-workspace {
    display: grid;
    grid-template-columns: 12rem minmax(0, 48rem);
    gap: var(--space-7);
    align-items: start;
  }
  .configuration-navigation {
    position: sticky;
    top: calc(var(--top-inset) + var(--space-5));
  }
  .configuration-navigation nav {
    display: grid;
    gap: var(--space-1);
  }
  .configuration-navigation a {
    display: flex;
    justify-content: space-between;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-small);
    color: var(--muted);
    font-weight: var(--weight-medium);
    text-decoration: none;
  }
  .configuration-navigation a:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .configuration-navigation a[aria-current="page"] {
    background: var(--accent-bg);
    color: var(--link);
  }
  .configuration-select {
    display: none;
  }
  .configuration-content {
    min-width: 0;
  }
  .configuration-group {
    margin-block-start: 0;
  }
  .config-location {
    margin: 0 0 var(--space-4);
    overflow-wrap: anywhere;
  }
  .index-facts {
    display: grid;
    grid-template-columns: minmax(6rem, 12rem) minmax(0, 1fr);
    gap: var(--space-2) var(--space-4);
    margin: 0 0 var(--space-4);
  }
  .index-facts dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .index-facts dt {
    color: var(--muted);
  }
  @media (width < 48rem) {
    .configuration-workspace {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-4);
    }
    .configuration-navigation {
      position: static;
    }
    .configuration-navigation nav {
      display: none;
    }
    .configuration-select {
      display: grid;
      gap: var(--space-1);
      font-weight: var(--weight-medium);
    }
  }
</style>
