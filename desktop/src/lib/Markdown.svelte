<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  import { appHref } from "./client";
  import { markdown } from "./ui/markdown.js";
  let {
    content = "",
    omitHeading = "",
    links = {},
    brokenLinks = [],
    ref = "",
    bundle = "",
    headings = [],
    bodyStart,
    returnTo = "",
  }: {
    content?: string;
    // Reuse AKM's title suppression only when the body opens with the displayed title.
    omitHeading?: string;
    links?: Record<string, string>;
    /** The relative links in the text that have no file. */
    brokenLinks?: string[];
    ref?: string;
    bundle?: string;
    headings?: Array<{ line: number; slug: string; text?: string }>;
    /** Where the body starts in `content`, as akm reports it. */
    bodyStart: number;
    /** Where the asset a link opens leads back to. */
    returnTo?: string;
  } = $props();
  const source = $derived({
    body: content.slice(bodyStart).replace(/\r\n?/g, "\n"),
    startLine: content.slice(0, bodyStart).split(/\r\n?|\n/).length,
  });
  const skipTitle = $derived(
    source.body.match(/^#[ \t]+([^\n]+)(?:\n|$)/)?.[1]?.trim() === omitHeading ? omitHeading : undefined,
  );
  const rendered = $derived(
    markdown(source.body, {
      ref,
      bundle,
      links,
      brokenLinks,
      headings,
      startLine: source.startLine,
      skipTitle,
      href: (path: string) => appHref(returnTo ? `${path}&returnTo=${encodeURIComponent(returnTo)}` : path),
    }),
  );
</script>

<div class="markdown">{@html rendered.text}</div>

<style>
  .markdown :global(.broken-link small) {
    color: var(--muted);
  }
</style>
