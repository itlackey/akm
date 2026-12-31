<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { tick } from "svelte";
  import type { Answer } from "./answers.svelte";
  import { holdReason, skewAdvice, UNVERIFIED_RELEASE } from "./engine-skew";
  import Icon from "./Icon.svelte";
  import AgentMark from "./ui/AgentMark.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Time from "./ui/Time.svelte";
  import Unread from "./ui/Unread.svelte";
  import { harnessLabel, pluginChannel, pluginLine, pluginPlan } from "./setup-model";
  import {
    actSoftware as act,
    followSoftware,
    runSoftware,
    savePreference,
    software,
    type SoftwareSnapshot,
  } from "./state/software.svelte";
  import { showToast } from "./state/toasts.svelte";
  import { channelWords, planIsFor, planText, upgradeOutcomeText } from "./upgrade-outcome";
  const releases = "https://github.com/itlackey/akm/releases";
  let { answer }: { answer: Answer<SoftwareSnapshot> } = $props();
  const data = $derived(answer.current),
    submitting = $derived(software.submitting);
  // The one release channel for the host's CLI and plugins (the same rule as setup).
  const channel = $derived(
    pluginChannel(data?.engine, data?.preferences?.pluginChannel, data?.host.upgrade?.currentChannel),
  );
  const hostBusy = $derived(submitting || Boolean(data && data.host.phase !== "idle"));
  const updateBusy = $derived(submitting || Boolean(data?.desktop.menu?.busy));
  const skew = $derived(data?.hostVersion?.skew);
  const upgrade = $derived(data?.host.upgrade);
  const planned = $derived(planIsFor(upgrade, channel));
  const held = $derived(planned && data?.hostVersion?.upgrade === "held");
  const unverified = $derived(planned && data?.hostVersion?.upgrade === "unknown");
  const advice = $derived(skewAdvice(data?.engine, data?.host.cli?.version, data?.hostVersion));
  /** akm's plan has something to do, or no plan says that it has not. */
  const updatable = $derived(
    !planned ||
      unverified ||
      upgrade?.updateAvailable ||
      (upgrade?.plugins ?? []).some((item) => !["current", "skipped"].includes(item.outcome ?? "")),
  );
  const agents = $derived(data?.host.harnesses.filter((harness) => harness.installed) ?? []);
  const absent = $derived(data?.host.harnesses.filter((harness) => !harness.installed).map(harnessLabel) ?? []);
  // The plugins the last update changed, or could not: one it left as it was is already said in its own row.
  const outcomes = $derived(
    (data?.host.action?.upgrade?.plugins ?? []).filter((item) =>
      ["updated", "deferred", "failed"].includes(item.outcome ?? ""),
    ),
  );
  // Desktop's own update state, from the main process (electron-updater).
  const update = $derived(data?.desktop.update);
  const embeddedPrerelease = $derived(/^\d+\.\d+\.\d+-/.test(data?.desktop.version ?? ""));
  // The line followed: what the updater reports, else the saved choice, else the embedded version's own stage.
  const updateChannel = $derived(
    update?.channel ?? data?.preferences?.updateChannel ?? (embeddedPrerelease ? "prerelease" : "stable"),
  );
  // A prerelease that follows stable releases waits for the next one; said as that choice's description.
  const waitsForStable = $derived(updateChannel === "stable" && embeddedPrerelease);
  const checksDesktop = $derived(update && update.state !== "unsupported");
  const whyUnchecked: Record<string, string> = {
    off: "Turned off by AKM_DESKTOP_UPDATES=off",
    "not-appimage": "On Linux, only the AppImage checks for updates",
    development: "A development run does not check for updates",
  };
  // What the host is doing, in words, for the status line a screen reader hears.
  const phases: Record<string, string> = {
    check: "Checking akm and the plugins…",
    "install-cli": "Installing akm…",
    "upgrade-cli": "Updating akm and the plugins…",
    "install-plugin": "Installing the plugin…",
  };
  // The Desktop choice that is saved but has not reached the running updater; Try again sends it again.
  let unapplied = $state<{ value: string; reason: string } | null>(null);
  async function choose(key: "updateChannel" | "pluginChannel", value: string) {
    if (key === "updateChannel") unapplied = null;
    const result = await savePreference(key, value);
    if (!result) return;
    if (result.applied === false) {
      unapplied = { value, reason: result.applyError ?? "" };
      return;
    }
    showToast({ title: "Release channel saved" });
    // The choice changes what Update does, so the plan for it is asked for at once.
    if (key === "pluginChannel") await run("check", {}, "host-cli");
  }
  /**
   * Run a host action from its button and wait for it. The button stays focusable while busy; if it is gone when the
   * action ends (an installed plugin has no install button), focus goes to `fallback`, never to the page.
   */
  async function run(action: string, details: Record<string, unknown>, fallback: string) {
    if (hostBusy) return;
    await runSoftware(action, details);
    await tick();
    if (document.activeElement === document.body) document.getElementById(fallback)?.focus();
  }
  /** One check for everything on the page: Desktop's own, where this copy has one, and the host's. */
  async function check() {
    if (hostBusy) return;
    if (checksDesktop && update && !["checking", "downloading", "downloaded"].includes(update.state))
      await act("desktop-update-check");
    await run("check", {}, "host-cli");
  }
  followSoftware();
</script>

{#snippet version(value: string | undefined)}{#if value}<span class="version">{value}</span>{/if}{/snippet}

<div>
  {#if software.error}<ErrorBlock title="That did not work" error={software.error} />{/if}
  {#if data && answer.error}<ErrorBlock
      title="This page could not load"
      error={answer.error}
      retry={() => answer.refresh()}
    />{/if}
  {#if !data}<Unread {answer} title="This page could not load" label="Loading software…" rows={8} />{:else}
    <div class="columns">
      <div>
        <div class="section-head">
          <h2>Programs</h2>
          <button
            class="btn-secondary icon-label"
            aria-disabled={hostBusy || updateBusy}
            onclick={() => !updateBusy && check()}><Icon name="refresh" />Check for updates</button
          >
        </div>
        <section class="program" aria-labelledby="desktop-software">
          <div class="row">
            <h3 id="desktop-software">AKM Desktop {@render version(data.desktop.version)}</h3>
            <!-- One live region whose text changes, so each update state is heard and not only repainted. -->
            <p role="status" id="desktop-update-status">
              {#if update?.state === "checking"}Checking for updates…
              {:else if update?.state === "current"}Up to date
              {:else if update?.state === "downloading"}Downloading version {update.version}{update.percent ===
                undefined
                  ? ""
                  : ` (${update.percent}%)`}. It installs when you quit AKM Desktop.
              {:else if update?.state === "downloaded"}Version {update.version} is ready. It installs when you quit AKM Desktop.
              {:else if update?.state === "available"}Version {update.version} is available.
                <a href="{releases}/tag/v{update.version}">Download version {update.version}</a>
              {:else if update?.state === "error"}{update.during === "download"
                  ? `Could not download version ${update.version ?? ""}. It is tried again in six hours.`
                  : "Could not check for updates."}
                <a href={releases}>Check the releases page</a>
              {:else}{update?.state === "unsupported" && update.reason === "off"
                  ? "Update checks are turned off."
                  : "It does not update by itself."}
                <a href={releases}>Check the releases page</a>{/if}
            </p>
          </div>
          {#if update?.state === "error" && update.error}<pre class="original">{update.error}</pre>{/if}
        </section>
        {#if data.desktop.menu?.supported}
          <section class="program" aria-labelledby="desktop-menu">
            <div class="row">
              <h3 id="desktop-menu">Application menu</h3>
              <div>
                <p role="status">
                  {data.desktop.menu.busy
                    ? "Installing menu entry…"
                    : data.desktop.menu.installed
                      ? "Added to your application menu"
                      : "Not added"}
                </p>
                {#if data.desktop.menu.installed && !data.desktop.menu.runningInstalledCopy}<p class="field-hint">
                    Close this download and open AKM Desktop from your application menu. Replace that copy to update.
                  </p>
                {:else if !data.desktop.menu.installed}<p class="field-hint">Installs for your account only.</p>{/if}
              </div>
              <button
                class="btn-secondary"
                aria-disabled={updateBusy}
                onclick={() => !updateBusy && act("desktop-menu-install")}
              >
                {data.desktop.menu.installed
                  ? data.desktop.menu.runningInstalledCopy
                    ? "Repair menu entry"
                    : "Replace menu copy…"
                  : "Add to application menu"}
              </button>
            </div>
            {#if data.desktop.menu.error}<p class="notice notice-warn" role="alert">{data.desktop.menu.error}</p>{/if}
          </section>
        {/if}
        <section class="program" aria-labelledby="host-cli" aria-busy={hostBusy}>
          <div class="row">
            <h3 id="host-cli" tabindex="-1">akm {@render version(data.host.cli?.version)}</h3>
            <p role="status">
              {data.host.phase !== "idle"
                ? (phases[data.host.phase] ?? "Working…")
                : !data.host.cli
                  ? "Not checked"
                  : !data.host.cli.installed
                    ? "Not installed"
                    : !data.host.cli.runnable
                      ? "Installed, but it does not run"
                      : !upgrade
                        ? "Installed"
                        : !planned
                          ? "Not checked yet"
                          : unverified
                            ? "The update could not be verified"
                            : upgrade.updateAvailable
                              ? `Version ${upgrade.latestVersion} is available`
                              : "Up to date"}
            </p>
            <!-- Busy buttons stay focusable (aria-disabled, not disabled): a disabled button drops keyboard focus to the page. -->
            <div class="btn-row">
              {#if data.host.cli && !data.host.cli.installed}<button
                  aria-disabled={hostBusy}
                  onclick={() => run("install-cli", {}, "host-cli")}>Install akm</button
                >
              {:else if data.host.cli?.runnable}
                {#if data.host.cliManaged && skew === "host-older"}<button
                    class="btn-secondary"
                    aria-disabled={hostBusy}
                    onclick={() => run("install-cli", {}, "host-cli")}>Match this app's version</button
                  >{/if}
                {#if updatable}<button
                    aria-disabled={hostBusy || held || unverified}
                    aria-describedby={held ? "host-cli-behind" : unverified ? "host-cli-unverified" : undefined}
                    onclick={() => !held && !unverified && run("upgrade-cli", {}, "host-cli")}
                    >Update akm and plugins</button
                  >{/if}
              {:else if data.host.cli?.installed && data.host.cliManaged}<button
                  aria-disabled={hostBusy}
                  onclick={() => run("install-cli", {}, "host-cli")}>Repair akm</button
                >{/if}
              {#if data.host.consent === "cli"}<button
                  aria-disabled={hostBusy}
                  onclick={() => run("install-cli", { consent: true }, "host-cli")}
                  >Replace it with the release that matches this app</button
                >{/if}
            </div>
          </div>
          {#if data.host.error}<p class="notice notice-warn" role="alert">{data.host.error}</p>
            {#if data.host.errorDetail}<pre class="original">{data.host.errorDetail}</pre>{/if}{/if}
          {#if data.host.cli?.installed && !data.host.cli.runnable && !data.host.cliManaged}<p
              class="notice notice-warn"
            >
              AKM Desktop did not install this akm, so it does not replace it. Reinstall it the way you installed it, or
              remove it and use Install akm.
            </p>{/if}
          {#if data.host.unsettled}<p class="notice notice-warn" role="status">
              The earlier {data.host.unsettled} was stopped and may still be running. Check for updates before you try again.
            </p>{/if}
          <!-- The region is always there, so a receipt arriving in it is announced. -->
          <div role="status">
            {#if data.host.receipt}<p class="notice">{data.host.receipt}</p>{/if}
            {#each outcomes as item (item.harness)}<p class="field-hint">{upgradeOutcomeText(item)}</p>{/each}
            {#if data.host.upgrade?.installMethod === "package-local"}<p class="field-hint">
                This akm belongs to another package. Update it there.
              </p>{/if}
          </div>
          {#if held}<p class="notice notice-warn" role="status" id="host-cli-behind">
              {holdReason(data.engine, upgrade?.latestVersion)}
            </p>
          {:else if unverified}<p class="notice notice-warn" role="status" id="host-cli-unverified">
              {UNVERIFIED_RELEASE}
            </p>
          {:else if advice}<p class="notice" role="status">{advice}</p>{/if}
        </section>

        <section class="group" aria-labelledby="release-channel">
          <h2 id="release-channel">Release channel</h2>
          <div class="channels">
            {#if data.preferences}<div class="field">
                <label class="field-label" for="desktop-channel">AKM Desktop</label>
                <select
                  id="desktop-channel"
                  value={updateChannel}
                  aria-describedby={waitsForStable ? "desktop-channel-hint" : undefined}
                  onchange={(event) => choose("updateChannel", event.currentTarget.value)}
                  ><option value="stable">Stable</option><option value="prerelease">Prerelease</option></select
                >
                {#if waitsForStable}<p class="field-hint" id="desktop-channel-hint">
                    The next stable release replaces this prerelease. It is never replaced by an older one.
                  </p>{/if}
              </div>{/if}
            <div class="field">
              <label class="field-label" for="akm-channel">akm and its plugins</label>
              <select
                id="akm-channel"
                value={channel}
                onchange={(event) => choose("pluginChannel", event.currentTarget.value)}
                ><option value="latest">Stable</option><option value="next">Prerelease</option></select
              >
            </div>
          </div>
          {#if unapplied}<div class="notice notice-warn" role="status">
              <p>Saved, but the running app has not applied it: {unapplied.reason}</p>
              <button
                class="btn-secondary"
                aria-label="Try applying the update channel again"
                onclick={() => unapplied && choose("updateChannel", unapplied.value)}>Try again</button
              >
            </div>{/if}
          {#if data.preferences?.unreadable}<p class="notice notice-warn" role="alert">
              The saved channel could not be read. Choose it again to check for updates. ({data.preferences.unreadable
                .error})
            </p>{/if}
        </section>
      </div>
      <div>
        <section aria-labelledby="installation">
          <div class="section-head">
            <h2 id="installation">Installation</h2>
            <a href={appHref("/setup")}>Run setup again</a>
          </div>
          <dl class="kv">
            <dt>akm in AKM Desktop</dt>
            <dd>{data.engine}</dd>
            {#if update?.state === "unsupported" && whyUnchecked[update.reason ?? ""]}<dt>Update checks</dt>
              <dd>{whyUnchecked[update.reason ?? ""]}</dd>{/if}
            <dt>akm on this computer</dt>
            <dd class="mono">{data.host.cli?.path ?? `${data.host.cliDirectory} (new installations)`}</dd>
            <dt>Installed by</dt>
            <dd>{upgrade?.installMethod ?? "akm's own installer"}</dd>
            {#if upgrade?.currentChannel}<dt>Follows</dt>
              <dd>{upgrade.currentChannel === "next" ? "Prerelease" : "Stable"}</dd>{/if}
            <dt>Last checked</dt>
            <dd>
              {#if data.host.checkedAt}<Time value={data.host.checkedAt} />{:else}Not yet{/if}
            </dd>
            <dt>Last command</dt>
            <dd class="mono">{data.host.command ?? "Not run"}</dd>
          </dl>
        </section>
        <section class="group" aria-labelledby="harness-plugins" aria-busy={hostBusy}>
          <div class="section-head"><h2 id="harness-plugins">Agent plugins</h2></div>
          <!-- A list: each item is one agent, named first, then its plugin's state and what akm's plan does with it. -->
          {#if agents.length}<ul class="plugin-list" aria-labelledby="harness-plugins">
              {#each agents as harness (harness.id)}
                {const plan = $derived(pluginPlan(harness, upgrade?.plugins))}
                {const followed = $derived(plan?.channel === channel ? "" : channelWords(plan?.channel))}
                <li class="program row">
                  <h3 id="plugin-{harness.id}" tabindex="-1">
                    <AgentMark agent={harness.id} name={harnessLabel(harness)} />
                  </h3>
                  <div>
                    <p>
                      {pluginLine(harness)}{followed ? `, ${followed}` : ""}.
                      {#if plan && planned}{planText(plan)}{/if}
                    </p>
                    {#if harness.plugin?.note}<p class="field-hint">{harness.plugin.note}</p>{/if}
                    {#if harness.plugin?.detail}<pre class="original">{harness.plugin.detail}</pre>{/if}
                  </div>
                  <div class="btn-row">
                    {#if harness.plugin?.state === "missing"}<button
                        class="btn-secondary"
                        aria-disabled={hostBusy}
                        onclick={() => run("install-plugin", { harness: harness.id }, `plugin-${harness.id}`)}
                        >Install plugin for {harnessLabel(harness)}</button
                      >{/if}
                    {#if data.host.consent === harness.id}<button
                        class="btn-secondary"
                        aria-disabled={hostBusy}
                        onclick={() =>
                          run("install-plugin", { harness: harness.id, consent: true }, `plugin-${harness.id}`)}
                        >Install from the marketplace you have</button
                      >{/if}
                  </div>
                </li>
              {/each}
            </ul>{/if}
          {#if absent.length}<p class="muted absent">Not on this computer: {absent.join(", ")}.</p>{/if}
        </section>
      </div>
    </div>
  {/if}
</div>

<style>
  section {
    margin: 0;
  }
  /* One row per program and agent: name and version, how it is, what can be done. */
  .program {
    padding-block: var(--space-4);
    border-block-start: 1px solid var(--border);
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-1) var(--space-5);
    min-block-size: var(--control-height);
    overflow-wrap: anywhere;
  }
  .program.row {
    box-sizing: content-box;
  }
  .row p {
    margin: 0;
  }
  /* What it is and how it is, one under the other, and what can be done at the end of both. */
  .row > :is(.btn-row, button) {
    grid-area: 1 / 2 / span 2;
    justify-content: flex-end;
    margin: 0;
  }
  .row > :not(.btn-row, button) {
    grid-column: 1;
  }
  .row > .btn-row:empty {
    display: none;
  }
  h3 {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--space-2);
    margin: 0;
    font-size: var(--text-s);
  }
  h3 .version {
    color: var(--muted);
    font-weight: normal;
  }
  .group {
    margin-block-start: var(--space-6);
  }
  .columns {
    display: grid;
    gap: var(--space-6) var(--space-7);
    & > div,
    & > section {
      min-inline-size: 0;
    }
  }
  @container page (width >= 60rem) {
    .columns {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .plugin-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .plugin-list + .absent {
    padding-block-start: var(--space-4);
    border-block-start: 1px solid var(--border);
  }
  .absent {
    margin: var(--space-4) 0 0;
  }
  .plugin-list + .absent {
    margin: 0;
  }
  .channels {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    gap: var(--space-4) var(--space-5);
    margin-block: var(--space-3) var(--space-4);
  }
  @media (width < 48rem) {
    .row {
      grid-template-columns: minmax(0, 1fr);
    }
    .row > :is(.btn-row, button) {
      grid-area: auto;
      justify-self: start;
    }
  }
</style>
