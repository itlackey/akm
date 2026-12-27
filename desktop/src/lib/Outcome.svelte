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
  const mark = { failed: "▲", waiting: "■", running: "▶", unknown: "◆" } as const;
</script>

{#if outcome === "completed"}<span class="muted">{OUTCOME_LABEL[outcome]}</span>{:else}<span
    class="badge"
    data-tone={tone[outcome]}><span aria-hidden="true">{mark[outcome]}</span>{OUTCOME_LABEL[outcome]}</span
  >{/if}
