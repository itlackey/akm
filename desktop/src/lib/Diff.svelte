<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { MediaQuery } from "svelte/reactivity";
  import { plural } from "./format";
  import { diffSection } from "./ui/diff-view.js";
  import { mount } from "./ui/lib.js";
  import Segmented from "./ui/Segmented.svelte";

  let {
    before = "",
    after = "",
    beforeLabel = "Current",
    afterLabel = "Suggested",
    unified = "",
    truncated = false,
    redacted = false,
    prose = false,
    layout = $bindable("inline"),
  }: {
    before?: string | null;
    after?: string | null;
    beforeLabel?: string;
    afterLabel?: string;
    unified?: string;
    truncated?: boolean;
    redacted?: boolean;
    /** Text for reading, not code. */
    prose?: boolean;
    layout?: "inline" | "side";
  } = $props();

  // Two columns of text need the width; on a phone a diff is always inline.
  const narrow = new MediaQuery("width < 48rem");
  // The unchanged runs opened in this diff stay open when its layout changes.
  const versions = $derived({ before, after });
  const expanded = $derived(versions && new Set<number>());
  const section = $derived(
    diffSection(
      { ...versions, unified, truncated, redacted },
      { before: beforeLabel, after: afterLabel },
      narrow.current ? "inline" : layout,
      expanded,
      prose,
    ),
  );
  // Red and green say what was and what will be; two versions with names of their own need them.
  const usual: Record<string, string> = { Current: "Suggested", Before: "After" };
  const names = $derived(usual[beforeLabel] === afterLabel ? "" : `, from ${beforeLabel} to ${afterLabel}`);
  const counts = $derived(
    [
      section.added ? `${plural(section.added, "line")} added` : "",
      section.removed ? `${section.added ? section.removed : plural(section.removed, "line")} removed` : "",
    ]
      .filter(Boolean)
      .join(", "),
  );

  function render(node: HTMLElement) {
    mount(node, section.markup);
    section.wire?.(node);
  }
</script>

<section class={["change-preview", { prose }]} aria-label={`${beforeLabel} compared with ${afterLabel}`}>
  {#if redacted}<p class="notice notice-warn">Sensitive values are hidden.</p>{/if}
  {#if counts}<div class="diff-bar">
      <span class="muted">
        {counts}{section.compared ? names : ""}
      </span>{#if section.compared && !narrow.current}<Segmented
          label="Diff layout"
          options={[
            { value: "inline", label: "Inline" },
            { value: "side", label: "Side by side" },
          ]}
          bind:value={layout}
        />{/if}
    </div>{/if}
  <div {@attach render}></div>
</section>
