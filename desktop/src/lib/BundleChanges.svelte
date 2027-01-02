<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<!-- The one button for what a bundle in Git waits for: Commit while files changed, then Push while commits are only here. -->
<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { afterNavigate } from "$app/navigation";
  import type { Answer } from "./answers.svelte";
  import CommitDialog from "./CommitDialog.svelte";
  import { plural } from "./format";
  import type { Uncommitted } from "./library-files-model";
  import { explain } from "./messages";
  import PushFailed from "./PushFailed.svelte";
  import { pushCommits } from "./push";
  import { filesChanged } from "./state/library.svelte";
  import { showToast } from "./state/toasts.svelte";
  let {
    git,
    onDone,
  }: {
    /** akm's own list of what a commit would take, and of what waits for origin. */
    git: Answer<Uncommitted>;
    /** Something was committed or pushed. The button may be about to go, and the focus with it. */
    onDone: () => void;
  } = $props();
  const id = $props.id();
  let listing = $state(false),
    committing = $state.raw<Uncommitted | null>(null),
    pushing = $state(false),
    unsent = $state.raw<{ bundle: string; error: unknown } | null>(null);
  let gone = false;
  const known = $derived(git.current);
  const files = $derived(known?.uncommitted);
  /** What origin does not have yet: commits, or the whole branch. */
  const waiting = $derived.by(() => {
    if (!known?.publishes || !known.lastCommit) return "";
    if (known.ahead) return plural(known.ahead, "commit");
    return known.branch && !known.upstream ? `branch ${known.branch}` : "";
  });

  // What was asked for on the page before closes.
  afterNavigate(() => {
    committing = unsent = null;
  });
  onDestroy(() => (gone = true));

  /** Nothing commits before the person has seen what would be, so the list is read as the dialog opens. */
  async function askToCommit() {
    if (listing) return;
    listing = true;
    const asked = git;
    await asked.refresh();
    listing = false;
    if (asked !== git) return;
    if (git.error) showToast({ kind: "error", title: "Git could not be read", detail: explain(git.error).message });
    else if (files) committing = known!;
    else if (files === 0) showToast({ kind: "info", title: "Nothing to commit" });
  }
  async function push() {
    if (pushing || !known) return;
    const asked = known.name;
    pushing = true;
    try {
      await pushCommits(asked);
      await done();
    } catch (error) {
      if (gone) showToast({ kind: "error", title: "Committed, not pushed", detail: explain(error).message });
      else unsent = { bundle: asked, error };
    } finally {
      pushing = false;
    }
  }
  async function done() {
    committing = unsent = null;
    // A push can bring files that someone else committed.
    void filesChanged(known?.name);
    // Nothing behind an open dialog takes the focus.
    await tick();
    onDone();
  }
</script>

{#if known && !known.error}
  {#if files}<button
      type="button"
      class="btn-secondary"
      aria-disabled={listing ? "true" : undefined}
      aria-busy={listing || undefined}
      aria-label={`Commit ${plural(files, "file")}…`}
      onclick={askToCommit}
    >
      <span>Commit<span class="if-room">&nbsp;{plural(files, "file")}</span>…</span>
    </button>{:else if files !== 0}<span class="muted" {id}>akm could not list the files to commit.</span><button
      type="button"
      class="btn-secondary"
      aria-disabled="true"
      aria-describedby={id}
    >
      Commit…
    </button>{:else if waiting}<button
      type="button"
      class="btn-secondary"
      aria-disabled={pushing ? "true" : undefined}
      aria-busy={pushing || undefined}
      aria-label={`Push ${waiting}`}
      onclick={push}
    >
      <span>Push<span class="if-room">&nbsp;{waiting}</span></span>
    </button>{/if}
{/if}
{#if committing}<CommitDialog changes={committing} onDone={done} onCancel={() => (committing = null)} />{/if}
{#if unsent}<PushFailed {...unsent} onDone={done} onCancel={() => ((unsent = null), void git.refresh())} />{/if}

<style>
  /* The name of the button has the count in any case. */
  @container (width < 36rem) {
    .if-room {
      display: none;
    }
  }
  @media (width < 48rem) {
    .if-room {
      display: none;
    }
  }
</style>
