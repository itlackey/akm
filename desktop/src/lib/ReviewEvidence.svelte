<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { title } from "./client";
  import { openAsset } from "./navigation";
  import { plural } from "./format";
  import { record, rows, text } from "./review-model";
  import type { ProposalDetail } from "./types";

  // What to know before reading the change: what the format checks remark, and for an archived asset what replaces it.
  let { detail }: { detail: ProposalDetail } = $props();

  const p = $derived(detail.proposal);
  const remarks = $derived(rows(record(detail.validation).findings).filter((finding) => finding.severity !== "error"));
  const retirement = $derived(record(p.retirement));
  const ranks = $derived(rows(record(retirement.continuityRisk).ranks));
  const successor = $derived(text(retirement.successorRef, ""));
  const list = (value: unknown) => (Array.isArray(value) ? value.map((entry) => text(entry)) : []);
  const differences = $derived(
    [
      ["Only in the archived asset", list(retirement.onlyInRetired)] as const,
      ["Only in the asset it keeps", list(retirement.onlyInSuccessor)] as const,
    ].filter(([, lines]) => lines.length),
  );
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
      {#if successor}<a href={openAsset(successor)}>{title({ title: p.retirement.successorTitle, ref: successor })}</a>
        stays{typeof retirement.cosine === "number"
          ? `. The two are ${Math.round(retirement.cosine * 100)}% similar`
          : ""}.{:else}Nothing.{/if}
    </p>
    {#each differences as [label, lines] (label)}<h4>{label}</h4>
      <ul>
        {#each lines as line}<li>{line}</li>{/each}
      </ul>{/each}
    {#if ranks.length}<h4>Where searches find them</h4>
      <div class="table-wrap">
        <table>
          <caption>Where each search finds the two assets</caption>
          <thead>
            <tr><th>Search</th><th class="num">Archived asset</th><th class="num">Kept asset</th></tr>
          </thead><tbody>
            {#each ranks as rank}<tr>
                <th>{text(rank.query)}</th><td class="num">{text(rank.retiredRank)}</td><td class="num">
                  {text(rank.successorRank, "Not in the first 10")}
                </td>
              </tr>{/each}
          </tbody>
        </table>
      </div>{/if}
  </section>{/if}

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
  section {
    max-inline-size: var(--text-max);
  }
</style>
