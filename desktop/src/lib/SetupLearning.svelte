<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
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
  // Where it runs now is the chosen radio, unless that is an agent this page has no row for: then it is said.
  const elsewhere = $derived(
    learningRuns(detected) && !onConnection && !allowed.some((card) => card.id === detected.learning.harness),
  );
  const gone = $derived(onConnection ? learningMisses(detected) : "");
  const sentence = (text: string) => (text ? `${text[0]?.toUpperCase()}${text.slice(1).replace(/\.$/, "")}.` : "");
</script>

<!-- Each hint is the description of the control it explains (aria-describedby), not loose text. -->
<SetupRow id="learn">
  {#snippet name()}Background learning{/snippet}
  <div>
    <label class="check-label">
      <input
        type="checkbox"
        checked={plan.on}
        disabled={!library}
        aria-describedby="learn-hint"
        onchange={(event) => (learn = event.currentTarget.checked)}
      />
      Let akm learn in the background
    </label>
    <p class="field-hint check-hint" id="learn-hint">
      akm improves your assets and learns from finished sessions. This uses your model quota.
      {elsewhere ? `It now runs on ${runsOn(detected)}.` : ""}
      {library ? "" : "Create your library first."}
    </p>
  </div>
  {#if plan.on}
    <fieldset class="where">
      <legend class="field-label">Where should it run?</legend>
      <label class="check-label">
        <input
          type="radio"
          name="learn-where"
          checked={plan.where === "internal"}
          aria-describedby="learn-where-internal-hint"
          onchange={() => (where = "internal")}
        />
        A model connection
      </label>
      <p class="field-hint check-hint" id="learn-where-internal-hint">
        {#if detected.connection && !gone}akm calls {onConnection
            ? runsOn(detected)
            : `the connection “${detected.connection}”`}.
          <a href={appHref("/settings/connections")}>Manage connections</a>
        {:else}akm calls a model you run, or a service you have a key for.{/if}
      </p>
      {#if plan.where === "internal" && !detected.connection}
        <div class="connection check-hint">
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
      {#each allowed as card (card.id)}
        <label class="check-label">
          <input
            type="radio"
            name="learn-where"
            checked={plan.where === card.id}
            aria-describedby="learn-where-{card.id}-hint"
            onchange={() => (where = card.id)}
          />
          {card.name}
        </label>
        <p class="field-hint check-hint" id="learn-where-{card.id}-hint">{sentence(card.learning.note)}</p>
      {/each}
    </fieldset>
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
  .where {
    min-inline-size: 0;
    margin: var(--space-2) 0 0;
    padding: 0;
    border: 0;
  }
  .where .check-label {
    margin-block-start: var(--space-2);
  }
  .connection {
    display: grid;
    gap: var(--space-3);
    max-inline-size: 30rem;
    padding-block: var(--space-3) var(--space-2);
  }
</style>
