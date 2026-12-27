<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { apiPost, appHref } from "./client";
  import { UNVERIFIED_RELEASE } from "./engine-skew";
  import Icon from "./Icon.svelte";
  import SetupLearning from "./SetupLearning.svelte";
  import AgentMark from "./ui/AgentMark.svelte";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  import Loading from "./ui/Loading.svelte";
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
  import { actSoftware, runSoftware, software, type Outcome } from "./state/software.svelte";
  import { workspace } from "./state/workspace.svelte";

  let {
    cards,
    detected,
    engine,
    onconfigured,
  }: {
    cards: AgentCard[];
    detected: Detected;
    engine: string | undefined;
    onconfigured: (detected: Detected) => void;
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
    installable = $derived(cards.filter((card) => card.state === "ready" && !card.needsBun)),
    pending = $derived(installable.filter((card) => plugins[card.id] ?? true)),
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
    agent = $derived(allowed.find((card) => card.id === plan.learning?.harness)),
    moves = $derived(library && plan.changed),
    work = $derived((cliMissing && wantsCli ? 1 : 0) + pending.length + enabling.length + (moves ? 1 : 0)),
    hostBusy = $derived(busy || Boolean(host && host.phase !== "idle"));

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
        const agentName = agent?.name;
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
            receipt: `akm can use ${plural(enabled.size, "agent")}. ${learnReceipt(next, wantedOn, agentName)}`,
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

<section class="setup-step" aria-labelledby="setup-agents" aria-busy={hostBusy}>
  <div class="step-head">
    <h2 id="setup-agents">2. Connect your agents</h2>
    <span class="muted"
      >{cards.filter((card) => card.state === "connected").length
        ? `${cards.filter((card) => card.state === "connected").length} connected`
        : "None connected yet"}</span
    >
  </div>
  {#if !software.data}<Loading label="Looking for agents on this computer…" />{:else}
    <p>The akm plugin lets an agent search your library and save what it learns.</p>

    <!-- Each card is a named group; a hint is the description of the control it explains. -->
    <div class="item" role="group" aria-labelledby="setup-cli-name">
      <h3 id="setup-cli-name">akm</h3>
      {#if cliMissing}
        <label class="check-label">
          <input
            type="checkbox"
            checked={wantsCli}
            aria-describedby="setup-cli-hint"
            onchange={(event) => (installCli = event.currentTarget.checked)}
          />
          Install {release} to <code>{host?.cliDirectory}</code>
        </label>
        <p class="field-hint" id="setup-cli-hint">
          Agents and your terminal run akm from here. It needs no administrator password.
        </p>
      {:else if cli?.installed && cli.runnable}
        <p>Version {cli.version}, in <code>{cli.path}</code></p>
        {#if desktopBehind}<p class="notice notice-warn">
            A newer akm is available. Update AKM Desktop first, then update akm.
          </p>
        {:else if unverified}<p class="notice notice-warn">{UNVERIFIED_RELEASE}</p>
        {:else if skew === "host-older"}<p class="notice">
            This akm is older than the one in AKM Desktop ({engine}).
            <button class="btn-secondary" aria-disabled={hostBusy} onclick={update}>Update akm and plugins</button>
          </p>
        {:else if skew === "host-newer"}<p class="notice">
            This akm is newer than the one in AKM Desktop ({engine}). Update AKM Desktop when it is offered.
          </p>{/if}
      {:else if cli?.installed}
        <p class="notice notice-warn">akm is installed at <code>{cli.path}</code> but did not start.</p>
      {/if}
    </div>

    {#each cards as card (card.id)}
      {@const restart = card.state === "connected" && installedNow.includes(card.id)}
      {@const harness = host?.harnesses.find((found) => found.id === card.id)}
      {@const plan = planned && harness ? pluginPlan(harness, host?.upgrade?.plugins) : undefined}
      {@const needsUpdate = pluginNeedsUpdate(plan)}
      <div
        class="item"
        role="group"
        aria-labelledby="agent-{card.id}-name"
        aria-describedby={restart ? `agent-${card.id}-after` : undefined}
      >
        <h3 id="agent-{card.id}-name">
          <AgentMark agent={card.id} name={card.name} />
          <span class="muted small">{card.version ?? ""}</span>
          <!-- "Up to date" is akm's own answer for this plugin; with no check yet, nothing is claimed. -->
          {#if card.state === "connected"}{#if needsUpdate}<span class="badge" data-tone="warn">Update available</span
              >{:else}<span class="muted small"
                >{card.plugin?.text}{plan?.outcome === "current" ? ", up to date" : ""}</span
              >{/if}{/if}
        </h3>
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
              aria-describedby={card.needsBun ? `agent-${card.id}-bun` : undefined}
              onchange={(event) => (plugins[card.id] = event.currentTarget.checked)}
            />
            Install the akm plugin<span class="sr-only">{" "}for {card.name}</span>{channel === "next"
              ? " (prerelease)"
              : ""}
          </label>
        {:else if plan && (needsUpdate || plan.reason)}
          <p class={needsUpdate ? "notice notice-warn" : "muted small"}>
            {planText(plan)}{needsUpdate ? " Update it in Software." : ""}
          </p>
        {/if}
        {#if card.needsBun}
          <div class="notice notice-warn">
            <p id="agent-{card.id}-bun">
              The {card.name} plugin needs Bun. Run this in a terminal, then check again.
            </p>
            <div class="command">
              <code>{host?.bun?.installCommand}</code>
              <!-- The names say what is copied and what is checked; they start with the visible words. -->
              <button
                class="btn-secondary"
                aria-label={copied ? "Copied Bun's install command" : "Copy Bun's install command"}
                onclick={() => copy(host?.bun?.installCommand ?? "")}
                ><Icon name="copy" />{copied ? "Copied" : "Copy"}</button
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
        {#if restart}<p class="field-hint" id="agent-{card.id}-after">
            {after[card.id]}
          </p>{/if}
        {#if card.state !== "stopped"}
          <label class="check-label">
            <input
              type="checkbox"
              checked={card.learning.enabled || (use[card.id] ?? true)}
              disabled={card.learning.enabled || !card.learning.available || !library}
              aria-describedby="agent-{card.id}-use-hint"
              onchange={(event) => (use[card.id] = event.currentTarget.checked)}
            />
            Let akm use {card.name}
          </label>
          <p class="field-hint" id="agent-{card.id}-use-hint">
            {card.learning.enabled
              ? "akm can run tasks on it."
              : !card.learning.available
                ? "akm could not find this program, so it cannot use it."
                : !library
                  ? "Create your library first."
                  : "akm can run tasks on it."}
          </p>
        {/if}
      </div>
    {:else}
      <p class="muted">No agent was found on this computer. akm works with Claude Code, Codex and OpenCode.</p>
    {/each}

    {#if allowed.length || learningRuns(detected) || plan.on}
      <SetupLearning {detected} {plan} {library} {allowed} bind:learn bind:where bind:endpoint bind:model bind:keyEnv />
    {/if}

    <div class="btn-row">
      <!-- Not `disabled`: the button keeps keyboard focus while it works, so the results below can be reached from it. -->
      <button aria-disabled={hostBusy || work === 0} onclick={run}
        >{busy ? "Working…" : work ? `Install ${work} selected` : "Nothing selected"}</button
      >
      <a href="#setup-try">Skip this step</a>
    </div>
    <!-- The region is always there, so each result arriving in it is announced. -->
    <div aria-live="polite">
      {#each outcomes as outcome}
        {#if outcome.error}
          <div class="notice notice-warn" role="alert">
            <p><strong>{outcome.label}.</strong> {outcome.error}</p>
            {#if software.data?.host.consent}<p>
                <a href={appHref("/settings/software")}>Choose how to install it in Software</a>
              </p>{/if}
            {#if outcome.errorDetail}<TechnicalDetails text={outcome.errorDetail} />{/if}
          </div>
        {:else}<p class="notice notice-ok">
            <strong>{outcome.label}.</strong>
            {outcome.receipt ?? "Done."}
          </p>
        {/if}
      {/each}
    </div>
    {#if software.error}<p class="notice notice-warn" role="alert">{software.error}</p>{/if}
  {/if}
</section>

<style>
  .item {
    margin: var(--space-4) 0;
    padding: var(--space-4) var(--space-4);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .item h3 {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    flex-wrap: wrap;
    margin: 0 0 var(--space-2);
    font-size: var(--text-m);
  }
  .item p {
    margin: var(--space-2) 0;
  }
  .command {
    display: flex;
    gap: var(--space-3);
    align-items: center;
    flex-wrap: wrap;
  }
  .command code {
    flex: 1 1 280px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .btn-row {
    display: flex;
    gap: var(--space-4);
    align-items: center;
    flex-wrap: wrap;
  }
</style>
