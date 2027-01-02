<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { OUTCOME_LABEL, type Outcome } from "./run-model";
  /** How a run ended: a mark and a word, never colour alone. A run that completed is the usual case, so it is a word. */
  let { outcome }: { outcome: Outcome } = $props();
  const tone = { failed: "fail", waiting: "warn", running: "info", unknown: "neutral" } as const;
  const mark = {
    failed: "M5 1 9.5 9h-9Z",
    waiting: "M1.5 1.5h7v7h-7Z",
    running: "M2 .5 9 5 2 9.5Z",
    unknown: "M5 .5 9.5 5 5 9.5.5 5Z",
  } as const;
</script>

{#if outcome === "completed"}<span class="muted">{OUTCOME_LABEL[outcome]}</span>{:else}<span
    class="badge"
    data-tone={tone[outcome]}
  >
    <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
      <path d={mark[outcome]} />
    </svg>{OUTCOME_LABEL[outcome]}
  </span>{/if}
