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
  import { navigating, page } from "$app/state";
  import { onDestroy, tick, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import { ApiError, apiPost, appHref, title, toggleSelection } from "./client";
  import { ahead, type Answer, ask, forget } from "./answers.svelte";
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
    isDecided,
    LIST_FILTERS,
    nextAfterDecision,
    proposalHref,
    proposalPath,
    queueState,
    record,
    rejectionReason,
    withoutDecided,
    type BatchOutcome,
    type Decision,
    type ReviewProposal,
  } from "./review-model";
  import { sectionHead } from "./page-title";
  import { showToast } from "./state/toasts.svelte";
  import type { ProposalDetail, ProposalQueue } from "./types";
  import Empty from "./ui/Empty.svelte";
  import ErrorBlock from "./ui/ErrorBlock.svelte";
  import Notice from "./ui/Notice.svelte";
  import PageHeader from "./ui/PageHeader.svelte";
  import Unread from "./ui/Unread.svelte";

  let {
    id,
    query,
    queue,
    pending,
    detail: named,
  }: {
    id: string;
    query: URLSearchParams;
    /** The list the address asks for. */
    queue: Answer<ProposalQueue>;
    /** What waits, whatever the list is narrowed to: the sidebar and Home show it. */
    pending: Answer<ProposalQueue>;
    /** The change the address names. */
    detail?: Answer<ProposalDetail>;
  } = $props();

  // Below these widths the list and the change take turns, and on a phone the decision is a bar under the thumb.
  const stacked = new MediaQuery("width < 64rem");
  const phone = new MediaQuery("width < 48rem");

  const recent = $derived(query.get("status") === "recent");
  const source = $derived(query.get("source") ?? "");
  const age = $derived(query.get("age") ?? "");
  const filtered = $derived(LIST_FILTERS.some((key) => query.get(key)));
  /** Which list this is: what was picked in it, and what a batch in it came to, belong to it alone. */
  const listed = $derived(["status", ...LIST_FILTERS].map((key) => query.get(key) ?? "").join("/"));
  const list = $derived(queue.current);
  const rows = $derived(list?.proposals ?? []);

  let picked = $derived.by((): string[] => (void listed, []));
  /** Without the changes that have left the list since. */
  const selected = $derived(picked.filter((one) => rows.some((p) => p.id === one)));
  let busy = $state(false);
  let refreshing = $state(false);
  /** The change that is open where the address names none. */
  let chosen = $state("");
  /** With room for both, a change is open beside the list. */
  const openId = $derived(id || (stacked.current ? "" : chosen));
  /**
   * A decision opened this change, less than half a second ago. The second click or tap of a pair belongs to the change
   * that was here before, so it accepts nothing. A slower pair is told by its click count.
   */
  let arriving = $derived.by(() => (void openId, untrack(() => busy)));
  /** The decision a dialog asks about, for the open change or for the selected ones. */
  let asking = $derived.by(
    (): { action: Decision; targets: ReviewProposal[]; many: boolean } | null => (void openId, null),
  );
  // The reason, and what went wrong, belong to the open change.
  let choice = $derived.by(() => (void openId, ""));
  let details = $derived.by(() => (void openId, ""));
  let failure = $derived.by((): { action: Decision; error: unknown } | null => (void openId, null));
  /** What a batch could not decide; it stays until it is dismissed. */
  let report = $derived.by(
    (): (BatchOutcome & { action: Decision; titles: Map<string, string>; warnings: string[] }) | null => (
      void listed,
      null
    ),
  );
  let refreshed = $state("");
  /** The last decision that can be taken back, for the key that does what the toast's button does. */
  let last: { action: Decision; target: ReviewProposal; lists: Answer<ProposalQueue>[] } | null = null;

  let region = $state<HTMLElement>();
  let heading = $state<HTMLElement>();
  let scroller = $state<HTMLElement>();
  let shortcutList = $state<HTMLDialogElement>();
  let destroyed = false;

  // The first of the list is open, and stays while the list holds it: the one after it takes its place. What a dialog
  // asks about, or a decision is being made of, stays until that is done.
  let seen: string[] = [];
  let seenIn = "";
  $effect.pre(() => {
    if (!list || asking || busy) return;
    const ids = rows.map((p) => p.id);
    if (seenIn !== listed) seen = [];
    const open = seenIn === listed ? untrack(() => chosen) : "";
    if (!open || !ids.includes(open)) chosen = nextAfterDecision(seen, [open], open, ids);
    seen = ids;
    seenIn = listed;
  });
  /** Its answer. It is read again whenever the page is, which makes `page.data` anew. */
  let first = $state.raw<Answer<ProposalDetail>>();
  $effect.pre(() => {
    void page.data;
    const path = !id && openId ? proposalPath(openId) : undefined;
    first = path && untrack(() => ask(path));
  });
  const opened = $derived(id ? named : first);
  const detail = $derived(opened?.current ?? null);

  const alone = $derived(stacked.current && !!openId);
  const row = $derived(rows.find((p) => p.id === openId));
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
  const sources = $derived(Object.entries(list?.bySource ?? {}).filter(([name, count]) => count || name === source));
  const bands = $derived(
    Object.entries(ageBands).filter(
      ([band]) => band === age || list?.backlog.some((one) => one[band as keyof typeof ageBands]),
    ),
  );
  const analytics = $derived(activityReturn(query.get("returnTo")));

  $effect(() => {
    if (!arriving || !detail) return;
    const arrived = setTimeout(() => (arriving = false), 500);
    return () => clearTimeout(arrived);
  });
  // An address that names a change opens the tab the change is in, with its row marked. What was kept of it does not say
  // which: it may have been decided since.
  const elsewhere = $derived(!!detail && !opened?.loading && !opened?.error && isDecided(detail) !== recent);
  $effect(() => {
    if (id && elsewhere && !busy && !asking) void navigate(inTab(id, !recent), true);
  });
  // Moving to a neighbour, or on to it after a decision, does not wait for it.
  $effect(() => {
    const at = rows.findIndex((p) => p.id === openId);
    if (!detail || at < 0) return;
    for (const near of [rows[at + 1], rows[at - 1]]) if (near) untrack(() => ahead(proposalPath(near.id)));
  });
  // A link to a change, the row of the open one included, leads to its title and from there to its buttons; so do Back
  // and Forward. Back to the list leads to the row that was open.
  afterNavigate(({ type, from }) => {
    if (id) {
      if (type === "link" || type === "popstate") void focusOpen();
    } else if (from?.params?.id && stacked.current) void focusRow(from.params.id);
  });
  onDestroy(() => (destroyed = true));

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
    refreshing = true;
    const lists = heldLists();
    await Promise.all([...lists, opened].map((answer) => answer?.refresh()));
    refreshing = false;
    if (!lists[0]?.error) refreshed = "Updated just now";
  }
  function filter(key: string, value: string) {
    const params = new URLSearchParams(query);
    if (value) params.set(key, value);
    else params.delete(key);
    void navigate(proposalHref("", params));
  }
  const show = (proposal: string, replace = false) => navigate(proposalHref(proposal, query), replace);
  /** The address of a change among those that wait, or among the decisions; no filter of the other tab holds there. */
  function inTab(proposal: string, isRecent: boolean) {
    const params = new URLSearchParams(query);
    for (const key of ["status", ...LIST_FILTERS]) params.delete(key);
    if (isRecent) params.set("status", "recent");
    return proposalHref(proposal, params);
  }
  /** The layout is in the address, so the next change opens in it too. */
  function setLayout(next: "inline" | "side") {
    const params = new URLSearchParams(query);
    if (next === "side") params.set("layout", next);
    else params.delete("layout");
    void navigate(proposalHref(id, params), true);
  }

  /** What the reviewer asked for: done at once where the toast can undo it, asked about first where it cannot. */
  function begin(action: Decision, many = false) {
    const targets = many ? rows.filter((p) => selected.includes(p.id)) : detail ? [detail.proposal] : [];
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
  /** The lists a decision changes, held before it: it can end after the page was left. */
  const heldLists = () => [...new Set([queue, pending])];
  /** The change is still the open one, so what follows its decision happens here. */
  const isOpen = (proposal: string) => !destroyed && openId === proposal && !navigating.to;
  /** Opens what follows a decision: in the address where that names the change, else beside the list. */
  async function goOn(next: string) {
    chosen = next;
    if (id) await show(next, true);
    await focusOpen();
  }
  async function decide(action: Decision, target: ReviewProposal) {
    const order = rows.map((p) => p.id);
    const [lists, answer, wasRecent] = [heldLists(), opened, recent];
    const payload = action === "reject" ? { reason: rejectionReason(choice, details) } : {};
    let receipt;
    try {
      receipt = await apiPost(`/proposals/${encodeURIComponent(target.id)}/${action}`, payload);
    } catch (error) {
      if (!isOpen(target.id)) return notDone(title(target), action, error);
      if (!(error instanceof ApiError && error.code === "PROPOSAL_STALE")) throw error;
      // The asset changed after this page read it. The page says so now, with what to do.
      asking = null;
      await answer?.refresh();
      if (!stale) throw error;
      scroller?.scrollTo({ top: 0 });
      await tick();
      region?.querySelector<HTMLElement>("[data-stale]")?.focus();
      return;
    }
    tell(action, target, receipt, lists);
    if (action !== "revert") forget(proposalPath(target.id));
    if (!wasRecent) leave(lists, [target.id]);
    void reread(lists);
    if (!isOpen(target.id)) return;
    settled();
    if (action === "reopen") {
      // It waits again, so the page moves to that tab with it.
      await navigate(inTab(target.id, false), true);
      await focusOpen();
    } else if (wasRecent) {
      await answer?.refresh();
      if (isOpen(target.id)) await focusOpen();
    } else await goOn(nextAfterDecision(order, [target.id], target.id, idsOf(lists[0])));
  }
  async function decideMany(action: "accept" | "reject", targets: ReviewProposal[]) {
    const ids = targets.map((p) => p.id);
    const order = rows.map((p) => p.id);
    const [lists, was, wasListed] = [heldLists(), openId, listed];
    const payload = action === "reject" ? { reason: rejectionReason(choice, details) } : {};
    const isHere = () => !destroyed && listed === wasListed && !navigating.to;
    let receipt;
    try {
      receipt = await apiPost(`/proposals/${action}`, { ids, ...payload });
    } catch (error) {
      if (!isHere()) return notDone(plural(ids.length, "change"), action, error);
      throw error;
    }
    const outcome = batchOutcome(ids, receipt);
    const warnings = action === "accept" ? acceptWarnings(receipt.results ?? []) : [];
    last = null;
    leave(lists, outcome.done);
    for (const one of outcome.done) forget(proposalPath(one));
    void reread(lists);
    const here = isHere();
    if (here) {
      settled();
      report = outcome.failed.length
        ? { ...outcome, action, warnings, titles: new Map(targets.map((p) => [p.id, title(p)])) }
        : null;
      picked = outcome.selected;
    }
    // What was left behind is said on the page, with the rest of the outcome.
    if (!here || !report)
      showToast({
        kind: warnings.length || outcome.failed.length ? "warning" : "success",
        key: "decision",
        title: outcome.failed.length
          ? `${outcome.done.length} of ${plural(ids.length, "change")} ${decided[action]}`
          : `${plural(ids.length, "change")} ${decided[action]}`,
        detail: warnings.join(" "),
        action: { label: "View", run: () => navigate("/review?status=recent") },
      });
    if (!here || openId !== was) return;
    if (outcome.done.includes(was)) await goOn(nextAfterDecision(order, outcome.done, was, idsOf(lists[0])));
    else await focusOpen();
    region?.querySelector<HTMLElement>("[data-report]")?.focus();
  }
  const idsOf = (answer: Answer<ProposalQueue> | undefined) => answer?.current?.proposals.map((p) => p.id) ?? [];
  /** Rows and counts change with the decision, before the lists that are read again confirm them. */
  function leave(lists: Answer<ProposalQueue>[], ids: string[]) {
    for (const answer of lists) if (answer.current) answer.current = withoutDecided(answer.current, ids);
  }
  /** Reads the lists again after a decision, which is saved whatever becomes of that. */
  async function reread(lists: Answer<ProposalQueue>[]) {
    await Promise.all(lists.map((answer) => answer.refresh()));
    if (lists.some((answer) => answer.error))
      showToast({
        kind: "warning",
        key: "queue-refresh",
        title: "The list did not refresh",
        detail: "The decision is saved. Counts may be out of date.",
        action: { label: "Refresh", run: () => reread(lists).then(() => (destroyed ? undefined : focusOpen())) },
      });
  }
  /** The decision is made: close what asked for it. */
  function settled() {
    asking = null;
    choice = "";
    details = "";
  }
  /** A decision akm refused after the person had moved on, so that no dialog is there to say it. */
  function notDone(what: string, action: Decision, error: unknown) {
    showToast({
      kind: "error",
      key: "decision",
      title: `${what} not ${action === "reopen" ? "reopened" : decided[action]}`,
      detail: explain(error).message,
    });
  }
  function tell(
    action: Decision,
    target: ReviewProposal,
    receipt: { proposal: { revertable: boolean } },
    lists: Answer<ProposalQueue>[],
  ) {
    const warnings = action === "accept" ? acceptWarnings([receipt]) : [];
    const back =
      action === "reject"
        ? ("reopen" as const)
        : action === "accept" && receipt.proposal.revertable
          ? ("revert" as const)
          : null;
    last = back && { action: back, target, lists };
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
    const { action, target, lists } = last;
    const was = destroyed ? "" : openId;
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
      if (was !== target.id) forget(proposalPath(target.id));
      void reread(lists);
      if (!isOpen(was)) return;
      if (was === target.id) await opened?.refresh();
      else if (action === "reopen" && !recent) await show(target.id, true);
      // The toast that held the button is gone.
      await focusOpen();
    } catch (error) {
      showToast({
        kind: "error",
        key: "decision",
        title: `${title(target)} is still ${action === "reopen" ? "rejected" : "accepted"}`,
        detail: explain(error).message,
      });
      if (isOpen(was)) await focusOpen();
    } finally {
      busy = false;
    }
  }

  async function step(direction: number) {
    const ids = rows.map((p) => p.id);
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
    ["x", "Select the change", () => row && !recent && (picked = toggleSelection(selected, openId, 200))],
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
    if (!region?.contains(target) || shortcutList?.open) return;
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
        {#if !phone.current}<button
            type="button"
            class="btn-quiet"
            aria-haspopup="dialog"
            onclick={() => shortcutList?.showModal()}><Icon name="keyboard" /> Shortcuts</button
          >{/if}
        <button type="button" class="btn-quiet" aria-disabled={busy || refreshing} onclick={refresh}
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
  {#if queue.error && (list || openId)}<ErrorBlock
      title="The list could not load"
      error={queue.error}
      retry={() => queue.refresh()}
    />{/if}
  {#if !openId && (!list || (queue.loading && queueState(list) === "refill"))}<Unread
      answer={queue}
      title="The list could not load"
      label="Loading suggested changes…"
      rows={8}
    />
  {:else if !openId && list && queueState(list) === "finished"}<Empty
      text={filtered
        ? `No ${recent ? "decision" : "suggested change"} matches these filters.`
        : recent
          ? "Nothing has been decided yet."
          : "Nothing to review."}
    />
  {:else if !openId && list && queueState(list) === "refill"}<Empty text="The next changes did not load."
      ><button type="button" class="btn-secondary" onclick={refresh}>Try again</button></Empty
    >
  {:else}
    <div class="review-workspace">
      {#if !alone}<div class="review-side">
          {#if list}<ReviewList
              queue={list}
              {openId}
              {query}
              {busy}
              bind:selected={() => selected, (next) => (picked = next)}
              ondecide={(action) => begin(action, true)}
            />{:else if !queue.error}<Unread
              answer={queue}
              title="The list could not load"
              label="Loading suggested changes…"
              rows={8}
            />{/if}
        </div>{/if}
      {#if openId && opened}<section class="review-pane" aria-label="Selected change">
          <ReviewDetail
            proposal={current}
            answer={opened}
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
  <dialog bind:this={shortcutList} aria-labelledby="shortcuts-title">
    <h2 id="shortcuts-title">Keyboard shortcuts</h2>
    <label class="check-label"><input type="checkbox" bind:checked={shortcuts} />Use single keys</label>
    <dl class="keys">
      {#each keys as [key, does] (key)}<dt><kbd>{key.toUpperCase()}</kbd></dt>
        <dd>{does}</dd>{/each}
    </dl>
    <div class="btn-row at-end">
      <button type="button" class="btn-secondary" onclick={() => shortcutList?.close()}>Close</button>
    </div>
  </dialog>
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
  .filters:empty {
    display: none;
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
  .keys {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    align-items: center;
    gap: var(--space-1) var(--space-3);
    margin: var(--space-3) 0 var(--space-5);
  }
  .keys dd {
    margin: 0;
  }
  .review-pane {
    min-inline-size: 0;
    margin: 0;
  }
  /* The window holds the list and the change, and each scrolls by itself. The change's scroller reaches the window's edge
     and has the page's margin inside it; a scroller clips what is outside its padding, so it keeps room for a focus ring. */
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
      margin: calc(-1 * var(--space-1)) calc(-1 * var(--page-inset)) 0 calc(-1 * var(--space-1));
      padding: var(--space-1) var(--page-inset) var(--space-7) var(--space-1);
      overflow-y: auto;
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
      grid-template-columns: clamp(20rem, 26vw, 27rem) minmax(0, 1fr);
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
