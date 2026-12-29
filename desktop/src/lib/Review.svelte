<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script module lang="ts">
  /** Single keys decide without asking, so they are off until someone turns them on, and only in this window. */
  let shortcuts = $state(false);
</script>

<script lang="ts">
  import { afterNavigate } from "$app/navigation";
  import { onDestroy, tick, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { ApiError, apiPost, appHref, title, toggleSelection } from "./client";
  import { plural } from "./format";
  import Icon from "./Icon.svelte";
  import { explain } from "./messages";
  import { navigate } from "./navigation";
  import ReviewDecision from "./ReviewDecision.svelte";
  import ReviewDetail from "./ReviewDetail.svelte";
  import ReviewList from "./ReviewList.svelte";
  import {
    acceptWarnings,
    activityReturn,
    ageBands,
    batchOutcome,
    changeSource,
    decided,
    nextAfterDecision,
    proposalHref,
    queueState,
    record,
    rejectionReason,
    settleDecision,
    withoutDecided,
    type BatchOutcome,
    type Decision,
    type ReviewProposal,
    type ReviewQueue,
  } from "./review-model";
  import { sectionHead } from "./page-title";
  import { forget, known, knownState, reread } from "./state/answers";
  import { showToast } from "./state/toasts.svelte";
  import { refreshPending, workspace } from "./state/workspace.svelte";
  import type { ProposalDetail } from "./types";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Loading from "./ui/Loading.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";

  let { id = "", query = new URLSearchParams() }: { id?: string; query?: URLSearchParams } = $props();

  // Below these widths the list and the change take turns, and on a phone the decision is a bar under the thumb.
  const stacked = new MediaQuery("width < 64rem");
  const phone = new MediaQuery("width < 48rem");

  const recent = $derived(query.get("status") === "recent");
  const source = $derived(query.get("source") ?? "");
  const age = $derived(query.get("age") ?? "");
  const filtered = $derived(["source", "age", "week", "class"].some((key) => query.get(key)));
  /** The list the address asks for; another one is loaded when it changes. */
  const listed = $derived(
    new URLSearchParams([
      ["status", recent ? "recent" : "pending"],
      ...["source", "age", "week", "class"].map((key) => [key, query.get(key) ?? ""]),
    ]).toString(),
  );

  let queue = $state<ReviewQueue | null>(null);
  let queueError = $state<unknown>(null);
  let loading = $state(false);
  let detail = $state<ProposalDetail | null>(null);
  let detailError = $state<unknown>(null);
  let selected = $state<string[]>([]);
  let busy = $state(false);
  /**
   * A decision opened this change, less than half a second ago. The second click or tap of a pair belongs to the change
   * that was here before, so it accepts nothing. A slower pair is told by its click count.
   */
  let arriving = $state(false);
  let arrival = 0;
  /** The decision a dialog asks about, for the open change or for the selected ones. */
  let asking = $state<{ action: Decision; targets: ReviewProposal[]; many: boolean } | null>(null);
  let choice = $state("");
  let details = $state("");
  let failure = $state<{ action: Decision; error: unknown } | null>(null);
  /** What a batch could not decide; it stays until it is dismissed. */
  let report = $state<(BatchOutcome & { action: Decision; titles: Map<string, string>; warnings: string[] }) | null>(
    null,
  );
  let refreshed = $state("");
  /** The last decision that can be taken back, for the key that does what the toast's button does. */
  let last: { action: Decision; target: ReviewProposal } | null = null;

  let region = $state<HTMLElement>();
  let heading = $state<HTMLElement>();
  let scroller = $state<HTMLElement>();
  let queueGeneration = 0;
  let detailGeneration = 0;
  let destroyed = false;

  /** With room for both, the first change is open beside the list. */
  const openId = $derived(id || (stacked.current ? "" : (queue?.proposals[0]?.id ?? "")));
  const alone = $derived(stacked.current && !!openId);
  const row = $derived(queue?.proposals.find((p) => p.id === openId));
  const current = $derived(detail?.proposal ?? row);
  const batch = $derived(selected.length > 0 && !stacked.current);
  const noop = $derived(
    !!(
      detail?.proposal.status === "pending" &&
      detail.diff &&
      !detail.diff.redacted &&
      !detail.diff.truncated &&
      typeof detail.diff.before === "string" &&
      detail.diff.before === detail.diff.after
    ),
  );
  /** The asset changed after the change was suggested: akm refuses the accept, and the change says what to do. */
  const stale = $derived(!!detail?.proposal.stale);
  /** akm keeps what an accept replaces, so replacing an asset can be undone and adding one cannot. */
  const undoable = $derived(!!detail?.diff && !detail.diff.isNew);
  const layout = $derived(query.get("layout") === "side" ? ("side" as const) : ("inline" as const));
  const sources = $derived(Object.entries(queue?.bySource ?? {}).filter(([name, count]) => count || name === source));
  const bands = $derived(
    Object.entries(ageBands).filter(
      ([band]) => band === age || queue?.backlog.some((one) => one[band as keyof typeof ageBands]),
    ),
  );
  const analytics = $derived(activityReturn(query.get("returnTo")));

  $effect(() => {
    void listed;
    untrack(() => {
      queue = null;
      selected = [];
      report = null;
      void load();
    });
  });
  let shown = "";
  $effect(() => {
    const next = openId;
    untrack(() => {
      const previous = shown;
      if (next === previous) return;
      shown = next;
      clearTimeout(arrival);
      arriving = busy;
      detail = null;
      detailError = null;
      failure = null;
      choice = "";
      details = "";
      if (next) {
        void open(next);
      } else {
        ++detailGeneration;
        if (previous && stacked.current) void focusRow(previous);
      }
    });
  });
  reread(() => {
    if (busy) return;
    void load();
    if (openId) void open(openId);
  });
  // A link to a change, the row of the open one included, leads to its title and from there to its buttons; so do Back
  // and Forward.
  afterNavigate(({ type }) => {
    if ((type === "link" || type === "popstate") && id) void focusOpen();
  });
  onDestroy(() => {
    destroyed = true;
    ++queueGeneration;
    ++detailGeneration;
  });

  function fetchQueue(): Promise<ReviewQueue> {
    return knownState("/proposals", { ...Object.fromEntries(new URLSearchParams(listed)), limit: "200" });
  }
  async function load() {
    const generation = ++queueGeneration;
    queueError = null;
    loading = true;
    try {
      const next = await fetchQueue();
      if (generation === queueGeneration) queue = next;
    } catch (error) {
      if (generation === queueGeneration) queueError = error;
    } finally {
      if (generation === queueGeneration) loading = false;
    }
  }
  async function open(proposal: string) {
    const generation = ++detailGeneration;
    detailError = null;
    try {
      const next = await known(`/proposals/${encodeURIComponent(proposal)}`);
      if (generation !== detailGeneration) return;
      detail = next;
      follow(next.proposal.status !== "pending");
      if (arriving) arrival = window.setTimeout(() => (arriving = false), 500);
    } catch (error) {
      if (generation === detailGeneration) detailError = error;
    }
  }
  /** An address that names a change opens the tab the change is in, with its row marked. */
  function follow(isDecided: boolean) {
    if (!id || isDecided === recent) return;
    const params = new URLSearchParams(query);
    for (const key of ["status", "source", "age", "week", "class"]) params.delete(key);
    if (isDecided) params.set("status", "recent");
    void navigate(proposalHref(id, params), true);
  }
  /** Reading starts at the title of the change just opened, or at the page's own when none is left. */
  async function focusOpen() {
    await tick();
    scroller?.scrollTo({ top: 0 });
    if (phone.current) scrollTo({ top: 0 });
    (heading ?? region?.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
  }
  async function focusRow(proposal: string) {
    await tick();
    region?.querySelector<HTMLElement>(`[data-id="${CSS.escape(proposal)}"]`)?.focus();
  }
  async function refresh() {
    refreshed = "";
    const opened = openId;
    forget();
    await load();
    if (opened && opened === openId) await open(opened);
    if (!queueError) refreshed = "Updated just now";
  }
  function filter(key: string, value: string) {
    const params = new URLSearchParams(query);
    if (value) params.set(key, value);
    else params.delete(key);
    void navigate(proposalHref("", params));
  }
  const show = (proposal: string, replace = false) => navigate(proposalHref(proposal, query), replace);
  /** The layout is in the address, so the next change opens in it too. */
  function setLayout(next: "inline" | "side") {
    const params = new URLSearchParams(query);
    if (next === "side") params.set("layout", next);
    else params.delete("layout");
    void navigate(proposalHref(id, params), true);
  }

  /** What the reviewer asked for: done at once where the toast can undo it, asked about first where it cannot. */
  function begin(action: Decision, many = false) {
    const targets = many
      ? (queue?.proposals ?? []).filter((p) => selected.includes(p.id))
      : detail
        ? [detail.proposal]
        : [];
    if (busy || !targets.length || (action === "accept" && !many && (arriving || stale))) return;
    failure = null;
    if (!many && (action === "reopen" || (action === "accept" && undoable))) {
      void decideNow(action, targets[0]!);
      return;
    }
    if (action === "reject" && stale && !many && !choice) choice = "Stale";
    if (action === "reject" && noop && !many && !choice) {
      choice = "Other";
      details = "The change is already in the asset.";
    }
    asking = { action, targets, many };
  }
  async function decideNow(action: Decision, target: ReviewProposal) {
    busy = true;
    try {
      await decide(action, target);
    } catch (error) {
      failure = { action, error };
      scroller?.scrollTo({ top: 0 });
    } finally {
      busy = false;
    }
  }
  /** The dialog's button. A failure goes back to the dialog, so the question and the reason stay. */
  async function confirm() {
    const { action, targets, many } = asking!;
    busy = true;
    try {
      if (many) await decideMany(action === "accept" ? "accept" : "reject", targets);
      else await decide(action, targets[0]!);
    } finally {
      busy = false;
    }
  }
  async function decide(action: Decision, target: ReviewProposal) {
    const order = (queue?.proposals ?? []).map((p) => p.id);
    const payload = action === "reject" ? { reason: rejectionReason(choice, details) } : {};
    const result = await settleDecision(
      () => apiPost(`/proposals/${encodeURIComponent(target.id)}/${action}`, payload),
      async (receipt) => {
        tell(action, target, receipt);
        if (!recent) leave([target.id]);
        queue = await fetchQueue();
      },
    );
    if (result.status === "failed") {
      if (!(result.error instanceof ApiError && result.error.code === "PROPOSAL_STALE")) throw result.error;
      // The asset changed after this page read it. The page says so now, with what to do.
      asking = null;
      await open(target.id);
      if (!stale) throw result.error;
      scroller?.scrollTo({ top: 0 });
      await tick();
      region?.querySelector<HTMLElement>("[data-stale]")?.focus();
      return;
    }
    settled(result.refreshError);
    if (recent) {
      // The decision changed what there is to show of it, not where it is.
      await show(target.id, true);
      await open(target.id);
    } else {
      const left = (queue?.proposals ?? []).map((p) => p.id);
      await show(nextAfterDecision(order, [target.id], target.id, left), true);
    }
    await focusOpen();
  }
  async function decideMany(action: "accept" | "reject", targets: ReviewProposal[]) {
    const ids = targets.map((p) => p.id);
    const payload = action === "reject" ? { reason: rejectionReason(choice, details) } : {};
    const result = await settleDecision(
      () => apiPost(`/proposals/${action}`, { ids, ...payload }),
      async (receipt) => {
        const outcome = batchOutcome(ids, receipt);
        const warnings = action === "accept" ? acceptWarnings(receipt.results ?? []) : [];
        report = outcome.failed.length
          ? { ...outcome, action, warnings, titles: new Map(targets.map((p) => [p.id, title(p)])) }
          : null;
        selected = outcome.selected;
        last = null;
        // What was left behind is said on the page, with the rest of the outcome.
        if (!report)
          showToast({
            kind: warnings.length ? "warning" : "success",
            key: "decision",
            title: `${plural(outcome.done.length, "change")} ${decided[action]}`,
            detail: warnings.join(" "),
            action: { label: "View", run: () => navigate("/review?status=recent") },
          });
        leave(outcome.done);
        queue = await fetchQueue();
      },
    );
    if (result.status === "failed") throw result.error;
    settled(result.refreshError);
    if (id && !queue?.proposals.some((p) => p.id === id)) await show("", true);
    await tick();
    const failed = region?.querySelector<HTMLElement>("[data-report]");
    if (failed) failed.focus();
    else await focusOpen();
  }
  /** Rows and counts change with the decision, before the reload confirms them. */
  function leave(ids: string[]) {
    if (queue) queue = withoutDecided(queue, ids);
    if (workspace.pendingCount !== null) workspace.pendingCount = Math.max(0, workspace.pendingCount - ids.length);
  }
  /** The decision is made: close what asked for it, and say so when the list could not follow. */
  function settled(refreshError: string | undefined) {
    asking = null;
    choice = "";
    details = "";
    void refreshPending();
    if (refreshError)
      showToast({
        kind: "warning",
        key: "queue-refresh",
        title: "The list did not refresh",
        detail: "The decision is saved. Counts may be out of date.",
        action: { label: "Refresh", run: () => refresh().then(focusOpen) },
      });
  }
  function tell(action: Decision, target: ReviewProposal, receipt: { proposal: { revertable: boolean } }) {
    const warnings = action === "accept" ? acceptWarnings([receipt]) : [];
    const back =
      action === "reject"
        ? ("reopen" as const)
        : action === "accept" && receipt.proposal.revertable
          ? ("revert" as const)
          : null;
    last = back && { action: back, target };
    showToast({
      kind: warnings.length ? "warning" : "success",
      key: "decision",
      title: `${title(target)} ${decided[action]}`,
      detail: warnings.join(" "),
      ...(back ? { action: { label: back === "revert" ? "Revert" : "Undo", run: takeBack } } : {}),
    });
  }
  /** Undo puts a rejected change back in the queue. Revert gives the asset its previous version; the change stays decided. */
  async function takeBack() {
    if (!last || busy) return;
    const { action, target } = last;
    last = null;
    busy = true;
    try {
      await apiPost(`/proposals/${encodeURIComponent(target.id)}/${action}`, {});
      showToast({
        key: "decision",
        title: `${title(target)} ${decided[action]}`,
        ...(action === "revert"
          ? { detail: "The asset has its previous version again. The change stays in Recent decisions." }
          : {}),
      });
      void refreshPending();
      if (destroyed) return;
      await load();
      if (action === "reopen" && !recent) await show(target.id, true);
      else if (openId === target.id) await open(target.id);
    } catch (error) {
      showToast({
        kind: "error",
        key: "decision",
        title: `${title(target)} is still ${action === "reopen" ? "rejected" : "accepted"}`,
        detail: explain(error).message,
      });
    } finally {
      busy = false;
    }
    // The toast that held the button is gone.
    if (!destroyed) await focusOpen();
  }

  async function step(direction: number) {
    const ids = (queue?.proposals ?? []).map((p) => p.id);
    const at = ids.indexOf(openId);
    const next = ids[at < 0 ? (direction > 0 ? 0 : ids.length - 1) : (at + direction + ids.length) % ids.length];
    if (!next || next === openId) return;
    await show(next);
    await focusOpen();
  }
  /** The next or previous edit inside the open change. */
  function stepEdit(direction: number) {
    const lines = [...(scroller?.querySelectorAll<HTMLElement>(".sbs-pane:first-child .drow, .dcol .drow") ?? [])];
    const edits = lines.filter(
      (line) => line.matches(".add,.del") && !line.previousElementSibling?.matches(".add,.del"),
    );
    const at = edits.indexOf(document.activeElement as HTMLElement);
    const next =
      edits[at < 0 ? (direction > 0 ? 0 : edits.length - 1) : (at + direction + edits.length) % edits.length];
    if (!next) return;
    next.tabIndex = -1;
    next.focus();
  }
  const keys: [key: string, does: string, run: () => unknown][] = [
    ["a", "Accept", () => (batch || current?.status === "pending") && begin("accept", batch)],
    ["r", "Reject", () => (batch || current?.status === "pending") && begin("reject", batch)],
    ["u", "Undo the last rejection, or revert the last accept", undo],
    ["j", "Next change", () => step(1)],
    ["k", "Previous change", () => step(-1)],
    ["]", "Next edit in the change", () => stepEdit(1)],
    ["[", "Previous edit in the change", () => stepEdit(-1)],
    ["x", "Select the change", () => row && !recent && (selected = toggleSelection(selected, openId, 200))],
  ];
  function undo() {
    if (last) return takeBack();
    if (current?.status === "accepted" && current.revertable) begin("revert");
    else if (current?.status === "rejected") begin("reopen");
  }
  function keydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    // Enter held down is one press: it must not press what takes the button's place.
    if (event.repeat && event.key === "Enter" && region?.contains(target) && target.closest("button"))
      event.preventDefault();
    if (!shortcuts || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (target.closest('textarea, select, input:not([type="checkbox"]), [contenteditable="true"]')) return;
    if (!region?.contains(target)) return;
    const key = event.key.toLowerCase();
    if (asking) {
      // Accept, then once more to confirm, without leaving the key.
      if (key === "a" && asking.action === "accept") {
        event.preventDefault();
        region?.querySelector<HTMLFormElement>("dialog[open] form")?.requestSubmit();
      }
      return;
    }
    const pressed = keys.find(([name]) => name === key);
    if (!pressed || busy) return;
    event.preventDefault();
    void pressed[2]();
  }
</script>

<svelte:window onkeydown={keydown} />

{#snippet hint(key: string)}{#if shortcuts && !phone.current}<kbd aria-hidden="true">{key}</kbd>{/if}{/snippet}
{#snippet decisions()}
  {#if current?.status === "pending"}<button
      type="button"
      class="btn-delete"
      aria-keyshortcuts={shortcuts ? "r" : undefined}
      aria-disabled={busy || !detail}
      onclick={() => begin("reject")}>Reject change{@render hint("R")}</button
    ><button
      type="button"
      aria-keyshortcuts={shortcuts ? "a" : undefined}
      aria-disabled={busy || !detail || arriving || stale}
      aria-describedby={stale ? "out-of-date" : undefined}
      aria-busy={busy}
      onclick={(event) => event.detail < 2 && begin("accept")}>Accept change{@render hint("A")}</button
    >{:else if current?.status === "rejected"}<button
      type="button"
      class="btn-secondary"
      aria-disabled={busy || !detail}
      onclick={() => begin("reopen")}>Reopen change</button
    >{:else if current?.status === "accepted" && current.revertable}<button
      type="button"
      class="btn-secondary"
      aria-disabled={busy || !detail}
      onclick={() => begin("revert")}>Revert change</button
    >{/if}
{/snippet}
{#snippet filters()}
  {#if source || sources.length > 1}<label class="filter"
      >Source<select value={source} onchange={(event) => filter("source", event.currentTarget.value)}
        ><option value="">All</option>{#each sources as [name, count] (name)}<option value={name}
            >{recent && name === "propose"
              ? "Suggested by an agent, or archived by hand"
              : changeSource({ source: name })}
            ({count})</option
          >{/each}</select
      ></label
    >{/if}
  {#if age || (!recent && bands.length > 1)}<label class="filter"
      >Waiting<select value={age} onchange={(event) => filter("age", event.currentTarget.value)}
        ><option value="">Any time</option>{#each bands as [band, label] (band)}<option value={band}>{label}</option
          >{/each}</select
      ></label
    >{/if}
{/snippet}
{#snippet notDecided()}
  {#if failure}<ErrorBlock
      title={`The change was not ${failure.action === "reopen" ? "reopened" : decided[failure.action]}`}
      error={failure.error}
    />{/if}
{/snippet}

<div class="review-page" bind:this={region}>
  {#if !alone}<PageHeader
      {...sectionHead("review", recent ? "/review?status=recent" : "")}
      crumbs={analytics ? [{ label: "Insights", href: appHref(analytics) }] : []}
    >
      {#snippet actions()}
        {#if !phone.current}{@render filters()}{/if}
        {#if filtered}<a href={appHref(`/review?status=${recent ? "recent" : "pending"}`)}>Clear filters</a>{/if}
        <button type="button" class="btn-quiet" aria-disabled={busy || loading} onclick={refresh}
          ><Icon name="refresh" /> Refresh</button
        ><span class="sr-only" role="status">{refreshed}</span>
      {/snippet}
    </PageHeader>
    {#if phone.current}<div class="filters">{@render filters()}</div>{/if}{/if}
  {#if report}<Notice tone="warn">
      <h2 class="report" tabindex="-1" data-report>
        {report.done.length} of {report.done.length + report.failed.length}
        {decided[report.action]}. {plural(report.failed.length, "change was", "changes were")} left out and
        {report.failed.length === 1 ? "stays" : "stay"} selected.
      </h2>
      <ul>
        {#each report.failed as one (one.id)}<li>
            <a href={appHref(proposalHref(one.id, query))}>{report.titles.get(one.id)}</a>:
            {explain(new ApiError(one.error, one.code)).message}
          </li>{/each}
        {#each report.warnings as warning (warning)}<li>{warning}</li>{/each}
      </ul>
      <div class="btn-row">
        <button
          type="button"
          class="btn-secondary"
          onclick={() => {
            report = null;
            void focusOpen();
          }}>Dismiss</button
        >
      </div>
    </Notice>{/if}
  {#if queueError}<ErrorBlock title="The list could not load" error={queueError} retry={load} />{/if}
  {#if !openId && !queue}
    {#if !queueError}<Loading label="Loading suggested changes…" rows={8} />{/if}
  {:else if !openId && queue && queueState(queue) === "finished"}<Empty
      text={filtered
        ? `No ${recent ? "decision" : "suggested change"} matches these filters.`
        : recent
          ? "Nothing has been decided yet."
          : "Nothing to review."}
    />
  {:else if !openId && queue && queueState(queue) === "refill"}<Empty text="The next changes did not load."
      ><button type="button" class="btn-secondary" onclick={refresh}>Try again</button></Empty
    >
  {:else}
    <div class="review-workspace">
      {#if !alone}<div class="review-side">
          {#if queue}<ReviewList
              {queue}
              {openId}
              {query}
              {busy}
              bind:selected
              ondecide={(action) => begin(action, true)}
            />
            {#if !phone.current}<details class="shortcuts">
                <summary>Keyboard shortcuts</summary>
                <label class="check-label"><input type="checkbox" bind:checked={shortcuts} />Use single keys</label>
                <dl class="keys">
                  {#each keys as [key, does] (key)}<dt><kbd>{key.toUpperCase()}</kbd></dt>
                    <dd>{does}</dd>{/each}
                </dl>
              </details>{/if}{/if}
        </div>{/if}
      {#if openId}<section class="review-pane" aria-label="Selected change">
          <ReviewDetail
            proposal={current}
            {detail}
            error={detailError}
            retry={() => open(openId)}
            {noop}
            {query}
            {alone}
            actions={phone.current || batch ? undefined : decisions}
            failure={notDecided}
            bind:layout={() => layout, setLayout}
            bind:heading
            bind:scroller
          />
          {#if phone.current && current && (current.status === "pending" || current.status === "rejected" || current.revertable)}<div
              class="decision-bar"
              data-bottom-bar
            >
              {@render decisions()}
            </div>{/if}
        </section>{/if}
    </div>{/if}
  <ReviewDecision
    action={asking?.action ?? null}
    targets={asking?.targets ?? []}
    bind:choice
    bind:details
    onconfirm={confirm}
    oncancel={() => (asking = null)}
  />
</div>

<style>
  .filter {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-inline-end: var(--space-2);
    color: var(--muted);
  }
  .filters {
    margin-block-end: var(--space-3);
    display: grid;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-flow: column;
    gap: var(--space-3);
  }
  .filter select {
    max-inline-size: 14rem;
  }
  .filters .filter {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-1);
    margin: 0;
  }
  .report {
    font-size: var(--text-s);
    margin: 0;
  }
  .shortcuts {
    padding-block: var(--space-3);
  }
  .keys {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    align-items: center;
    gap: var(--space-1) var(--space-3);
    margin: var(--space-2) 0 0;
  }
  .keys dd {
    margin: 0;
  }
  .review-pane {
    min-inline-size: 0;
    margin: 0;
  }
  /* The window holds the list and the change, and each scrolls by itself. A scroller clips what is outside its padding, so
     each keeps room at its edges for a focus ring. */
  @media (width >= 48rem) {
    .review-page {
      display: flex;
      flex: 1;
      flex-direction: column;
      min-block-size: 0;
    }
    .review-workspace {
      display: grid;
      flex: 1;
      min-block-size: 0;
    }
    .review-side,
    .review-pane {
      display: flex;
      flex-direction: column;
      min-block-size: 0;
    }
    .review-side > :global(.review-list) {
      flex: 1;
      min-block-size: 0;
      overflow-y: auto;
    }
    .review-pane > :global(.review-scroll) {
      flex: 1;
      min-block-size: 0;
      margin-inline: calc(-1 * var(--space-1));
      padding: 0 var(--space-1) var(--space-5);
      overflow-y: auto;
    }
  }
  /* What a decision came to is never said over the next change's buttons or its text: on a phone it is over the
     navigation, and beside the queue it is at the foot of the queue. */
  @media (width < 48rem) {
    :global(body:has(.review-page) .toasts) {
      inset-block: calc(var(--space-1) + env(safe-area-inset-top)) auto;
      margin: 0;
    }
  }
  @media (width >= 64rem) {
    :global(body:has(.review-page) .toasts) {
      inset-inline: calc(var(--sidebar) + var(--space-4)) auto;
      inline-size: 20rem;
    }
  }
  /* However long the title is, the decision keeps its place. */
  @media (width >= 48rem) {
    .review-pane :global(.page-header .title) {
      flex-wrap: nowrap;
      align-items: start;
    }
    .review-pane :global(.page-header .actions) {
      flex: none;
    }
  }
  @media (width >= 64rem) {
    /* Both reach the bar, as in every list that stands beside its open item. */
    .review-workspace {
      grid-template-columns: 20rem minmax(0, 1fr);
      gap: var(--space-5);
      margin-block-start: calc(-1 * var(--space-5));
    }
    .review-side {
      padding-block-start: var(--space-2);
    }
    .review-pane {
      padding-block-start: var(--space-5);
      padding-inline-start: var(--space-6);
      border-inline-start: 1px solid var(--border);
    }
  }
  .decision-bar {
    position: sticky;
    inset-block-end: var(--bottom-inset);
    z-index: 2;
    display: flex;
    gap: var(--space-2);
    margin-inline: calc(-1 * var(--page-inset));
    padding: var(--space-3) var(--page-inset);
    border-block-start: 1px solid var(--border);
    background: var(--bg);
  }
  .decision-bar > :global(button) {
    flex: 1;
  }
</style>
