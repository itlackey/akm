<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { learningRuns, type AgentCard, type Detected, type LearnPlan } from "./setup-model";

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

  const hasConnection = $derived(detected.connection !== null || Boolean(endpoint.trim() && model.trim()));
</script>

<!-- A named group; each hint is the description of the control it explains (aria-describedby), not loose text. -->
<div class="item" role="group" aria-labelledby="learn-name">
  <h3 id="learn-name">Background learning</h3>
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
  <p class="field-hint" id="learn-hint">
    akm improves your assets and learns from finished sessions. This uses your model quota.
    {learningRuns(detected) ? `On now: ${detected.modelCalls.description.replace(/\.$/, "")}.` : ""}
    {library ? "" : "Create your library first."}
  </p>
  {#if plan.on}
    <fieldset class="learn-where">
      <legend>Where should it run?</legend>
      <label class="check-label">
        <input
          type="radio"
          name="learn-where"
          checked={plan.where === "internal"}
          disabled={!hasConnection}
          aria-describedby="learn-where-internal-hint"
          onchange={() => (where = "internal")}
        />
        akm, with a model connection
      </label>
      <p class="field-hint" id="learn-where-internal-hint">
        {hasConnection
          ? `Uses ${detected.connection ? `the connection “${detected.connection}”` : "the connection below"}.`
          : "Enter a model connection below first."}
      </p>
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
        <p class="field-hint" id="learn-where-{card.id}-hint">
          {card.learning.note}.
        </p>
      {/each}
    </fieldset>
    <fieldset class="learn-where">
      <legend>{detected.connection ? `Change the connection “${detected.connection}”` : "Model connection"}</legend>
      <div class="learn-field">
        <label for="learn-endpoint">Endpoint</label>
        <input id="learn-endpoint" type="url" placeholder="http://localhost:11434/v1" bind:value={endpoint} />
      </div>
      <!-- A placeholder is an example of the format; what to enter is the hint, which stays when the field has a value. -->
      <div class="learn-field">
        <label for="learn-model">Model</label>
        <input
          id="learn-model"
          type="text"
          placeholder="qwen3:8b"
          aria-describedby="learn-model-hint"
          bind:value={model}
        />
        <p class="field-hint" id="learn-model-hint">The name the endpoint uses for the model.</p>
      </div>
      <div class="learn-field">
        <label for="learn-key">API key variable</label>
        <input
          id="learn-key"
          type="text"
          placeholder="MY_API_KEY"
          aria-describedby="learn-key-hint"
          bind:value={keyEnv}
        />
      </div>
      <p class="field-hint" id="learn-key-hint">
        The environment variable that holds the key. Leave it empty if the endpoint needs no key.
      </p>
    </fieldset>
  {/if}
  <!-- The region is always there, so the reason learning cannot run yet is announced when it appears. -->
  <div role="status">
    {#if plan.on && plan.problem}<p class="notice notice-warn">{plan.problem}</p>{/if}
  </div>
</div>

<style>
  .item {
    margin: var(--space-4) 0;
    padding: var(--space-4) var(--space-4);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .item h3 {
    margin: 0 0 var(--space-2);
    font-size: var(--text-m);
  }
  .item p {
    margin: var(--space-2) 0;
  }
  .learn-where {
    margin: var(--space-3) 0 0;
    padding: 0;
    border: 0;
  }
  .learn-field {
    display: grid;
    gap: var(--space-1);
    margin: var(--space-2) 0;
    max-width: 480px;
  }
</style>
