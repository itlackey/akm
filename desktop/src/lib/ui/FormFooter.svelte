<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // The save bar of a form. A form that adds something always has it; one that is a saved thing's own page, once it changed.
  import { plural } from "../format";

  let {
    save,
    changes,
    problems = 0,
    busy,
    cancelHref,
    cancelled,
    discard,
  }: {
    /** The button that saves: "Save connection". */
    save: string;
    changes: number;
    /** Fields to put right, once Save was pressed. */
    problems?: number;
    busy: boolean;
    /** Where Cancel leads: the form adds something. */
    cancelHref?: string | undefined;
    /** Cancel was pressed, in a form whose text is kept when its page is left. */
    cancelled?: () => void;
    /** Puts back what is saved. */
    discard?: () => void;
  } = $props();
</script>

{#if cancelHref || changes || busy}<div class="settings-footer sticky-footer" data-bottom-bar>
    {#if problems}<p class="field-error" role="alert">Fix {plural(problems, "problem")} before saving.</p>
    {:else if !cancelHref}<span class="muted sr-only-phone" role="status">
        {plural(changes, "unsaved change")}
      </span>{/if}
    <div class="btn-row">
      {#if cancelHref}<a class="btn btn-secondary" href={cancelHref} onclick={cancelled}>Cancel</a>
      {:else}<button type="button" class="btn-secondary" disabled={busy} onclick={discard}>
          Discard changes
        </button>{/if}<button type="submit" disabled={busy}>
        {#if busy}<span class="spinner" aria-hidden="true"></span> Saving…{:else}{save}{/if}
      </button>
    </div>
  </div>{/if}
