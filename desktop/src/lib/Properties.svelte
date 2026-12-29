<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { nameTitle, plural } from "./format";
  import { headerFacts } from "./library-model";
  import { propertyName } from "./property-names";
  import type { FrontmatterRead } from "./types";
  import PropertyValue from "./PropertyValue.svelte";
  let { properties, failure = "" }: { properties: FrontmatterRead | null; failure?: string } = $props();
  // The header says the title, the description, the tags and the date; this is what it leaves out.
  const rest = $derived(headerFacts(properties).rest);
</script>

{#if failure}<p class="notice" role="status">Properties are not shown: {failure}</p>
{:else if properties?.error}<p class="notice notice-warn" role="alert">
    The properties cannot be read: {properties.error.reason}{properties.error.line
      ? ` (line ${properties.error.line})`
      : ""}
  </p>
{:else if rest.length}<section aria-label="Properties">
    <details>
      <summary>{plural(rest.length, "more property", "more properties")}</summary>
      <dl class="kv">
        {#each rest as entry (entry.key)}<dt>{nameTitle(propertyName(entry.key))}</dt>
          <dd><PropertyValue value={entry.value} /></dd>{/each}
      </dl>
    </details>
  </section>{/if}

<style>
  section {
    margin: 0 0 var(--space-4);
  }
  dl {
    padding-block: var(--space-1) var(--space-3);
  }
</style>
