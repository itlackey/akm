<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Whether one connection can be used: that its key is there, and that its address answers when akm asks.
  import { keyVariable, type ConnectionRow } from "./connections-model";
  import { connectionAnswer } from "./health-model";
  import type { Health } from "./state/health.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import Time from "./ui/Time.svelte";

  let { row, health }: { row: ConnectionRow; health: Health } = $props();
  const answer = $derived(connectionAnswer(health.current, row.name, row.endpoint));
  const missing = $derived(keyVariable(row));
</script>

{#if missing}<Notice tone="warn" title="This connection has no key">
    <p>
      akm reads it from the variable <code>{missing}</code>, which is not set. Set it where akm is started, then start
      akm again, or edit the connection to name another variable.
    </p>
  </Notice>{/if}
<div class="check">
  <button class="btn-secondary" aria-disabled={health.checking} onclick={() => health.check()}>
    Check this connection
  </button>
  <p class="muted" role="status">
    {#if health.checking}Checking…{:else if !answer}Not checked yet.{:else if answer.reachable}Its address answered.
      Checked <Time value={answer.checkedAt} />, without the key.{:else}It does not answer. Check its address, and that
      the service runs. Checked <Time value={answer.checkedAt} />.{/if}
  </p>
</div>
{#if health.error}<ErrorBlock
    title="The check could not run"
    error={health.error}
    retry={() => health.check()}
  />{:else if answer && !answer.reachable}
  <pre class="original">{answer.error}</pre>{/if}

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
  .original {
    margin-block-end: var(--space-4);
  }
</style>
