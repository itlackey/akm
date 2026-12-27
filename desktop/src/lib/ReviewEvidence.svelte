<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ProposalDetail } from "./types";
  import { changeStatus, proposalReason, record, rows, text } from "./review-model";
  import { appHref } from "./client";
  import { age, exactDate, plural } from "./format";
  import Time from "./ui/Time.svelte";

  let {
    detail,
    noop,
    children,
  }: {
    detail: ProposalDetail;
    noop: boolean;
    /** The suggested change: it is read after the warnings and the reason, and before the rest of the evidence. */
    children?: Snippet;
  } = $props();
  const p = $derived(detail.proposal);
  const validation = $derived(record(detail.validation));
  const findings = $derived(rows(validation.findings));
  const errors = $derived(findings.filter((f) => f.severity === "error"));
  const others = $derived(findings.filter((f) => f.severity !== "error"));
  const retirement = $derived(record(p.retirement));
  const risk = $derived(record(retirement.continuityRisk));
  const review = $derived(record(p.review));
  const reasonText = $derived(proposalReason(p));
  const judgeText = $derived(
    p.gateDecision?.outcome ?? (p.retirement && typeof retirement.judgeLabel === "string" ? retirement.judgeLabel : ""),
  );
  const severityLabel = (value: unknown) =>
    (({ error: "Error", warn: "Warning", warning: "Warning", info: "Info" }) as Record<string, string>)[
      text(value, "info")
    ] ?? text(value, "info");
  const missing = (value: string) => value === "Not recorded";
  const validationText = $derived(
    detail.validation == null
      ? "Not recorded"
      : validation.ok === false
        ? "Did not pass"
        : findings.length
          ? plural(findings.length, "finding")
          : "Passed",
  );
</script>

<!-- Actionable warnings and the reason come first, so they are never hidden beneath the diff; the rest of the evidence follows it. -->
{#if validation.ok === false}<div class="notice notice-fail">
    <strong>This change did not pass its checks.</strong> See the findings below.
  </div>{/if}
{#if noop}<div class="notice notice-warn">
    <strong>This change is already in the asset.</strong> You can reject it.
  </div>{/if}
{#if p.retirement && risk.failingQueries !== undefined}<div class="notice notice-warn">
    <strong>Some searches may stop finding this.</strong>
    {plural(Number(risk.failingQueries) || 0, "search", "searches")} no longer find it, and {text(
      risk.unverifiedQueries,
      "0",
    )} could not be checked.
  </div>{/if}
{#if detail.diffError}<div class="notice notice-warn">
    <strong>The change could not be shown.</strong>
    {detail.diffError}
  </div>{/if}

<section class="why" aria-labelledby="review-why">
  <!-- With no reason on record the note shares the heading's line, so a short window keeps room for the change. -->
  <div class="why-head">
    <h3 id="review-why">{record(p).reason ? "Why akm suggests this" : "Why it needs your review"}</h3>
    {#if !reasonText}<span class="muted">No reason was recorded.</span>{/if}
  </div>
  {#if reasonText}<p class="reason">{reasonText}</p>{/if}
  <dl class="facts">
    <div>
      <dt>Process</dt>
      <dd>{p.source}</dd>
    </div>
    <div>
      <dt>Waiting</dt>
      <dd class={missing(age(p.waitingSince)) ? "missing" : undefined}>
        <span title={exactDate(p.waitingSince)}>{age(p.waitingSince)}</span>
      </dd>
    </div>
    <div>
      <dt>Judge</dt>
      <dd class={judgeText ? undefined : "missing"}>{judgeText || "Not recorded"}</dd>
    </div>
    <div>
      <dt>Confidence</dt>
      <dd class={typeof p.confidence === "number" ? undefined : "missing"}>
        {typeof p.confidence === "number" ? p.confidence.toFixed(2) : "Not recorded"}
      </dd>
    </div>
    <div>
      <dt>Checks</dt>
      <dd class={missing(validationText) ? "missing" : undefined}>{validationText}</dd>
    </div>
  </dl>
</section>

{@render children?.()}
<section class="evidence" aria-label="Evidence">
  {#if p.gateDecision?.reason}<p class="judge muted small" title={p.gateDecision.reason}>
      Judge: {p.gateDecision.reason}
    </p>{/if}
  {#if findings.length}<ul class="plain findings" aria-label="Findings">
      {#each errors as finding}{@render item(finding)}{/each}
      {#each others.slice(0, 3) as finding}{@render item(finding)}{/each}
    </ul>
    {#if others.length > 3}<details>
        <summary>Show all {findings.length} findings</summary>
        <ul class="plain findings">
          {#each others.slice(3) as finding}{@render item(finding)}{/each}
        </ul>
      </details>{/if}{/if}
  {#if p.retirement}
    <p class="retire">
      Archives <a
        class="mono wrap"
        href={appHref(`/library/asset?ref=${encodeURIComponent(text(retirement.retiredRef, p.ref))}`)}
        >{text(retirement.retiredRef, p.ref)}</a
      >
      and keeps
      {#if typeof retirement.successorRef === "string"}<a
          class="mono wrap"
          href={appHref(`/library/asset?ref=${encodeURIComponent(retirement.successorRef)}`)}
          >{retirement.successorRef}</a
        >{:else}nothing in its place{/if}{typeof retirement.cosine === "number"
        ? `. They are ${Math.round(retirement.cosine * 100)}% similar.`
        : "."}
    </p>
    <p class="muted small">Reason: {text(retirement.reason)}</p>
    <details>
      <summary>Compare the two</summary>
      <dl class="evidence-grid">
        <dt>Judge</dt>
        <dd>{text(retirement.judgeLabel)}: {text(retirement.judgeReason)}</dd>
        {#each [["onlyInRetired", "Only in the archived asset"], ["onlyInSuccessor", "Only in the asset it keeps"]] as [key, label]}<dt
          >
            {label}
          </dt>
          <dd>
            {#if Array.isArray(retirement[key]) && retirement[key].length}<ul>
                {#each retirement[key] as entry}<li>{text(entry)}</li>{/each}
              </ul>{:else}Nothing{/if}
          </dd>{/each}
      </dl>
      {#if rows(risk.ranks).length}<div class="table-wrap">
          <table>
            <caption>Where each search finds the two assets</caption>
            <thead><tr><th>Search</th><th class="num">Archived asset</th><th class="num">Kept asset</th></tr></thead
            ><tbody
              >{#each rows(risk.ranks) as rank}<tr
                  ><th>{text(rank.query)}</th><td class="num">{text(rank.retiredRank)}</td><td class="num"
                    >{text(rank.successorRank, "Not in the first 10")}</td
                  ></tr
                >{/each}</tbody
            >
          </table>
        </div>{/if}
    </details>
  {/if}
  <details>
    <summary>Technical details</summary>
    <dl class="evidence-grid">
      <dt>Suggested change id</dt>
      <dd class="mono wrap">{p.id}</dd>
      <dt>Suggested</dt>
      <dd><Time value={p.createdAt} /></dd>
      {#if p.sourceRun}<dt>From run</dt>
        <dd class="mono wrap">{p.sourceRun}</dd>{/if}
      {#if p.gateDecision?.reason}<dt>Judge reason</dt>
        <dd>{p.gateDecision.reason}</dd>{/if}
      {#if p.proposedTarget}<dt>Saves to</dt>
        <dd>{p.proposedTarget.source}</dd>{/if}
      {#if p.review}<dt>Decision</dt>
        <dd>
          {changeStatus(text(review.outcome))}{p.decider ? ` by ${p.decider}` : ""}, <Time
            value={text(review.decidedAt, "")}
          />
        </dd>
        <dt>Reason</dt>
        <dd>{text(review.reason)}</dd>{/if}
    </dl>
    {#if rows(p.changes).length}<ul class="plain">
        {#each rows(p.changes) as change}<li>
            <span class="badge">{text(change.op)}</span> <code class="wrap">{text(change.ref)}</code>
          </li>{/each}
      </ul>{/if}
  </details>
</section>

{#snippet item(finding: Record<string, unknown>)}
  <li>
    <span class="badge" data-tone={finding.severity === "error" ? "fail" : "warn"}
      >{severityLabel(finding.severity)}</span
    >
    <strong>{text(finding.kind, "Finding")}</strong>
    <span>{text(finding.message)}</span>
  </li>
{/snippet}

<style>
  .why,
  .evidence {
    margin-block: var(--space-3);
  }
  h3 {
    font-size: var(--text-s);
    margin: 0 0 var(--space-2);
  }
  .why-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--space-3);
  }
  .reason {
    max-width: 72ch;
    margin: 0 0 var(--space-2);
    font-size: var(--text-s);
    line-height: var(--leading);
  }
  /* Each fact is its own boxed cell, so five facts do not read as one run-on line, and wrapping stays tidy. */
  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    font-size: var(--text-s);
    margin: 0;
  }
  .facts > div {
    padding: 2px var(--space-2);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-small);
  }
  .facts dt {
    display: inline;
    color: var(--muted);
  }
  .facts dd {
    display: inline;
    margin: 0 0 0 var(--space-1);
    font-weight: var(--weight-medium);
  }
  @media (width < 48rem) {
    .facts {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(6.5rem, max-content));
      gap: var(--space-2) var(--space-5);
    }
    .facts > div {
      padding: 0;
      background: none;
      border: 0;
    }
    .facts dt {
      display: block;
      font-size: var(--text-s);
    }
    .facts dd {
      display: block;
      margin: 0;
    }
  }
  .facts dd.missing {
    color: var(--muted);
    font-weight: inherit;
  }
  .judge {
    margin: var(--space-1) 0 0;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .findings {
    margin-block: var(--space-2);
    font-size: var(--text-s);
  }
  .findings li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-1) var(--space-2);
    margin-block: var(--space-1);
  }
  .retire {
    margin: var(--space-2) 0 0;
    font-size: var(--text-s);
  }
  details {
    margin-block: var(--space-1) 0;
    font-size: var(--text-s);
  }
  .evidence-grid {
    display: grid;
    grid-template-columns: minmax(7rem, auto) minmax(0, 1fr);
    gap: var(--space-2) var(--space-4);
    font-size: var(--text-s);
  }
  .evidence-grid dt {
    color: var(--muted);
  }
  .evidence-grid dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .notice {
    margin-block: var(--space-2);
    padding-block: var(--space-2);
  }
</style>
