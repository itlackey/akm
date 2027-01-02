<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // The appearance: an icon that shows the choice, and the three of them in a menu.
  import Icon from "./Icon.svelte";
  import MoreMenu from "./ui/MoreMenu.svelte";

  let { value, onchange }: { value: string; onchange: (value: string) => void } = $props();
  const choices = [
    { value: "system", label: "Same as the system", icon: "monitor" },
    { value: "light", label: "Light", icon: "sun" },
    { value: "dark", label: "Dark", icon: "moon" },
  ] as const;
  const chosen = $derived(choices.find((choice) => choice.value === value) ?? choices[0]);
</script>

<MoreMenu id="appearance" label="Appearance" icon={chosen.icon} text={`Appearance: ${chosen.label}`} iconOnly>
  {#each choices as choice (choice.value)}<button
      type="button"
      aria-pressed={choice === chosen}
      onclick={() => onchange(choice.value)}
    >
      <Icon name={choice.icon} />{choice.label}{#if choice === chosen}<span class="chosen">
          <Icon name="check" />
        </span>{/if}
    </button>{/each}
</MoreMenu>

<style>
  .chosen {
    display: flex;
    margin-inline-start: auto;
    color: var(--link);
  }
</style>
