<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts" generics="Value extends string">
  let {
    label,
    options,
    value = $bindable(),
    onchange,
  }: {
    /** What is being chosen, for a screen reader: "Diff layout". */
    label: string;
    /** `title` says more about an option than its label has room for. */
    options: { value: Value; label: string; title?: string }[];
    value: Value;
    onchange?: (value: Value) => void;
  } = $props();

  function choose(next: Value) {
    if (next === value) return;
    value = next;
    onchange?.(next);
  }
</script>

<div class="segmented" role="group" aria-label={label}>
  {#each options as option (option.value)}<button
      type="button"
      aria-pressed={option.value === value}
      title={option.title}
      onclick={() => choose(option.value)}
    >
      {option.label}
    </button>{/each}
</div>
