<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { agentLabel } from "./format";
  import SetupRow from "./SetupRow.svelte";
  import { learningMisses, learningRuns, runsOn, type AgentCard, type Detected, type LearnPlan } from "./setup-model";
  import { learningSettings } from "./settings-presenter";

  let {
    detected,
    plan,
    library,
    allowed,
    learn = $bindable(),
    where = $bindable(),
    endpoint = $bindable(),
    model = $bindable(),
    keyEnv = $bindable(),
  }: {
    detected: Detected;
    plan: LearnPlan;
    library: boolean;
    allowed: AgentCard[];
    learn: boolean | undefined;
    where: string | undefined;
    endpoint: string;
    model: string;
    keyEnv: string;
  } = $props();

  const onConnection = $derived(learningRuns(detected) && detected.learning.harness === null);
  // Where it runs now is an option of its own when that is an agent this page has no row for.
  const elsewhere = $derived(
    learningRuns(detected) && !onConnection && !allowed.some((card) => card.id === detected.learning.harness),
  );
  const gone = $derived(onConnection ? learningMisses(detected) : "");
  function onchange(event: Event & { currentTarget: HTMLSelectElement }) {
    const { value } = event.currentTarget;
    learn = value !== "";
    if (value) where = value;
  }
  const sentence = (text: string) => (text ? `${text[0]?.toUpperCase()}${text.slice(1).replace(/\.$/, "")}.` : "");
</script>

<SetupRow id="learn">
  {#snippet name()}Background learning{/snippet}
  <div class="field">
    <label class="field-label" for="learn-where">Let akm learn in the background</label>
    <select
      id="learn-where"
      value={plan.on ? plan.where : ""}
      disabled={!library}
      aria-describedby="learn-hint"
      {onchange}
    >
      <option value="">Off</option>
      <option value="internal">On, with a model connection</option>
      {#each allowed as card (card.id)}<option value={card.id}>On, with {card.name}</option>{/each}
      {#if elsewhere}<option value={detected.learning.harness}>
          On, with {agentLabel(detected.learning.harness ?? "")}
        </option>{/if}
    </select>
    <p class="field-hint" id="learn-hint">
      akm improves your assets and learns from finished sessions. This uses your model quota.
      {#if !library}Create your library first.
      {:else if plan.on && plan.where === "internal"}
        {#if detected.connection && !gone}akm calls {onConnection
            ? runsOn(detected)
            : `the connection “${detected.connection}”`}.
          <a href={appHref("/settings/connections")}>Manage connections</a>
        {:else}akm calls a model you run, or a service you have a key for.{/if}
      {:else if plan.on && plan.where === detected.learning.harness && elsewhere}It now runs on {runsOn(detected)}.
      {:else if plan.on}{sentence(allowed.find((card) => card.id === plan.where)?.learning.note ?? "")}{/if}
    </p>
  </div>
  {#if plan.on && plan.where === "internal" && !detected.connection}
    <div class="connection">
      <div class="field">
        <label class="field-label" for="learn-endpoint">Endpoint</label>
        <input id="learn-endpoint" type="url" placeholder="http://localhost:11434/v1" bind:value={endpoint} />
      </div>
      <!-- A placeholder is an example of the format; what to enter is the hint, which stays when the field has a value. -->
      <div class="field">
        <label class="field-label" for="learn-model">Model</label>
        <input
          id="learn-model"
          type="text"
          placeholder="qwen3:8b"
          aria-describedby="learn-model-hint"
          bind:value={model}
        />
        <p class="field-hint" id="learn-model-hint">The name the endpoint uses for the model.</p>
      </div>
      <div class="field">
        <label class="field-label" for="learn-key">API key variable (optional)</label>
        <input
          id="learn-key"
          type="text"
          placeholder="MY_API_KEY"
          aria-describedby="learn-key-hint"
          bind:value={keyEnv}
        />
        <p class="field-hint" id="learn-key-hint">The environment variable that holds the key.</p>
      </div>
    </div>
  {/if}
  <!-- The region is always there, so the reason learning cannot run yet is announced when it appears. -->
  <div role="status">
    {#if plan.on && plan.problem}<p class="notice notice-warn">{plan.problem}</p>
    {:else if plan.on && plan.where === "internal" && gone}<p class="notice notice-warn">
        Background learning uses the connection “{gone}”, which does not exist.
        <a href={appHref(learningSettings)}>Choose another</a>
      </p>{/if}
  </div>
</SetupRow>

<style>
  select {
    inline-size: 100%;
    max-inline-size: 20rem;
  }
  .connection {
    display: grid;
    gap: var(--space-3);
    max-inline-size: 30rem;
    padding-block: var(--space-2);
  }
</style>
