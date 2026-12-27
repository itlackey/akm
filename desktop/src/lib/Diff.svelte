<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { diffSection } from "./ui/diff-view.js";
  import { mount } from "./ui/lib.js";
  // Preserve AKM's reviewed diff algorithm, escaped markup and keyboard-operable controls.
  let {
    before = "",
    after = "",
    beforeLabel = "Current",
    afterLabel = "Suggested",
    unified = "",
    truncated = false,
    redacted = false,
    comparing = false,
  }: {
    before?: string | null;
    after?: string | null;
    beforeLabel?: string;
    afterLabel?: string;
    unified?: string;
    truncated?: boolean;
    redacted?: boolean;
    comparing?: boolean;
  } = $props();

  function render(
    node: HTMLElement,
    value: { before: string | null; after: string | null; unified: string; truncated: boolean; redacted: boolean },
  ) {
    function draw(next: typeof value) {
      const section = diffSection(next, comparing ? { before: beforeLabel, after: afterLabel } : undefined);
      mount(node, section.markup);
      section.wire?.(node);
    }
    draw(value);
    return { update: draw };
  }
</script>

<section class="change-preview" aria-label={`${beforeLabel} compared with ${afterLabel}`}>
  {#if beforeLabel !== "Current" || afterLabel !== "Suggested"}<p class="muted small">
      {comparing ? "First asset" : "Current"}: {beforeLabel}<br />{comparing ? "Second asset" : "Suggested"}: {afterLabel}
    </p>{/if}
  {#if redacted}<p class="notice notice-warn">Sensitive values are hidden.</p>{/if}
  <div use:render={{ before, after, unified, truncated, redacted }}></div>
</section>
