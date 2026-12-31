<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Answer } from "./answers.svelte";
  import { ApiError, appHref, title } from "./client";
  import Diff from "./Diff.svelte";
  import { age, exactDate, percent, plural } from "./format";
  import ReviewDocument from "./ReviewDocument.svelte";
  import ReviewEvidence from "./ReviewEvidence.svelte";
  import {
    activityReturn,
    changeSource,
    conceptLocation,
    outOfDate,
    proposalHref,
    proposalReason,
    record,
    rows,
    text,
    type ReviewProposal,
  } from "./review-model";
  import { nameOpened } from "./state/workspace.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Segmented from "./ui/Segmented.svelte";
  import Time from "./ui/Time.svelte";
  import Unread from "./ui/Unread.svelte";
  import { leavingLines } from "./ui/diff-view.js";
  import type { ProposalDetail } from "./types";

  let {
    proposal,
    answer,
    noop,
    query,
    alone,
    actions,
    failure,
    layout = $bindable(),
    heading = $bindable(),
    scroller = $bindable(),
  }: {
    /** What is known of the change so far: its row in the list, or its detail. */
    proposal: ReviewProposal | undefined;
    answer: Answer<ProposalDetail>;
    /** The asset already holds the suggested text. */
    noop: boolean;
    query: URLSearchParams;
    /** The list is not beside it, so this is the page: it has the page's heading and the way back. */
    alone: boolean;
    actions?: Snippet | undefined;
    /** What went wrong with the last decision on it. */
    failure?: Snippet | undefined;
    layout: "inline" | "side";
    heading?: HTMLElement | undefined;
    scroller?: HTMLElement | undefined;
  } = $props();

  const detail = $derived(answer.current);
  const missing = $derived(answer.error instanceof ApiError && answer.error.code === "PROPOSAL_NOT_FOUND");
  const pending = $derived(proposal?.status === "pending");
  nameOpened(() => (proposal ? title(proposal) : ""));
  const happened = $derived(proposal?.status === "accepted" || proposal?.status === "reverted");
  const review = $derived(record(proposal?.review));
  const reason = $derived(proposal ? proposalReason(proposal) : "");
  const verb = $derived.by(() => {
    const [now, past] = proposal?.isRetire
      ? ["Archives", "Archived"]
      : detail?.diff?.isNew
        ? ["Adds", "Added"]
        : ["Updates", "Updated"];
    return happened ? past : pending ? now : `Would have ${past.toLowerCase()}`;
  });
  /** A new asset exists once it is accepted; an archived one no longer does. */
  const exists = $derived(proposal?.isRetire ? pending : !detail?.diff?.isNew || proposal?.status === "accepted");
  const stale = $derived(detail && outOfDate(detail));
  const target = $derived(
    proposal
      ? `ref=${encodeURIComponent(proposal.ref)}&returnTo=${encodeURIComponent(proposalHref(proposal.id, query))}`
      : "",
  );
  const assetHref = $derived(appHref(`/library/asset?${target}`));
  // The file of an env or secret is edited on its own page.
  const editHref = $derived(
    ["env", "secret"].includes(proposal?.type ?? "") ? assetHref : appHref(`/library/asset?${target}&view=edit`),
  );
  const outcome = $derived(
    ({ accepted: "Accepted", rejected: "Rejected", reverted: "Reverted" } as Record<string, string>)[
      proposal?.status ?? ""
    ],
  );
  // akm keeps who accepted a change through its revert, so a reverted one names no one.
  const decider = $derived(
    proposal?.status === "reverted"
      ? ""
      : (({ human: " by you", triage: " by the judge" } as Record<string, string>)[proposal?.decider ?? ""] ?? ""),
  );
  const waited = $derived(age(proposal?.waitingSince));
  const validation = $derived(record(detail?.validation));
  const errors = $derived(rows(validation.findings).filter((finding) => finding.severity === "error"));
  const risk = $derived(record(record(detail?.proposal.retirement).continuityRisk));
  const lost = $derived(Number(risk.failingQueries) || 0);
  const unchecked = $derived(Number(risk.unverifiedQueries) || 0);
  const searches = $derived(
    [
      lost ? `${plural(lost, "search no longer finds", "searches no longer find")} it` : "",
      unchecked ? `${plural(unchecked, "search", "searches")} could not be checked` : "",
    ].filter(Boolean),
  );
  const markdown = $derived(!detail?.diff?.targetPath || detail.diff.targetPath.endsWith(".md"));
  /** The whole text of an asset the change adds or archives: it has one version, so it is read and not compared. */
  const whole = $derived.by(() => {
    const diff = detail?.diff;
    if (!diff || diff.redacted || diff.truncated) return null;
    if (proposal?.isRetire) return leavingLines(diff.unified)?.join("\n") ?? null;
    return diff.isNew && typeof diff.after === "string" ? diff.after : null;
  });
  let view = $state<"document" | "text">("document");
  const judge = $derived(proposal?.gateDecision?.outcome ?? text(record(proposal?.retirement).judgeLabel, ""));
  const changes = $derived(rows(detail?.proposal.changes));
  const analytics = $derived(activityReturn(query.get("returnTo")));
</script>

<PageHeader
  title={proposal ? title(proposal) : "Suggested change"}
  level={alone ? 1 : 2}
  crumbs={alone
    ? [
        ...(analytics ? [{ label: "Insights", href: appHref(analytics) }] : []),
        {
          label: query.get("status") === "recent" ? "Recent decisions" : "All suggested changes",
          href: appHref(proposalHref("", query)),
        },
      ]
    : []}
  {actions}
  bind:heading
>
  {#if detail && proposal}
    <span>{conceptLocation(proposal.ref, proposal.type)}</span>
    <span
      >{verb}
      {#if exists}<a href={assetHref}>the asset</a>{:else}the asset{/if}</span
    >
    {#if outcome}<span>{outcome}{decider}, <Time value={text(review.decidedAt ?? proposal.updatedAt, "")} /></span>{/if}
    <span>{changeSource(proposal)}</span>
    {#if pending}{#if waited !== "just now"}<span title={exactDate(proposal.waitingSince)}>Waiting {waited}</span>{/if}
      {#if typeof proposal.confidence === "number"}<span>Confidence {percent(proposal.confidence)}</span>{/if}
      {#if stale}<span class="badge" data-tone="warn">Out of date</span>{/if}{/if}
  {:else}&nbsp;{/if}
</PageHeader>

<div class="review-scroll" bind:this={scroller}>
  {@render failure?.()}
  {#if missing || (answer.error && detail)}<ErrorBlock
      title="This change could not open"
      error={answer.error}
      {...missing ? {} : { retry: () => answer.refresh() }}
    />{/if}
  {#if !detail || !proposal}{#if !missing}<Unread
        {answer}
        title="This change could not open"
        label="Loading the suggested change…"
        rows={8}
      />{/if}
  {:else}
    {#if validation.ok === false}<Notice tone="warn" title="This change did not pass the format checks.">
        {#if errors.length}<ul>
            {#each errors as finding}<li>{text(finding.message)}</li>{/each}
          </ul>{/if}
      </Notice>{/if}
    {#if stale}<Notice tone="warn" title="This change is out of date.">
        <p id="out-of-date" data-stale tabindex="-1">
          {stale.why}
          {#if stale.edit}<a href={editHref}>Edit the asset</a>, or reject the change.{:else}Reject the change.{/if}
        </p>
      </Notice>{/if}
    {#if proposal.status === "reverted" && !proposal.isRetire && !detail.diff?.isNew}<p class="undo">
        The asset got its previous version back. To use this text after all, <a href={editHref}>edit the asset</a>.
      </p>{/if}
    {#if proposal.status === "accepted" && detail.diff?.isNew}<p class="undo">
        To undo it, <a href={assetHref}>archive the asset</a>.
      </p>{/if}
    {#if noop}<Notice tone="warn"><p>This change is already in the asset. You can reject it.</p></Notice>{/if}
    {#if searches.length}<Notice tone="warn" title="Some searches may stop finding this.">
        <p>{searches.join(", and ")}.</p>
      </Notice>{/if}
    {#if proposal.status === "rejected" && review.reason}<section>
        <h3>Why it was rejected</h3>
        <p class="reason">{text(review.reason)}</p>
      </section>{/if}
    {#if reason}<section>
        <h3>Why akm suggested this</h3>
        <p class="reason">{reason}</p>
      </section>{/if}
    <ReviewEvidence {detail} />
    <section class="change">
      {#if detail.diffError}<Notice tone="warn" title="The change could not be shown.">
          <p>{detail.diffError}</p>
        </Notice>
      {:else if happened && !proposal.isRetire && detail.diff && !detail.diff.isNew && !detail.diff.redacted && detail.diff.before === null}
        <p class="muted">akm kept no earlier version of this asset, so what changed cannot be shown.</p>
      {:else if whole !== null}
        {#if markdown}<div class="diff-bar">
            <Segmented
              label="Show as"
              options={[
                { value: "document", label: "Document" },
                { value: "text", label: "Text" },
              ]}
              bind:value={view}
            />
          </div>{/if}
        {#if markdown && view === "document"}{#key proposal.id}<ReviewDocument
              ref={proposal.ref}
              type={proposal.type ?? ""}
              title={title(proposal)}
              content={whole}
              read={detail.diff?.document ?? null}
            />{/key}{:else}<pre class="code whole">{whole}</pre>{/if}
      {:else if detail.diff}<Diff
          prose={markdown}
          before={detail.diff.before}
          after={detail.diff.after}
          beforeLabel={happened ? "Before" : "Current"}
          afterLabel={happened ? "After" : "Suggested"}
          unified={detail.diff.unified ?? ""}
          redacted={detail.diff.redacted ?? false}
          truncated={detail.diff.truncated ?? false}
          bind:layout
        />{/if}
    </section>
    <dl class="kv">
      {#if changes.length > 1}{#each changes as change}<dt>Change</dt>
          <dd class="mono">{text(change.op)} {text(change.ref)}</dd>{/each}{:else}<dt>Saved as</dt>
        <dd class="mono">{proposal.ref}</dd>{/if}
      {#if judge}<dt>Judge</dt>
        <dd>{judge}{proposal.gateDecision?.reason ? ` (${proposal.gateDecision.reason})` : ""}</dd>{/if}
    </dl>
  {/if}
</div>

<style>
  .review-scroll {
    display: grid;
    align-content: start;
    gap: var(--space-5);
  }
  .review-scroll > :global(:is(section, .notice)) {
    margin-block: 0;
  }
  .review-scroll :global(section > h3) {
    margin-block: 0 var(--space-1);
  }
  .undo {
    margin: 0;
  }
  .reason {
    max-inline-size: 72ch;
    margin: 0;
    font-size: var(--text-m);
    white-space: pre-line;
  }
  .change {
    min-inline-size: 0;
    container: change / inline-size;
  }
  .whole {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .kv {
    padding-block-start: var(--space-4);
    border-block-start: 1px solid var(--border);
    color: var(--muted);
  }
</style>
