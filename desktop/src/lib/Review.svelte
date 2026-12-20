<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { navigate } from "./navigation";
  import { refreshPending, workspace } from "./state/workspace.svelte";
  import { showToast } from "./state/toasts.svelte";
  import { onDestroy, tick, untrack } from "svelte";
  import { api, apiPost, apiState, appHref, date, title, toggleSelection } from "./client";
  import Icon from "./Icon.svelte";
  import ReviewDetail from "./ReviewDetail.svelte";
  import ReviewFinished from "./ReviewFinished.svelte";
  import ReviewShelf from "./ReviewShelf.svelte";
  import {
    ageBands,
    activityReturn,
    batchCommitOutcome,
    batchOutcome,
    commitOutcome,
    conceptLocation,
    decisionVerb,
    nextAfterDecision,
    proposalHref,
    queueState,
    record,
    rejectionError,
    rejectionReason,
    settleDecision,
    text,
    withoutDecided,
    type BatchOutcome,
    type LastDecision,
    type ReviewProposal,
    type ReviewQueue,
  } from "./review-model";
  import type { ProposalDetail } from "./types";

  let { id = "", query = new URLSearchParams() }: { id?: string; query?: URLSearchParams } = $props();

  let status = $state("pending"),
    source = $state(""),
    age = $state(""),
    week = $state(""),
    outcome = $state(""),
    queue = $state<ReviewQueue | null>(null),
    detail = $state<ProposalDetail | null>(null),
    selected = $state<string[]>([]);
  let failure = $state(""),
    queueError = $state(""),
    detailError = $state(""),
    reasonError = $state(""),
    busy = $state(false),
    loading = $state(false),
    opening = $state(false),
    intent = $state(""),
    reason = $state(""),
    choice = $state(""),
    reviewed = $state(0),
    finished = $state(false),
    shortcutsEnabled = $state(false),
    last = $state<LastDecision | null>(null),
    report = $state<(BatchOutcome & { verb: string; total: number }) | null>(null);
  let desiredId = $state("");
  let queueGeneration = 0,
    detailGeneration = 0,
    previousRoute = "",
    queuedAction = "",
    focusNext = false,
    decisionTrigger: HTMLElement | null = null,
    decisionTriggerKey = "",
    afterFocus = "",
    focusQueue = false;
  let refreshNote = $state(""),
    refreshButton = $state<HTMLButtonElement>(),
    refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let region = $state<HTMLElement>(),
    scroller = $state<HTMLElement>(),
    shelf = $state<HTMLElement>(),
    detailHeading = $state<HTMLHeadingElement>(),
    finishedHeading = $state<HTMLHeadingElement>();

  const current = $derived(detail?.proposal);
  const analyticsReturn = $derived(activityReturn(query.get("returnTo")));
  const filtered = $derived(!!(source || age || week || outcome));
  // Nothing pending matches: after the last decision, and also when the page is opened with an empty queue.
  const showFinished = $derived(
    !desiredId && status === "pending" && (finished || (!!queue && queueState(queue) === "finished")),
  );
  const noop = $derived(
    !!(
      current?.status === "pending" &&
      detail?.diff &&
      !detail.diff.redacted &&
      !detail.diff.truncated &&
      typeof detail.diff.before === "string" &&
      detail.diff.before === detail.diff.after
    ),
  );

  $effect(() => {
    const proposal = id,
      params = String(query);
    untrack(() => syncRoute(proposal, params));
  });
  // A control focused just above the sticky shelf scrolls clear of it. (Toasts find the shelf by its data-bottom-bar.)
  $effect(() => {
    const element = shelf;
    if (!element) return;
    const root = document.documentElement;
    const update = () => {
      root.style.scrollPaddingBottom = `${element.offsetHeight + 8}px`;
    };
    const observer = new ResizeObserver(update);
    addEventListener("resize", update);
    update();
    observer.observe(element);
    return () => {
      observer.disconnect();
      removeEventListener("resize", update);
      root.style.removeProperty("scroll-padding-bottom");
    };
  });
  // The queue list follows the current proposal: after auto-advance the new row is brought into view.
  $effect(() => {
    const id = desiredId;
    if (id && queue) untrack(() => void revealCurrentRow());
  });
  onDestroy(() => {
    clearTimeout(refreshTimer);
    ++queueGeneration;
    ++detailGeneration;
  });

  function syncRoute(proposal: string, params: string) {
    const key = `${proposal}?${params}`;
    if (previousRoute === key) return;
    previousRoute = key;
    const nextStatus = query.get("status") === "recent" ? "recent" : "pending";
    const nextSource = query.get("source") ?? "",
      nextAge = query.get("age") ?? "";
    const nextWeek = query.get("week") ?? "",
      nextOutcome = query.get("class") ?? "";
    const changed =
      nextStatus !== status || nextSource !== source || nextAge !== age || nextWeek !== week || nextOutcome !== outcome;
    status = nextStatus;
    source = nextSource;
    age = nextAge;
    week = nextWeek;
    outcome = nextOutcome;
    if (changed || !queue) {
      if (changed) {
        queue = null;
        if (finished) focusQueue = true;
        finished = false;
      }
      selected = [];
      void load();
    }
    if (proposal !== desiredId) {
      const previousId = desiredId;
      desiredId = proposal;
      intent = "";
      failure = "";
      reasonError = "";
      reason = "";
      choice = "";
      if (proposal) {
        finished = false;
        void open(proposal);
      } else {
        ++detailGeneration;
        detail = null;
        detailError = "";
        opening = false;
      }
      if (!proposal && previousId && !changed && !finished) void restoreQueueFocus(previousId);
    }
  }
  async function fetchQueue(): Promise<ReviewQueue> {
    return apiState("/proposals", { status, source, age, week, class: outcome, limit: "200" });
  }
  async function load() {
    const generation = ++queueGeneration;
    queueError = "";
    loading = true;
    try {
      const next = await fetchQueue();
      if (generation === queueGeneration) {
        queue = next;
        if (focusQueue) {
          focusQueue = false;
          await tick();
          (region?.querySelector<HTMLElement>(".review-item") ?? region?.querySelector<HTMLElement>("h1"))?.focus();
        }
      }
    } catch (e) {
      if (generation === queueGeneration) queueError = (e as Error).message;
    } finally {
      if (generation === queueGeneration) loading = false;
    }
  }
  async function open(proposal: string) {
    const generation = ++detailGeneration;
    detailError = "";
    detail = null;
    opening = true;
    try {
      const next = await api(`/proposals/${encodeURIComponent(proposal)}`);
      if (generation === detailGeneration) {
        detail = next;
        if (queuedAction) {
          const action = queuedAction;
          queuedAction = "";
          void begin(action);
        }
      }
    } catch (e) {
      if (generation === detailGeneration) detailError = (e as Error).message;
    } finally {
      if (generation === detailGeneration) {
        opening = false;
        await tick();
        if (generation === detailGeneration) {
          if (focusNext) {
            focusNext = false;
            if (scroller) scroller.scrollTop = 0;
            detailHeading?.focus({ preventScroll: true });
          } else if (!intent && matchMedia("(max-width: 850px), (max-height: 700px)").matches) {
            // The queue the proposal was opened from is hidden at these sizes, so focus goes to the proposal.
            // The heading is already near the top: focus it where it is. Scroll only when it is out of sight.
            detailHeading?.focus({ preventScroll: true });
            const box = detailHeading?.getBoundingClientRect();
            const top = document.querySelector(".desktop-topbar")?.getBoundingClientRect().bottom ?? 0;
            if (box && (box.top < top || box.bottom > innerHeight)) detailHeading?.scrollIntoView({ block: "start" });
          }
        }
      }
    }
  }
  async function revealCurrentRow() {
    await tick();
    const list = region?.querySelector<HTMLElement>(".review-list");
    const row = list?.querySelector<HTMLElement>(".review-row.active");
    if (!list || !row || !list.offsetParent) return;
    const above = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const below = row.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
    if (above < 0) list.scrollTop += above - 8;
    else if (below > 0) list.scrollTop += below + 8;
  }
  async function restoreQueueFocus(previousId: string) {
    await tick();
    [...(region?.querySelectorAll<HTMLAnchorElement>(".review-item") ?? [])]
      .find((link) => link.dataset.id === previousId)
      ?.focus();
  }
  function select(next: string, replace = false) {
    void navigate(proposalHref(next, query), replace);
  }
  function queueDate(value: unknown) {
    const parsed = new Date(String(value ?? ""));
    return Number.isNaN(parsed.valueOf())
      ? "Date unavailable"
      : parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  /** Undo… and Reopen… open the decided proposal with its confirmation ready, wherever the reviewer is. */
  function openDecided(proposal: string, action: "revert" | "reopen") {
    if (desiredId === proposal) void begin(action);
    else {
      queuedAction = action;
      select(proposal);
    }
  }
  function filter(key: string, value: string) {
    const params = new URLSearchParams(query);
    params.delete("id");
    if (value) params.set(key, value);
    else params.delete(key);
    void navigate(proposalHref("", params));
  }
  async function begin(action: string) {
    const active = document.activeElement;
    decisionTrigger = active instanceof HTMLElement && active !== document.body ? active : null;
    decisionTriggerKey = action;
    intent = action;
    failure = "";
    reasonError = "";
    report = null;
    if (noop && action === "reject") {
      choice = "Other";
      reason = "No-op: the proposed content matches the current asset.";
    }
    await tick();
    region
      ?.querySelector<HTMLElement>(action.includes("reject") ? '[name="reject-choice"]' : "[data-confirm]")
      ?.focus({ preventScroll: true });
    if (action === "reject") showChange();
  }
  /** The reject form takes room from the pane: put the change at its top, so the diff stays readable beside the form. */
  function showChange() {
    const change = region?.querySelector<HTMLElement>(".review-scroll .change");
    if (!change) return;
    if (matchMedia("(max-width:850px)").matches) change.scrollIntoView({ block: "start" });
    else if (scroller) scroller.scrollTop += change.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }
  async function cancel() {
    intent = "";
    failure = "";
    reasonError = "";
    await tick();
    if (decisionTrigger?.isConnected) decisionTrigger.focus();
    else
      (
        region?.querySelector<HTMLElement>(`[data-decision="${decisionTriggerKey}"]`) ??
        region?.querySelector<HTMLElement>("[data-primary-decision]")
      )?.focus();
  }
  async function decide() {
    if (!intent || busy) return;
    if (intent.includes("reject")) {
      reasonError = rejectionError(choice, reason);
      if (reasonError) return;
    }
    reasonError = "";
    const action = intent;
    const batch = action === "batch-accept" || action === "batch-reject";
    if ((!batch && !current) || (batch && !selected.length)) return;
    busy = true;
    failure = "";
    report = null;
    afterFocus = "";
    try {
      if (batch) await decideBatch(action === "batch-accept" ? "accept" : "reject");
      else if (action === "accept" || action === "reject" || action === "reopen" || action === "revert")
        await decideOne(action, current!);
    } finally {
      busy = false;
    }
    // Controls are disabled while busy, so focus is placed once they are enabled again.
    await tick();
    if (afterFocus === "confirm") region?.querySelector<HTMLElement>("[data-confirm]")?.focus();
    else if (afterFocus === "primary")
      (region?.querySelector<HTMLElement>("[data-primary-decision]") ?? detailHeading)?.focus({ preventScroll: true });
    else if (afterFocus === "report") region?.querySelector<HTMLElement>("[data-report]")?.focus();
    afterFocus = "";
  }
  async function decideOne(action: "accept" | "reject" | "reopen" | "revert", target: ReviewProposal) {
    const label = title(target);
    const advance = status === "pending" && (action === "accept" || action === "reject");
    const order = (queue?.proposals ?? []).map((p) => p.id);
    const payload = action === "reject" ? { reason: rejectionReason(choice, reason) } : {};
    const result = await settleDecision(
      () => apiPost(`/proposals/${encodeURIComponent(target.id)}/${action}`, payload),
      async (receipt) => {
        const revertable = !!record(receipt.proposal).revertable;
        intent = "";
        reason = "";
        choice = "";
        last = {
          action,
          id: target.id,
          ref: target.ref,
          title: label,
          revertable,
          ...(action === "accept" ? { commit: commitOutcome("commit" in receipt ? receipt.commit : undefined) } : {}),
        };
        if (action === "accept" && "warnings" in receipt && receipt.warnings?.length)
          showToast({
            kind: "warning",
            title: `Accepted “${label}” with warnings`,
            detail: receipt.warnings.join(" "),
          });
        if (advance) {
          reviewed++;
          if (queue) queue = withoutDecided(queue, [target.id]);
          if (workspace.pendingCount !== null) workspace.pendingCount = Math.max(0, workspace.pendingCount - 1);
        }
        queue = await fetchQueue();
      },
    );
    if (result.status === "failed") {
      failure = result.error;
      afterFocus = "confirm";
      return;
    }
    if (result.refreshError)
      showToast({
        kind: "warning",
        key: "queue-refresh",
        title: "Decision recorded; the queue did not refresh.",
        detail: `${result.refreshError}. Counts may be out of date.`,
        action: { label: "Refresh queue", run: refreshFromToast },
      });
    void refreshPending();
    if (advance) await advanceFrom(order, target.id);
    else {
      await open(target.id);
      afterFocus = "primary";
    }
  }
  /** Open the next remaining proposal in the queue's order, or show that the queue is finished. */
  async function advanceFrom(order: string[], decided: string) {
    const state = queue ? queueState(queue) : "refill";
    const next = queue
      ? nextAfterDecision(
          order,
          [decided],
          decided,
          queue.proposals.map((p) => p.id),
        )
      : "";
    focusNext = true;
    if (state === "finished") {
      finished = true;
      await navigate(proposalHref("", query), true);
      await tick();
      finishedHeading?.focus({ preventScroll: true });
    } else if (next) await navigate(proposalHref(next, query), true);
    else await navigate(proposalHref("", query), true);
  }
  async function decideBatch(action: "accept" | "reject") {
    const ids = [...selected];
    const payload = action === "reject" ? { reason: rejectionReason(choice, reason) } : {};
    let outcomeOf: BatchOutcome | undefined;
    let commitSaid = "";
    let warnings: string[] = [];
    const result = await settleDecision(
      () => apiPost(`/proposals/${action}`, { ids, ...payload }),
      async (receipt) => {
        const done = batchOutcome(ids, receipt);
        outcomeOf = done;
        if (action === "accept") {
          commitSaid = batchCommitOutcome(receipt);
          warnings = [
            ...new Set(
              receipt.results?.flatMap((entry) => (entry.ok && "warnings" in entry ? (entry.warnings ?? []) : [])),
            ),
          ];
        }
        intent = "";
        reason = "";
        choice = "";
        selected = done.selected;
        reviewed += done.done.length;
        if (queue) queue = withoutDecided(queue, done.done);
        queue = await fetchQueue();
      },
    );
    if (result.status === "failed") {
      failure = result.error;
      afterFocus = "confirm";
      return;
    }
    const done = outcomeOf!;
    const verb = action === "accept" ? "accepted" : "rejected";
    if (result.refreshError)
      showToast({
        kind: "warning",
        key: "queue-refresh",
        title: "Decision recorded; the queue did not refresh.",
        detail: `${result.refreshError}. Counts may be out of date.`,
        action: { label: "Refresh queue", run: refreshFromToast },
      });
    void refreshPending();
    if (done.failed.length) {
      report = { ...done, verb, total: ids.length };
      afterFocus = "report";
    }
    if (!done.failed.length || commitSaid || warnings.length)
      showToast({
        kind: warnings.length ? "warning" : "success",
        key: "decision",
        title: `${decisionVerb(action)} ${done.done.length} proposals`,
        detail: [commitSaid, ...warnings, "Details are in Recent decisions."].filter(Boolean).join(" "),
        action: { label: "View", run: () => navigate(proposalHref("", new URLSearchParams({ status: "recent" }))) },
      });
    if (desiredId && done.done.includes(desiredId)) await open(desiredId);
  }
  async function refresh() {
    failure = "";
    await load();
    if (desiredId) await open(desiredId);
  }
  /** The button disables itself while loading, which drops focus: say it worked, then give focus back. */
  async function refreshClicked() {
    refreshNote = "";
    await refresh();
    if (queueError) return;
    refreshNote = "Updated just now";
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => (refreshNote = ""), 4000);
    await tick();
    refreshButton?.focus({ preventScroll: true });
  }
  /** The toast's action closes the toast, so focus goes to the page rather than to nothing. */
  async function refreshFromToast() {
    await refresh();
    await tick();
    (
      detailHeading ??
      region?.querySelector<HTMLElement>(".review-item") ??
      region?.querySelector<HTMLElement>("h1")
    )?.focus({
      preventScroll: true,
    });
  }
  async function dismissReport() {
    report = null;
    await tick();
    (region?.querySelector<HTMLElement>("[data-primary-decision]") ?? detailHeading)?.focus({ preventScroll: true });
  }
  function go(direction: number) {
    const proposals = queue?.proposals ?? [],
      index = proposals.findIndex((p) => p.id === desiredId);
    const next =
      proposals[
        index < 0
          ? direction > 0
            ? 0
            : proposals.length - 1
          : (index + direction + proposals.length) % proposals.length
      ];
    if (next) select(next.id);
  }
  function keydown(event: KeyboardEvent) {
    if (region?.closest("[hidden]")) return;
    const target = event.target as HTMLElement;
    if (event.key === "Escape" && intent && !busy) {
      event.preventDefault();
      void cancel();
      return;
    }
    if (!shortcutsEnabled || event.repeat || !region?.contains(target)) return;
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.isComposing ||
      target?.closest('input,textarea,select,[contenteditable="true"]')
    )
      return;
    // A decision key pressed while the next proposal is still loading is ignored, never queued.
    if (busy || opening) return;
    switch (event.key.toLowerCase()) {
      case "j":
      case "n":
        event.preventDefault();
        go(1);
        break;
      case "k":
        event.preventDefault();
        go(-1);
        break;
      case "a":
        if (selected.length || current?.status === "pending") {
          event.preventDefault();
          const action = selected.length ? "batch-accept" : "accept";
          intent === action ? void decide() : void begin(action);
        }
        break;
      case "r":
        if (selected.length || current?.status === "pending") {
          event.preventDefault();
          void begin(selected.length ? "batch-reject" : "reject");
        }
        break;
      case "u":
        if (current?.status === "accepted" && current.revertable) {
          event.preventDefault();
          void begin("revert");
        }
        break;
      case "x":
        if (current?.status === "pending") {
          event.preventDefault();
          selected = toggleSelection(selected, current.id, 200);
        }
        break;
      case "[":
      case "]": {
        const all = [
          ...(region?.querySelectorAll<HTMLElement>(".sbs-pane:first-child .drow, .dcol.inline .drow") ?? []),
        ];
        const starts = all.filter(
          (row) => row.matches(".add,.del") && !row.previousElementSibling?.matches(".add,.del"),
        );
        if (!starts.length) break;
        event.preventDefault();
        const at = starts.indexOf(document.activeElement as HTMLElement),
          direction = event.key === "]" ? 1 : -1;
        const next =
          starts[at < 0 ? (direction > 0 ? 0 : starts.length - 1) : (at + direction + starts.length) % starts.length];
        next.tabIndex = -1;
        next.focus();
        break;
      }
    }
  }
</script>

<svelte:window onkeydown={keydown} />
<div class="review-page" data-detail={desiredId ? "" : undefined} bind:this={region}>
  <div class="review-top">
    <div class="page-heading">
      <div>
        <h1>Review</h1>
        {#if analyticsReturn}<a class="return-link" href={appHref(analyticsReturn)}
            ><Icon name="arrow-left" size={16} /> Back to {analyticsReturn.startsWith("/activity/improve")
              ? "improve impact"
              : "activity"}</a
          >{/if}
      </div>
    </div>
    <div class="review-filters">
      <nav class="tabs" aria-label="Proposal status" data-sveltekit-reset="false">
        <a
          class="tab"
          aria-current={status === "pending" ? "page" : undefined}
          href={appHref(proposalHref("", new URLSearchParams({ status: "pending" })))}>Pending</a
        ><a
          class="tab"
          aria-current={status === "recent" ? "page" : undefined}
          href={appHref(proposalHref("", new URLSearchParams({ status: "recent" })))}>Recent decisions</a
        >
      </nav>
      <label
        >Source<select value={source} onchange={(e) => filter("source", e.currentTarget.value)}
          ><option value="">All processes</option
          >{#each [...new Set([...Object.keys(queue?.bySource ?? {}), ...(source ? [source] : [])])] as s}<option
              value={s}>{s} ({queue?.bySource[s] ?? 0})</option
            >{/each}</select
        ></label
      >
      <label
        >Waiting age<select value={age} onchange={(e) => filter("age", e.currentTarget.value)}
          ><option value="">Any age</option>{#each Object.entries(ageBands) as [key, label]}<option value={key}
              >{label}</option
            >{/each}</select
        ></label
      >
    </div>
    <!-- Last in the row and last in the markup: the heading, the tabs and the filters are read before it. -->
    <div class="refresh">
      <span class="refresh-note muted small" role="status">{refreshNote}</span>
      <button class="btn-quiet" bind:this={refreshButton} onclick={refreshClicked} disabled={busy || loading}
        ><Icon name="refresh" size={16} /> Refresh queue</button
      >
    </div>
  </div>
  {#if source || age || week || outcome}<p class="muted small active-filters">
      Active filters: {[source, age ? ageBands[age as keyof typeof ageBands] : "", week, outcome]
        .filter(Boolean)
        .join(" · ")} · <a href={appHref(proposalHref("", new URLSearchParams({ status })))}>Clear filters</a>
    </p>{/if}
  {#if queueError}<div class="notice notice-fail" role="alert">
      Queue could not refresh: {queueError} <button class="btn-secondary" onclick={load}>Retry queue</button>
    </div>{/if}
  <div class="review review-workspace" data-detail={desiredId ? "" : undefined}>
    <section class="review-list proposal-list" aria-label="Proposals">
      {#if queue}<section class="queue-summary" aria-label="Queue summary">
          <p>
            <strong class="num">{queue.fullCount ?? queue.totalCount}</strong>
            {status === "pending"
              ? "waiting for review"
              : "recent decisions"}{#if source || age || week || outcome}<span class="muted">
                {" "}· {queue.totalCount} match the filters</span
              >{/if}
          </p>
        </section>{/if}

      {#if status === "pending" && queue?.proposals.length}<label class="select-all"
          ><input
            type="checkbox"
            checked={queue.proposals.every((p) => selected.includes(p.id))}
            disabled={busy}
            onchange={(e) => (selected = e.currentTarget.checked ? queue!.proposals.map((p) => p.id) : [])}
          />Select all shown</label
        >{/if}
      {#if loading && !queue}<p class="muted" role="status">Loading proposals…</p>{/if}
      <ul class="review-items" data-sveltekit-reset="false">
        {#each queue?.proposals ?? [] as p (p.id)}<li class="review-row" class:active={desiredId === p.id}>
            {#if status === "pending"}<input
                type="checkbox"
                aria-label={`Select ${p.ref}`}
                checked={selected.includes(p.id)}
                disabled={busy}
                onchange={() => (selected = toggleSelection(selected, p.id, 200))}
              />{/if}<a
              class="review-item"
              data-id={p.id}
              title={p.ref}
              aria-current={desiredId === p.id ? "true" : undefined}
              href={appHref(proposalHref(p.id, query))}
              ><strong>{title(p)}</strong><span class="queue-location">{conceptLocation(p.ref)}</span><span
                class="queue-meta"
                ><span>{p.isRetire ? "Retirement" : p.source}</span><time
                  title={date(status === "recent" ? (record(p.review).decidedAt ?? p.updatedAt) : p.waitingSince)}
                  >{queueDate(status === "recent" ? (record(p.review).decidedAt ?? p.updatedAt) : p.waitingSince)}</time
                ></span
              >{#if status === "recent"}<span class="small muted"
                  >{p.status}{record(p.review).reason ? ` · ${text(record(p.review).reason)}` : ""}</span
                >{/if}</a
            >
          </li>{/each}
      </ul>
      {#if queue && !queue.proposals.length && !showFinished}<div class="state">
          <h2>
            {source || age
              ? "No proposals match these filters"
              : status === "pending"
                ? "Nothing waiting for review"
                : "No recent decisions"}
          </h2>
          <p class="muted">
            {source || age
              ? "Clear a filter to inspect the rest of the queue."
              : "Decisions appear here after you accept or reject a proposal."}
          </p>
        </div>{/if}
      {#if queue && queue.totalCount > queue.proposals.length}<p class="muted small">
          Showing the first {queue.proposals.length} of {queue.totalCount}. Narrow by source or waiting age.
        </p>{/if}
      <p class="muted small">{reviewed} reviewed this session.</p>
      <div class="queue-utilities">
        {#if queue?.backlog?.length && status === "pending"}<details>
            <summary>By source and age</summary>
            <p class="muted small">Age counts from the last reopening.</p>
            <div class="table-wrap">
              <table>
                <thead
                  ><tr
                    ><th>Process</th>{#each Object.values(ageBands) as label}<th>{label}</th>{/each}</tr
                  ></thead
                ><tbody
                  >{#each queue.backlog as row}<tr
                      ><th>{row.source}</th>{#each Object.keys(ageBands) as band}<td
                          ><a href={appHref(proposalHref("", new URLSearchParams({ source: row.source, age: band })))}
                            >{row[band as keyof typeof row]}</a
                          ></td
                        >{/each}</tr
                    >{/each}</tbody
                >
              </table>
            </div>
          </details>{/if}
        <details class="shortcuts">
          <summary>Keyboard shortcuts</summary><label class="check-label"
            ><input type="checkbox" bind:checked={shortcutsEnabled} /> Enable single-key shortcuts for this window</label
          >
          <p class="muted small">
            <kbd>j</kbd>/<kbd>k</kbd> next/previous · <kbd>a</kbd> accept, <kbd>a</kbd> again to confirm · <kbd>r</kbd>
            reject ·
            <kbd>x</kbd> select · <kbd>u</kbd> revert confirmation · <kbd>[</kbd> <kbd>]</kbd> changed blocks ·
            <kbd>Esc</kbd>
            cancel. After accept or reject the next proposal opens. Accept and reject apply to the selection when items are
            selected. Shortcuts work inside Review when you are not typing.
          </p>
        </details>
      </div>
    </section>
    <section class="review-pane inspector" aria-label="Proposal detail">
      <div class="review-scroll" class:rejecting={intent === "reject"} bind:this={scroller}>
        {#if opening}<p role="status" class="muted">Loading proposal…</p>{:else if detailError}<div
            class="notice notice-fail"
            role="alert"
          >
            {detailError}<button class="btn-secondary" onclick={() => open(desiredId)}>Retry proposal</button>
          </div>{:else if detail && current}<ReviewDetail
            {detail}
            {noop}
            {query}
            bind:heading={detailHeading}
          />{:else if showFinished}<ReviewFinished
            {filtered}
            remaining={queue?.fullCount ?? 0}
            {reviewed}
            bind:heading={finishedHeading}
          />{:else}<div class="state welcome">
            <h2>Select a proposal</h2>
            <p>Inspect the source change and evidence before deciding.</p>
          </div>{/if}
      </div>
      {#if current || intent || selected.length || report}<ReviewShelf
          {current}
          {status}
          {intent}
          selectedCount={selected.length}
          {busy}
          {failure}
          {reasonError}
          bind:choice
          bind:reason
          {last}
          {report}
          {query}
          canNext={!!queue?.proposals.some((p) => p.id !== current?.id)}
          bind:el={shelf}
          begin={(action) => void begin(action)}
          cancel={() => void cancel()}
          decide={() => void decide()}
          clearSelection={() => (selected = [])}
          next={() => go(1)}
          openLast={(action) => last && openDecided(last.id, action)}
          {dismissReport}
        />{/if}
    </section>
  </div>
</div>

<style>
  .review-page {
    min-width: 0;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  /* One wrapping row in markup order: the heading, the tabs and filters, then Refresh at the end of the last line. */
  .review-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 var(--space-4);
    flex: none;
  }
  .refresh {
    position: relative;
    display: flex;
    align-items: center;
    margin-inline-start: auto;
    margin-bottom: var(--space-2);
  }
  /* Beside the button, out of the flow, so showing it never moves anything. */
  .refresh-note {
    position: absolute;
    inset-inline-end: calc(100% + var(--space-2));
    white-space: nowrap;
  }
  .page-heading,
  .review-filters {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    flex-wrap: wrap;
  }
  .page-heading {
    margin-bottom: var(--space-2);
    flex: 1 1 auto;
  }
  .page-heading h1 {
    margin: 0;
  }
  .review-filters {
    justify-content: flex-start;
    margin-bottom: var(--space-2);
    flex: 1 1 100%;
  }
  .review-filters .tabs {
    margin: 0;
  }
  .review-filters label {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-s);
  }
  .shortcuts {
    font-size: var(--text-s);
  }
  .shortcuts .check-label {
    display: flex;
    margin-block: var(--space-3);
  }
  .queue-utilities {
    margin-top: var(--space-5);
    font-size: var(--text-s);
  }
  .queue-utilities details {
    margin: var(--space-2) 0;
  }
  .queue-meta {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    color: var(--muted);
    font-size: var(--text-xs);
  }
  .queue-meta time {
    white-space: nowrap;
  }
  .queue-location {
    color: var(--muted);
    font-size: var(--text-xs);
    overflow-wrap: anywhere;
  }
  .review-workspace {
    display: grid;
    grid-template-columns: minmax(14rem, 24%) minmax(0, 1fr);
    gap: 0;
    align-items: stretch;
    flex: 1;
    min-height: 0;
    margin: 0;
    border-top: 1px solid var(--border);
  }
  .review-workspace > .review-list {
    display: block;
  }
  .return-link {
    display: inline-block;
    font-size: var(--text-s);
    margin-top: var(--space-2);
  }
  /* A scroller clips what is outside its padding box, so each has room at its edges for a focus ring (2px, 2px away). */
  .review-list {
    min-width: 0;
    margin: 0 0 0 calc(-1 * var(--space-1));
    padding: 1rem 1rem 1rem var(--space-1);
    overflow-y: auto;
  }
  .queue-summary {
    margin: 0 0 var(--space-4);
    font-size: var(--text-s);
  }
  .queue-summary p {
    margin: 0 0 var(--space-2);
  }
  .review-pane {
    min-width: 0;
    min-height: 0;
    margin: 0;
    padding: 0;
    border-left: 1px solid var(--border);
    display: flex;
    flex-direction: column;
  }
  .review-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-4) var(--space-5) var(--space-5);
  }
  /* While the reject form is open, the change can scroll to the pane's top even when it is short. */
  .review-scroll.rejecting :global(.change) {
    min-height: 100%;
  }
  .review-items {
    list-style: none;
    padding: 0;
    margin: var(--space-2) 0;
  }
  .review-row {
    display: flex;
    align-items: start;
    gap: var(--space-2);
    border-radius: var(--radius-small);
    margin-bottom: var(--space-1);
  }
  .review-row > input {
    margin-top: var(--space-4);
  }
  .review-item {
    display: grid;
    gap: var(--space-2);
    padding: 0.875rem var(--space-2);
    min-width: 0;
    width: 100%;
    color: inherit;
    text-decoration: none;
  }
  .review-item:hover,
  .review-row.active {
    background: var(--surface-2);
  }
  .review-item[aria-current] {
    box-shadow: inset 3px 0 var(--accent);
  }
  .review-item strong {
    font-size: var(--text-s);
  }
  .select-all {
    font-size: var(--text-s);
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }
  .table-wrap {
    overflow-x: auto;
  }
  .state {
    padding: var(--space-6) var(--space-4);
  }
  .welcome {
    border: 0;
    background: none;
    box-shadow: none;
    text-align: left;
    padding: var(--space-6) var(--space-2);
  }
  /* Wide: the heading, tabs, filters and Refresh share one row, so the proposal gets the height. */
  @media (min-width: 851px) {
    .review-top {
      gap: var(--space-2) var(--space-5);
      margin-bottom: var(--space-2);
    }
    .review-top > .page-heading,
    .review-top > .review-filters {
      display: contents;
    }
    .review-top .refresh {
      margin-bottom: 0;
    }
  }
  @media (max-width: 850px) {
    .refresh {
      flex-direction: column;
      align-items: flex-end;
    }
    .refresh-note {
      position: static;
    }
  }
  @media (max-width: 1050px) {
    .review-workspace {
      grid-template-columns: 14rem minmax(0, 1fr);
    }
    .review-scroll {
      padding: 1.25rem;
    }
  }
  @media (max-width: 850px) {
    .review-workspace {
      display: block;
      min-height: 0;
    }
    .review-list {
      margin-inline-end: calc(-1 * var(--space-1));
      padding-right: var(--space-1);
    }
    .review-workspace[data-detail] > .review-list {
      display: none;
    }
    .review-workspace:not([data-detail]) .review-pane {
      border: 0;
    }
    .review-pane {
      border-left: 0;
    }
    .review-scroll {
      padding: var(--space-4) 0 var(--space-6);
      overflow: visible;
    }
    .review-filters {
      gap: var(--space-3);
    }
    .review-filters label {
      display: grid;
      gap: 0.3rem;
      flex: 1;
    }
  }
  @media (max-width: 850px), (max-height: 700px) {
    .review-page[data-detail] .review-filters,
    .review-page[data-detail] > .active-filters {
      display: none;
    }
  }
  @media (min-width: 851px) and (max-height: 700px) {
    /* The proposal is the whole page here, so the section's heading is not drawn. It stays the page's h1 for a
       screen reader, which is why it is clipped instead of removed. */
    .review-page[data-detail] .page-heading h1 {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .review-page[data-detail] .page-heading .return-link,
    .review-page[data-detail] .refresh {
      display: none;
    }
    .review-workspace[data-detail] {
      display: block;
    }
    .review-workspace[data-detail] > .review-list {
      display: none;
    }
    .review-workspace[data-detail] > .review-pane {
      height: 100%;
      border-left: 0;
    }
    .review-scroll {
      margin-inline: calc(-1 * var(--space-1));
      padding: 0.75rem var(--space-1);
    }
  }
</style>
