<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { propertyName, REF_KEYS } from "./property-names";
  import type { FrontmatterRead } from "./types";
  import PropertyValue from "./PropertyValue.svelte";
  let {
    entries,
    href,
  }: {
    entries: FrontmatterRead["entries"];
    /** Where the asset that a property names opens. */
    href?: ((ref: string) => string) | undefined;
  } = $props();
</script>

<!-- Rows of a `.kv` list. -->
{#each entries as entry (entry.key)}<dt title={entry.key}>{propertyName(entry.key)}</dt>
  <dd><PropertyValue value={entry.value} href={REF_KEYS.has(entry.key) ? href : undefined} /></dd>{/each}
