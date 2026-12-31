<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Answer } from "./answers.svelte";
  import { apiPost, appHref } from "./client";
  import { UNVERIFIED_RELEASE } from "./engine-skew";
  import Icon from "./Icon.svelte";
  import SetupLearning from "./SetupLearning.svelte";
  import SetupRow from "./SetupRow.svelte";
  import SetupStep from "./SetupStep.svelte";
  import AgentMark from "./ui/AgentMark.svelte";
  import Loading from "./ui/Loading.svelte";
  import Unread from "./ui/Unread.svelte";
  import { plural } from "./format";
  import {
    learnPlan,
    learnReceipt,
    learningRuns,
    pluginChannel,
    pluginNeedsUpdate,
    pluginPlan,
    type AgentCard,
    type Detected,
  } from "./setup-model";
  import { planIsFor, planText } from "./upgrade-outcome";
  import { actSoftware, runSoftware, software, type Outcome, type SoftwareSnapshot } from "./state/software.svelte";
  import { workspace } from "./state/workspace.svelte";

  let {
    cards,
    detected,
    software: asked,
    open = $bindable(),
    onconfigured,
    ondone,
  }: {
    cards: AgentCard[];
    detected: Detected;
    software: Answer<SoftwareSnapshot>;
    open: string;
    onconfigured: (detected: Detected) => void;
    ondone: () => void;
  } = $props();

  // A box is ticked unless the person has said otherwise. Background learning is the reverse, because it spends model quota.
  let installCli = $state<boolean | undefined>(undefined),
    plugins = $state<Record<string, boolean>>({}),
    use = $state<Record<string, boolean>>({}),
    learn = $state<boolean | undefined>(undefined),
    where = $state<string | undefined>(undefined),
    endpoint = $state(""),
    model = $state(""),
    keyEnv = $state(""),
    busy = $state(false),
    outcomes = $state<Array<Outcome & { label: string }>>([]),
    // The harnesses whose plugin this page installed: only they need the restart note.
    installedNow = $state<string[]>([]),
    copied = $state(false);

  const host = $derived(software.data?.host),
    engine = $derived(software.data?.engine),
    cli = $derived(host?.cli),
    channel = $derived(pluginChannel(engine, software.data?.preferences?.pluginChannel, host?.upgrade?.currentChannel)),
    planned = $derived(planIsFor(host?.upgrade, channel)),
    skew = $derived(software.data?.hostVersion?.skew),
    desktopBehind = $derived(planned && software.data?.hostVersion?.upgrade === "held"),
    unverified = $derived(planned && software.data?.hostVersion?.upgrade === "unknown"),
    version = $derived(software.data?.desktop.version),
    builtFor = $derived(software.data?.hostVersion?.releaseLine),
    release = $derived(version && version !== "0.0.0" ? `akm ${version}` : "the latest akm"),
    wantsCli = $derived(installCli ?? true),
    cliMissing = $derived(Boolean(cli && !cli.installed)),
    // Something is not installed yet, whether or not it is ticked or can be installed now.
    installable = $derived(cliMissing || cards.some((card) => card.state === "ready")),
    pending = $derived(cards.filter((card) => card.state === "ready" && !card.needsBun && (plugins[card.id] ?? true))),
    library = $derived(!workspace.unconfigured),
    // Agents akm may use: those already enabled, and those ticked that akm can run.
    usable = $derived(cards.filter((card) => card.state !== "stopped" && card.learning.available)),
    enabling = $derived(usable.filter((card) => library && !card.learning.enabled && (use[card.id] ?? true))),
    allowed = $derived(usable.filter((card) => card.learning.enabled || enabling.includes(card))),
    plan = $derived(
      learnPlan(
        detected,
        allowed.map((card) => card.id),
        { learn, where, endpoint, model, keyEnv },
      ),
    ),
    moves = $derived(library && plan.changed),
    installs = $derived((cliMissing && wantsCli ? 1 : 0) + pending.length),
    work = $derived(installs + enabling.length + (moves ? 1 : 0)),
    hostBusy = $derived(busy || Boolean(host && host.phase !== "idle")),
    connected = $derived(cards.filter((card) => card.state === "connected")),
    needBun = $derived(cards.filter((card) => card.needsBun)),
    // Something in an agent keeps its plugin from working: the step is not done while that is so.
    stuck = $derived(cards.filter((card) => card.needsBun || !["ready", "connected"].includes(card.state))),
    // Until there is a library, nothing is asked for in this later step.
    status = $derived(
      !library
        ? ""
        : needBun.length
          ? `${plural(needBun.length, "agent needs", "agents need")} Bun`
          : stuck.length
            ? `${plural(stuck.length, "agent needs", "agents need")} attention`
            : connected.length
              ? `${connected.length} connected`
              : "",
    ),
    done = $derived(connected.length > 0 && stuck.length === 0);

  const bunNote = $derived(
    needBun.length === 1 ? `The ${needBun[0]?.name} plugin needs Bun.` : "The plugins need Bun.",
  );

  // The buttons stay focusable while busy or with nothing to do (aria-disabled), so these handlers do the refusing.
  async function run() {
    if (hostBusy || work === 0) return;
    busy = true;
    outcomes = [];
    try {
      let cliOk = !cliMissing;
      if (cliMissing && wantsCli) {
        const outcome = await runSoftware("install-cli");
        outcomes.push({ label: "akm", ...outcome });
        cliOk = !outcome.error;
      }
      for (const card of pending) {
        if (!cliOk) {
          outcomes.push({ label: card.name, error: "Skipped, because akm is not installed." });
          continue;
        }
        const outcome = await runSoftware("install-plugin", { harness: card.id, channel });
        if (!outcome.error) installedNow.push(card.id);
        outcomes.push({ label: card.name, ...outcome });
      }
      if (enabling.length || moves) {
        const enabled = new Set([...detected.enabled, ...enabling.map((card) => card.id)]);
        const { learning, connection } = plan;
        try {
          // akm says what is true afterwards; that, not the ticked boxes, is what the receipt reports.
          const next = await apiPost("/setup/apply", {
            harness: [...enabled],
            ...(connection ? { connection } : {}),
            ...(learning ? { learning } : {}),
          });
          const wantedOn = learning?.on ?? learningRuns(next);
          onconfigured(next);
          use = {};
          where = undefined;
          learn = undefined;
          endpoint = model = keyEnv = "";
          outcomes.push({
            label: "Agents and learning",
            receipt: `akm can use ${plural(enabled.size, "agent")}. ${learnReceipt(next, wantedOn)}`,
          });
        } catch (cause) {
          outcomes.push({ label: "Agents and learning", error: (cause as Error).message });
        }
      }
    } finally {
      busy = false;
    }
  }
  async function update() {
    if (hostBusy) return;
    outcomes = [{ label: "akm", ...(await runSoftware("upgrade-cli")) }];
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = false;
    }
  }
  // Said once, after this page installed the plugin; a plugin found installed was loaded long ago.
  const after: Record<string, string> = {
    claude: "Restart Claude Code, or run /reload-plugins in a session that is already open.",
    codex: "Open Codex, run /hooks and trust the two akm hooks.",
    opencode: "Restart OpenCode to load the plugin.",
  };
</script>

<SetupStep
  id="setup-agents"
  number={2}
  title="Connect your agents"
  {status}
  attention={library && stuck.length > 0}
  {done}
  busy={hostBusy}
  bind:open
>
  {#if !host}<Unread
      answer={asked}
      title="Setup could not look for agents"
      label="Looking for agents on this computer…"
    />{:else if !host.cli && !host.error && !software.error}<Loading
      label="Looking for agents on this computer…"
    />{:else}
    <p class="lead">
      The akm plugin lets an agent search your library and save what it learns.
      {#if usable.some((card) => !card.learning.enabled)}
        <span id="setup-use-hint"
          >akm can also run tasks on the agents you let it use.{library ? "" : " Create your library first."}</span
        >{/if}
    </p>

    {#if needBun.length}
      <div class="notice notice-warn">
        <p id="setup-bun">{bunNote} Run this in a terminal:</p>
        <div class="command">
          <code>{host?.bun?.installCommand}</code>
          <!-- The names say what is copied and what is checked; they start with the visible words. -->
          <button
            class="btn-secondary"
            aria-label={copied ? "Copied Bun's install command" : "Copy Bun's install command"}
            onclick={() => copy(host?.bun?.installCommand ?? "")}
            ><Icon name={copied ? "check" : "copy"} />{copied ? "Copied" : "Copy"}</button
          >
          <button
            class="btn-secondary"
            aria-label="Check again for Bun"
            aria-disabled={hostBusy}
            onclick={() => !hostBusy && actSoftware("check")}><Icon name="refresh" />Check again</button
          >
          <span class="sr-only" role="status">{copied ? "Bun's install command copied." : ""}</span>
        </div>
      </div>
    {/if}

    <div class="rows">
      <SetupRow id="setup-cli">
        {#snippet name()}akm{/snippet}
        {#if cliMissing}
          <div>
            <label class="check-label">
              <input
                type="checkbox"
                checked={wantsCli}
                aria-describedby="setup-cli-hint"
                onchange={(event) => (installCli = event.currentTarget.checked)}
              />
              <span>Install {release} to <code>{host?.cliDirectory}</code></span>
            </label>
            <p class="field-hint check-hint" id="setup-cli-hint">
              Agents run akm from here. It needs no administrator password.
            </p>
          </div>
        {:else if cli?.installed && cli.runnable}
          {#if skew === "host-older" && !desktopBehind && !unverified}<div class="older">
              <p>Version {cli.version}, older than the one in AKM Desktop ({engine})</p>
              <button class="btn-secondary" aria-disabled={hostBusy} onclick={update}>Update akm and plugins</button>
            </div>
          {:else}<p>Version {cli.version}, in <code>{cli.path}</code></p>{/if}
          {#if desktopBehind}<p class="notice notice-warn">
              A newer akm is available. Update AKM Desktop first, then update akm.
            </p>
          {:else if unverified}<p class="notice notice-warn">{UNVERIFIED_RELEASE}</p>
          {:else if skew === "host-newer"}<p class="notice">
              This akm is newer than the one in AKM Desktop ({engine}). Update AKM Desktop when it is offered.
            </p>{/if}
        {:else if cli?.installed}
          <p class="notice notice-warn">akm is installed at <code>{cli.path}</code> but did not start.</p>
        {/if}
      </SetupRow>

      {#each cards as card (card.id)}
        {const restart = $derived(card.state === "connected" && installedNow.includes(card.id))}
        {const harness = $derived(host?.harnesses.find((found) => found.id === card.id))}
        {const plan = $derived(planned && harness ? pluginPlan(harness, host?.upgrade?.plugins) : undefined)}
        {const needsUpdate = $derived(pluginNeedsUpdate(plan))}
        <SetupRow
          id="agent-{card.id}"
          note={card.version ?? ""}
          describedby={restart ? `agent-${card.id}-after` : undefined}
        >
          {#snippet name()}<AgentMark agent={card.id} name={card.name} />{/snippet}
          {#if card.state === "stopped"}
            <p class="notice notice-warn">{card.name} is installed but did not start.</p>
          {:else if card.state === "disabled"}
            <p class="notice notice-warn">
              The akm plugin is turned off in {card.name}. Turn it on there with <code>/plugin</code>.
            </p>
          {:else if card.state === "unverified"}
            <p class="notice notice-warn">
              {card.name} did not say whether it has the akm plugin.
              <a href={appHref("/settings/software")}>Open Software</a>
            </p>
          {:else if card.state === "ready"}
            <label class="check-label">
              <input
                type="checkbox"
                checked={(plugins[card.id] ?? true) && !card.needsBun}
                disabled={card.needsBun}
                aria-describedby={card.needsBun ? "setup-bun" : undefined}
                onchange={(event) => (plugins[card.id] = event.currentTarget.checked)}
              />
              Install the akm plugin<span class="sr-only">{" "}for {card.name}</span>{channel === "next"
                ? " (prerelease)"
                : ""}
            </label>
          {:else}
            <!-- "Up to date" is akm's own answer for this plugin; with no check yet, nothing is claimed. -->
            <p>
              {card.plugin?.text}{plan?.outcome === "current" ? ", up to date" : ""}
              {#if needsUpdate}<span class="badge" data-tone="warn">Update available</span>{/if}
            </p>
            {#if restart}<p class="field-hint" id="agent-{card.id}-after">{after[card.id]}</p>{/if}
            {#if plan && (needsUpdate || plan.reason)}
              <p class="field-hint">
                {planText(plan)}
                {#if needsUpdate}<a href={appHref("/settings/software")}>Update it in Software</a>{/if}
              </p>
            {/if}
          {/if}
          {#if card.state !== "stopped"}
            {#if card.learning.enabled}<p class="field-hint">akm can run tasks on it.</p>{:else}
              <label class="check-label">
                <input
                  type="checkbox"
                  checked={use[card.id] ?? true}
                  disabled={!card.learning.available || !library}
                  aria-describedby={card.learning.available ? "setup-use-hint" : `agent-${card.id}-use-hint`}
                  onchange={(event) => (use[card.id] = event.currentTarget.checked)}
                />
                Let akm use {card.name}
              </label>
              {#if !card.learning.available}<p class="field-hint check-hint" id="agent-{card.id}-use-hint">
                  akm could not find this program, so it cannot use it.
                </p>{/if}
            {/if}
          {/if}
        </SetupRow>
      {/each}

      {#if allowed.length || learningRuns(detected) || plan.on}
        <SetupLearning
          {detected}
          {plan}
          {library}
          {allowed}
          bind:learn
          bind:where
          bind:endpoint
          bind:model
          bind:keyEnv
        />
      {/if}
    </div>
    {#if !cards.length}
      <p class="muted">No agent was found on this computer. akm works with Claude Code, Codex and OpenCode.</p>
    {/if}

    <div class="btn-row at-end">
      <button class={{ "btn-secondary": work > 0 || busy }} onclick={ondone}
        >{done ? "Continue" : "Skip this step"}</button
      >
      <!-- Not `disabled`: the button keeps keyboard focus while it works, so the results below can be reached from it. -->
      <button class={{ "btn-secondary": !work && !busy }} aria-disabled={hostBusy || work === 0} onclick={run}
        >{busy ? "Working…" : installs || (!work && installable) ? "Install selected" : "Save choices"}</button
      >
    </div>
    <!-- The region is always there, so each result arriving in it is announced. -->
    <div class="outcomes" aria-live="polite">
      {#each outcomes as outcome}
        {#if outcome.error}
          <div class="notice notice-warn" role="alert">
            <p><strong>{outcome.label}.</strong> {outcome.error}</p>
            {#if software.data?.host.consent}<p>
                <a href={appHref("/settings/software")}>Choose how to install it in Software</a>
              </p>{/if}
            {#if outcome.errorDetail}<pre class="original">{outcome.errorDetail}</pre>{/if}
          </div>
        {:else}<p class="result">
            <span class="ok" aria-hidden="true"><Icon name="check" /></span>
            <span><strong>{outcome.label}.</strong> {outcome.receipt ?? "Done."}</span>
          </p>
        {/if}
      {/each}
    </div>
    {#if software.error}<p class="notice notice-warn" role="alert">{software.error}</p>{/if}
  {/if}
</SetupStep>

<style>
  .lead {
    margin-block: 0 var(--space-4);
  }
  .rows {
    margin-block: var(--space-4) var(--space-3);
    border-block-end: 1px solid var(--border);
  }
  .older {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2) var(--space-4);
    & > p {
      margin: 0;
    }
  }
  .command {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    flex-wrap: wrap;
  }
  .command code {
    flex: 1 1 280px;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  .btn-row {
    margin-block-start: var(--space-5);
  }
  .outcomes:not(:empty) {
    margin-block-start: var(--space-4);
  }
  .result {
    display: flex;
    gap: var(--space-2);
    margin: var(--space-2) 0 0;
  }
  .ok {
    flex: none;
    padding-block-start: 2px;
    color: var(--ok);
  }
</style>
