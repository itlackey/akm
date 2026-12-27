<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref, title } from "./client";
  import { plural } from "./format";
  import { record, rows, text } from "./review-model";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  import Time from "./ui/Time.svelte";
  import type { ProposalDetail } from "./types";

  // What is on record about a suggested change besides the change itself. What has to be read before deciding is above it.
  let { detail }: { detail: ProposalDetail } = $props();

  const p = $derived(detail.proposal);
  const remarks = $derived(rows(record(detail.validation).findings).filter((finding) => finding.severity !== "error"));
  const retirement = $derived(record(p.retirement));
  const ranks = $derived(rows(record(retirement.continuityRisk).ranks));
  const successor = $derived(text(retirement.successorRef, ""));
  const judge = $derived(p.gateDecision?.outcome ?? text(retirement.judgeLabel, ""));
  const list = (value: unknown) => (Array.isArray(value) ? value.map((entry) => text(entry)) : []);
  const differences = $derived(
    [
      ["Only in the archived asset", list(retirement.onlyInRetired)] as const,
      ["Only in the asset it keeps", list(retirement.onlyInSuccessor)] as const,
    ].filter(([, lines]) => lines.length),
  );
  const assetHref = (ref: string) => appHref(`/library/asset?ref=${encodeURIComponent(ref)}`);
</script>

{#if remarks.length}<section>
    <h3>{plural(remarks.length, "remark")} from the format checks</h3>
    <ul>
      {#each remarks as finding}<li>{text(finding.message)}</li>{/each}
    </ul>
  </section>{/if}
{#if p.retirement}<section>
    <h3>What replaces it</h3>
    <p>
      {#if successor}<a href={assetHref(successor)}>{title({ title: p.retirement.successorTitle, ref: successor })}</a>
        stays{typeof retirement.cosine === "number"
          ? `. The two are ${Math.round(retirement.cosine * 100)}% similar`
          : ""}.{:else}Nothing.{/if}
    </p>
    {#if differences.length || ranks.length}<details>
        <summary>Compare the two</summary>
        {#each differences as [label, lines] (label)}<h4>{label}</h4>
          <ul>
            {#each lines as line}<li>{line}</li>{/each}
          </ul>{/each}
        {#if ranks.length}<div class="table-wrap">
            <table>
              <caption>Where each search finds the two assets</caption>
              <thead><tr><th>Search</th><th class="num">Archived asset</th><th class="num">Kept asset</th></tr></thead
              ><tbody
                >{#each ranks as rank}<tr
                    ><th>{text(rank.query)}</th><td class="num">{text(rank.retiredRank)}</td><td class="num"
                      >{text(rank.successorRank, "Not in the first 10")}</td
                    ></tr
                  >{/each}</tbody
              >
            </table>
          </div>{/if}
      </details>{/if}
  </section>{/if}
<TechnicalDetails>
  <dl class="kv">
    <dt>ID</dt>
    <dd class="mono">{p.id}</dd>
    <dt>Asset</dt>
    <dd class="mono">{p.ref}</dd>
    <dt>Suggested</dt>
    <dd><Time value={p.createdAt} /></dd>
    <dt>Source</dt>
    <dd class="mono">{p.source}</dd>
    {#if p.sourceRun}<dt>From run</dt>
      <dd class="mono">{p.sourceRun}</dd>{/if}
    {#if judge}<dt>Judge</dt>
      <dd>{judge}{p.gateDecision?.reason ? ` (${p.gateDecision.reason})` : ""}</dd>{/if}
    {#if typeof p.confidence === "number"}<dt>Confidence</dt>
      <dd>{p.confidence.toFixed(2)}</dd>{/if}
    {#each rows(p.changes) as change}<dt>Change</dt>
      <dd class="mono">{text(change.op)} {text(change.ref)}</dd>{/each}
  </dl>
</TechnicalDetails>

<style>
  h4 {
    margin-block: var(--space-3) var(--space-1);
  }
  p,
  ul {
    margin: 0;
  }
  ul {
    padding-inline-start: var(--space-5);
  }
  .kv {
    margin-block-start: var(--space-2);
  }
</style>
