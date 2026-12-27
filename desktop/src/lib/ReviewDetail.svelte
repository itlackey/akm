<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import Diff from "./Diff.svelte";
  import ReviewEvidence from "./ReviewEvidence.svelte";
  import { appHref, title } from "./client";
  import Crumbs from "./ui/Crumbs.svelte";
  import { changeStatus, proposalHref } from "./review-model";
  import type { ProposalDetail } from "./types";

  let {
    detail,
    noop,
    query,
    heading = $bindable(),
  }: { detail: ProposalDetail; noop: boolean; query: URLSearchParams; heading?: HTMLHeadingElement } = $props();
  const current = $derived(detail.proposal);
</script>

<!-- Reading order, visual and DOM, at every window size: what it is, what to watch for, why it was proposed, the change
     itself, then the rest of the evidence. The reason is short, so it never pushes out of view with a long diff. -->
<div class="proposal-back">
  <Crumbs crumbs={[{ label: "All suggested changes", href: appHref(proposalHref("", query)) }]} />
</div>
<header class="proposal-summary">
  <div class="proposal-title">
    <h2 bind:this={heading} tabindex="-1">{title(current)}</h2>
    <div class="badges">
      {#if current.status !== "pending"}<span class="badge">{changeStatus(current.status)}</span
        >{/if}{#if current.isRetire}<span class="badge">Archives the asset</span>{/if}
    </div>
  </div>
  <div class="proposal-location">
    <span class="mono wrap small">{current.ref}</span>{#if detail.diff?.isNew}<span class="muted small">New asset</span
      >{:else}<a
        class="target-link"
        href={appHref(
          `/library/asset?ref=${encodeURIComponent(current.ref)}&view=files&returnTo=${encodeURIComponent(proposalHref(current.id, query))}`,
        )}>Open in Files</a
      >{/if}
  </div>
</header>
{#key current.id}<ReviewEvidence {detail} {noop}>
    <!-- The diff below names itself (one region, not one inside another); the heading says what it is here. -->
    <section class="change">
      <h3>Suggested change</h3>
      {#if detail.diff}<Diff
          before={detail.diff.before}
          after={detail.diff.after}
          unified={detail.diff.unified ?? ""}
          redacted={detail.diff.redacted ?? false}
          truncated={detail.diff.truncated ?? false}
        />{:else}<p class="muted">The change could not be shown.</p>{/if}
    </section>
  </ReviewEvidence>{/key}

<style>
  .proposal-back {
    display: none;
  }
  .proposal-summary {
    margin: 0 0 var(--space-2);
  }
  .proposal-title,
  .proposal-location {
    display: flex;
    align-items: center;
    gap: var(--space-2) var(--space-4);
    flex-wrap: wrap;
  }
  .proposal-title h2 {
    font-size: var(--text-l);
    margin: 0;
    scroll-margin-top: calc(var(--top-inset) + 8px);
  }
  .proposal-location {
    margin-top: var(--space-1);
  }
  .target-link {
    font-size: var(--text-s);
  }
  .change {
    margin-block-start: var(--space-2);
    scroll-margin-block-start: calc(var(--top-inset) + var(--space-2));
  }
  section h3 {
    font-size: var(--text-s);
    margin: var(--space-2) 0 var(--space-2);
  }
  .wrap {
    overflow-wrap: anywhere;
  }
  section :global(.change-preview) {
    margin-block-start: 0;
  }
  @media (width < 48rem) {
    .proposal-back {
      display: block;
      margin: 0 0 var(--space-3);
    }
  }
  @media (width >= 48rem) and (max-height: 700px) {
    .proposal-back {
      display: block;
      margin: 0 0 var(--space-2);
    }
  }
</style>
