<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { OUTCOME_LABEL, type Outcome } from "./run-model";
  /** How a run ended: a mark and a word, never colour alone. A badge only where it did not simply complete. */
  let { outcome }: { outcome: Outcome } = $props();
  const tone = { completed: "ok", failed: "fail", waiting: "warn", running: "info", unknown: "neutral" } as const;
  const mark = { completed: "●", failed: "▲", waiting: "■", running: "▶", unknown: "◆" } as const;
</script>

<span class="outcome" class:badge={outcome !== "completed"} data-tone={tone[outcome]}
  ><span aria-hidden="true">{mark[outcome]}</span>{OUTCOME_LABEL[outcome]}</span
>

<style>
  .outcome[data-tone="ok"] {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--text-xs);
    white-space: nowrap;
  }
  .outcome[data-tone="ok"] [aria-hidden] {
    color: var(--ok);
  }
</style>
