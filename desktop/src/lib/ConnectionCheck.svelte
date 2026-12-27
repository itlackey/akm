<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Whether one connection can be used: that its key is there, and that its address answers when akm asks.
  import { keyVariable, type ConnectionRow } from "./connections-model";
  import { lastAnswer } from "./health-model";
  import { lastRun, readHealth } from "./state/health.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  import Time from "./ui/Time.svelte";

  let { row }: { row: ConnectionRow } = $props();
  let last = $state.raw(lastRun()),
    checking = $state(false),
    error = $state<unknown>(null);
  const answer = $derived(lastAnswer(last, row.name, row.endpoint));
  const missing = $derived(keyVariable(row));

  async function check() {
    if (checking) return;
    checking = true;
    error = null;
    try {
      await readHealth(true);
      last = lastRun();
    } catch (cause) {
      error = cause;
    } finally {
      checking = false;
    }
  }
</script>

{#if missing}<Notice tone="warn" title="This connection has no key">
    <p>
      akm reads it from the variable <code>{missing}</code>, which is not set. Set it where akm is started, then start
      akm again, or edit the connection to name another variable.
    </p>
  </Notice>{/if}
<div class="check">
  <button class="btn-secondary" aria-disabled={checking} onclick={check}>Check this connection</button>
  <p class="muted" role="status">
    {#if checking}Checking…{:else if !answer}Not checked yet.{:else if answer.reachable}Its address answered. Checked <Time
        value={answer.checkedAt}
      />, without the key.{:else}It does not answer. Checked <Time value={answer.checkedAt} />.{/if}
  </p>
</div>
{#if error}<ErrorBlock
    title="The check could not run"
    {error}
    retry={check}
  />{:else if answer && !answer.reachable && !checking}
  <Notice tone="warn">
    <p>Check its address, and that the service runs.</p>
    <TechnicalDetails text={answer.error} />
  </Notice>{/if}

<style>
  .check {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    margin-block: var(--space-4);
  }
  .check p {
    margin: 0;
  }
</style>
