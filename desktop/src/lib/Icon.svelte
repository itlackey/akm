<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  let {
    name = "file",
    size = 16,
  }: {
    /** One stroke language for navigation and actions; never font glyphs as icons. `external` is for links that leave the app. */
    name?:
      | "arrow-left"
      | "arrow-right"
      | "chevron-right"
      | "chevron-down"
      | "search"
      | "folder"
      | "file"
      | "edit"
      | "more"
      | "refresh"
      | "plus"
      | "minus"
      | "panel-right"
      | "close"
      | "check"
      | "external"
      | "sliders"
      | "link"
      | "copy"
      | "archive"
      | "compare"
      | "trash"
      | "history"
      | "alert"
      | "warning"
      | "home"
      | "library"
      | "review"
      | "activity"
      | "settings"
      | "sun"
      | "moon"
      | "monitor"
      | "terminal"
      | "code"
      | "bullets"
      | "numbers"
      | "quote"
      | "keyboard"
      | "log-out";
    size?: number;
  } = $props();
  const paths: Record<typeof name, string> = {
    "arrow-left": "m12 5-7 7 7 7M5 12h14",
    "arrow-right": "m12 5 7 7-7 7M5 12h14",
    "chevron-right": "m9 5 7 7-7 7",
    "chevron-down": "m5 9 7 7 7-7",
    search: "m16 16 5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
    folder: "M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
    file: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6M8 13h8M8 17h6",
    edit: "m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15Z",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    refresh: "M20 8a8 8 0 1 0 0 8M20 3v5h-5",
    plus: "M12 5v14M5 12h14",
    minus: "M5 12h14",
    "panel-right": "M3 5h18v14H3ZM15 5v14",
    alert: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 8v5M12 16h.01",
    warning: "m10.3 4-8 14a2 2 0 0 0 1.7 3h16a2 2 0 0 0 1.7-3l-8-14a2 2 0 0 0-3.4 0M12 9v4M12 17h.01",
    close: "m6 6 12 12M6 18 18 6",
    check: "m5 12 4 4L19 6",
    external: "M14 3h7v7M21 3 10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5",
    sliders: "M4 7h4m4 0h8M4 17h8m4 0h4M8 4v6M16 14v6",
    link: "M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7",
    copy: "M9 9h12v12H9ZM5 15H3V3h12v2",
    archive: "M3 5h18v4H3ZM5 9v10h14V9M10 13h4",
    compare: "M8 4H4v16h4M16 4h4v16h-4M12 3v18",
    trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
    history: "M3 11a9 9 0 1 1 3 8M3 4v7h7M12 7v5l3 2",
    home: "M3 11 12 4l9 7M5 10v10h5v-6h4v6h5V10",
    library: "M4 5a2 2 0 0 1 2-2h14v14H6a2 2 0 0 0-2 2Zm0 14a2 2 0 0 0 2 2h14v-4M9 7h6",
    review: "m9 11 3 3 9-10M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9",
    activity: "M3 12h4l3-8 4 16 3-8h4",
    settings: "M4 6h9m4 0h3M4 12h2m4 0h10M4 18h9m4 0h3M13 4v4M6 10v4M13 16v4",
    code: "m8 7-5 5 5 5M16 7l5 5-5 5",
    bullets: "M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01",
    numbers: "M10 6h11M10 12h11M10 18h11M4 4h1v5M3 14.5a1.5 1.5 0 1 1 2.6 1L3 19h3",
    quote: "M4 5v14M9 7h11M9 12h11M9 17h7",
    sun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0M12 2v2M12 20v2M2 12h2M20 12h2m-17.07-7.07 1.41 1.41m11.32 11.32 1.41 1.41m-14.14 0 1.41-1.41m11.32-11.32 1.41-1.41",
    moon: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z",
    monitor: "M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M12 17v4M8 21h8",
    terminal: "m5 7 5 5-5 5M12 18h7",
    keyboard: "M3 6h18v12H3ZM7 10h.01M11 10h.01M15 10h.01M18 10h.01M8 14h8",
    "log-out": "M15 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9M11 12h10m-4-4 4 4-4 4",
  };
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={name === "more" ? 3 : 1.75}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  <path d={paths[name]} />
</svg>

<style>
  svg {
    display: inline-block;
    flex: none;
    vertical-align: middle;
  }
</style>
