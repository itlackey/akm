<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { agentLabel, nameTitle, plural } from "./format";
  import type { AssetRead, Improvement } from "./library-model";
  import type { FrontmatterRead } from "./types";
  import Properties from "./Properties.svelte";
  import { changeSource } from "./review-model";
  import Icon from "./Icon.svelte";
  import ShowMore from "./ui/ShowMore.svelte";
  import Time from "./ui/Time.svelte";
  let {
    data,
    improve,
    properties,
    href,
    unavailable,
    level,
    onCopyId,
  }: {
    data: Extract<AssetRead, { redacted: false }>;
    /** What akm suggested for the asset and how often it was used; null until it is read. */
    improve: Improvement | null;
    /** The file's own properties. */
    properties: FrontmatterRead["entries"];
    /** Where another asset opens. */
    href: (ref: string) => string;
    /** Why `improve` could not be read. */
    unavailable: string;
    level: 2 | 3;
    onCopyId: () => void;
  } = $props();
  const used = $derived(improve?.usageByWeek.reduce((sum, week) => sum + week.hits, 0) ?? 0);
  const answers = $derived(data.feedback?.history ?? []);
  let shownAnswers = $state(10),
    shownChanges = $state(10);
  const from = (source: string) => (source === "user" ? "you" : agentLabel(source));
  const decision = (outcome: string) =>
    ({
      pending: "Waiting for your decision",
      you: "Accepted by you",
      judge: "Accepted by the judge",
      unknown: "Accepted, reviewer not recorded",
    })[outcome] ?? nameTitle(outcome);
</script>

<dl class="kv">
  <dt>ID</dt>
  <dd>
    {#if data.durableRef}<span class="mono">{data.durableRef}</span>
      <button type="button" class="btn-quiet" onclick={onCopyId}><Icon name="copy" />Copy ID</button>
    {:else}Not in the search index{/if}
  </dd>
  <dt>File</dt>
  <dd class="mono">{data.asset.path ?? "Not recorded"}</dd>
  <dt>Used</dt>
  <dd>
    {#if improve}{used ? `${plural(used, "time")} in the last 90 days` : "Not in the last 90 days"}
    {:else}{unavailable ? "No data" : ""}{/if}
  </dd>
  <Properties entries={properties} {href} />
</dl>

<section>
  <svelte:element this={`h${level}`}>Feedback</svelte:element>
  {#if answers.length}<ul class="row-list">
      {#each answers.slice(0, shownAnswers) as answer}<li>
          <span class="what"
            >{answer.signal === "positive" ? "Helpful" : "Not right"}{answer.reason ? `: ${answer.reason}` : ""}</span
          ><span class="when"><Time value={answer.at} /> by {from(answer.source)}</span>
        </li>{/each}
    </ul>
    {#if answers.length > 10}<ShowMore bind:shown={shownAnswers} total={answers.length} step={10} one="answer" />{/if}
  {:else}<p class="muted">No feedback yet.</p>{/if}
</section>

<section>
  <svelte:element this={`h${level}`}>Suggested changes</svelte:element>
  {#if improve?.proposals.length}<ul class="row-list">
      {#each improve.proposals.slice(0, shownChanges) as proposal (proposal.id)}<li>
          <a class="what" href={appHref("/review/" + encodeURIComponent(proposal.id))}
            >{decision(proposal.status === "pending" ? "pending" : proposal.outcome)}</a
          ><span class="when"
            >{#if proposal.decidedAt}<Time value={proposal.decidedAt} />,{/if}
            {changeSource(proposal)}</span
          >
        </li>{/each}
    </ul>
    {#if improve.proposals.length > 10}<ShowMore
        bind:shown={shownChanges}
        total={improve.proposals.length}
        step={10}
        one="change"
      />{/if}
  {:else if improve}<p class="muted">No changes were suggested for this asset.</p>
  {:else if unavailable}<p class="muted">This history could not load. {unavailable}</p>{/if}
</section>

<style>
  .kv {
    align-items: baseline;
  }
  .kv button {
    --control-height: var(--control-height-small);
    margin-inline-start: var(--space-2);
  }
  :is(h2, h3) {
    margin-block-end: var(--space-2);
  }
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--space-4);
  }
  .what {
    flex: 1 1 20rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  .when {
    color: var(--muted);
  }
  p {
    margin: 0;
  }
  @media (width < 48rem) {
    .kv button {
      display: flex;
      margin-inline-start: 0;
      padding-inline: 0;
    }
  }
</style>
