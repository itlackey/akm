<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // The whole text of an asset a change adds or archives, as Library would show it: what it is about, the document,
  // and its other properties.
  import Markdown from "./Markdown.svelte";
  import { propertyName } from "./property-names";
  import PropertyValue from "./PropertyValue.svelte";
  import { refParts } from "./review-model";
  import type { ProposalDetail } from "./types";

  type Read = NonNullable<ProposalDetail["diff"]>["document"];
  let {
    ref,
    type,
    title,
    content,
    read,
  }: {
    ref: string;
    type: string;
    title: string;
    content: string;
    /** Its frontmatter as akm reads it; null where akm cannot, and the text stands as it is. */
    read: Read;
  } = $props();

  const { bundle } = $derived(refParts(ref));
  const value = (key: string) => read?.entries.find((entry) => entry.key === key)?.value;
  const description = $derived(typeof value("description") === "string" ? String(value("description")) : "");
  /** What the heading, the line under it and the description do not say; akm's own keys first. */
  const properties = $derived(
    (read?.entries ?? [])
      .filter(
        ({ key, value }) =>
          !(key === "description" && description) &&
          !(key === "title" && value === title) &&
          !(key === "type" && value === type),
      )
      .toSorted((a, b) => Number(b.known) - Number(a.known)),
  );
  /** Entries of a list shown before the rest is only counted: a long one is a machine's record. */
  const MOST = 5;
</script>

{#if !read}<pre class="plain">{content}</pre>{:else}
  <div class={["document", { alone: !properties.length }]}>
    <div class="body">
      {#if description}<p class="description">{description}</p>{/if}
      <Markdown {content} bodyStart={read.bodyStart} omitHeading={title} {ref} {bundle} />
    </div>
    {#if properties.length}<section class="properties" aria-label="Properties">
        <h3>Properties</h3>
        <dl>
          {#each properties as { key, value } (key)}<dt>{propertyName(key)}</dt>
            <dd>
              {#if Array.isArray(value) && value.length > 1 && value.join("").length > 60}<ul>
                  {#each value.slice(0, MOST) as item}<li><PropertyValue value={item} /></li>{/each}
                  {#if value.length > MOST}<li class="muted">and {value.length - MOST} more</li>{/if}
                </ul>{:else}<PropertyValue {value} />{/if}
            </dd>{/each}
        </dl>
      </section>{/if}
  </div>
{/if}

<style>
  .document {
    display: grid;
    gap: var(--space-5) var(--space-7);
  }
  .body {
    min-inline-size: 0;
    max-inline-size: var(--text-max);
  }
  .description {
    margin: 0 0 var(--space-5);
    color: var(--muted);
    font-size: var(--text-m);
    line-height: var(--leading-text);
  }
  .plain {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .properties {
    max-inline-size: var(--text-max);
    margin: 0;
    padding-block-start: var(--space-4);
    border-block-start: 1px solid var(--border);
  }
  dl {
    display: grid;
    margin: 0;
  }
  dt {
    margin-block-start: var(--space-3);
    color: var(--muted);
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    padding-block: 2px;
  }
  /* With room for both, the properties stand beside the document, as they do in Library. */
  @container change (width >= 64rem) {
    .document:not(.alone) {
      grid-template-columns: minmax(0, var(--text-max)) minmax(0, 20rem);
    }
    .properties {
      padding: 0;
      border: 0;
    }
  }
</style>
