# Theming

Every colour, font, type size, radius, shadow, focus ring, spacing step and page dimension the UI draws is a CSS custom
property on `#akm-web` (the UI's `html` element), defined once in [`src/lib/ui/tokens.css`](../src/lib/ui/tokens.css) inside `@layer tokens`.
Styles, components, charts and maps read these properties; charts and the library maps read the computed value when
they draw, so a changed token reaches them too. `tests/style-tokens.test.mjs` fails on a colour or a size
written anywhere else.

A colour is a `light-dark(light, dark)` pair: the system scheme picks one, and the appearance menu in the top bar (System, Light, Dark)
forces either. Other tokens are the same in both schemes.

## Match your app

An app sets the tokens it wants with its own CSS on `#akm-web`, added to the UI's document:

```css
#akm-web {
  --accent: light-dark(#0a7f5a, #5fd3a6);
  --accent-hover: light-dark(#086848, #86e0bd);
  --link: light-dark(#086848, #86e0bd);
  --font: "Inter", system-ui, sans-serif;
  --radius: 4px;
  --radius-small: 4px;
}
```

Any style outside a cascade layer wins over `@layer tokens` at every width (a token that changes below a width, such as
`--control-height`, takes the given value at all widths). Give a colour as a `light-dark()` pair and leave
`color-scheme` alone, so the appearance menu keeps both schemes; a single colour is used in both.

- **A frame on the same origin** (the app and the UI behind one proxy): add a style to the frame's document when it
  loads.

  ```js
  frame.addEventListener("load", () => {
    const style = frame.contentDocument.createElement("style");
    style.textContent = css;
    frame.contentDocument.head.append(style);
  });
  ```

- **A frame on another origin**: the browser keeps the parent out of the frame's document, so the parent sends the CSS
  and the UI adds it. When the UI is ready, on every load, it posts `{ akmReady: true }` to its parent; the parent
  answers with the CSS. Only a message from the frame's parent page is used, and `frameParents` already decides who
  that can be.

  ```js
  addEventListener("message", (event) => {
    if (event.origin === "https://akm.example" && event.data?.akmReady)
      event.source.postMessage({ akmCss: css }, event.origin);
  });
  ```

- **A page or extension that controls the UI's own document** adds the style directly. AKM Desktop is never framed and
  needs none of this.

The login form is a page of its own, drawn before there is a session. It carries the same tokens and element defaults in
the page itself, so it loads nothing, and an app's own tokens do not reach it.

CSS is still CSS: a `--bg` set to an unreadable colour gets an unreadable page. Check contrast for text tokens
(`--text`, `--muted`, `--faint`, `--link`) against `--bg` and `--surface`, and keep the map and replay colours apart
(see `tests/map-palette.test.mjs` for what the defaults meet).

## The scale

Six text sizes (12, 14, 16, 18, 24, 32), three weights (400, 500, 600), seven spaces (4, 8, 12, 16, 24, 32, 48), five
radii, two control heights and three breakpoints: 48rem, 64rem and 80rem. A media query cannot read a token, so the
breakpoints are written out. `tests/style-tokens.test.mjs` fails on any other text size, weight, breakpoint, margin,
padding, gap, inset or radius.

Every page starts at the same left edge, `--page-inset` from the window. A page of tables, charts or panes may use the
width up to `--content-max`; a page of text, forms or settings stops at `--reading-max`.

## What stays literal

A value is a token when an app would change it to match its own look. These stay literal on purpose:

- 1px and 2px: hairlines, and nudges that align one element to another.
- Column and panel widths (a 236px file tree): each view's own composition.
- `50%` on dots, and the `1em` sizes of inline code and icons, which follow the text around them.
- `z-index`: the order of the UI's own layers.
- Chart geometry and the chart tooltip's 12px text: ECharts draws in pixels; its colours and font come from the tokens.
- The 3D map's point sprites are white alpha masks that take each point's token colour.

## Tokens

The defaults, from `tokens.css`. "same" means the token has one value for both schemes.

| Token | Styles | Light | Dark |
| --- | --- | --- | --- |
| `--bg` | Page background | `#f7f7fa` | `#15151a` |
| `--surface` | Cards, panels, inputs, menus | `#ffffff` | `#1c1c23` |
| `--surface-2` | Raised rows, table heads, hover fills | `#f0f0f5` | `#25252e` |
| `--surface-sunk` | Sunken wells, disabled buttons | `#e9e9f0` | `#191920` |
| `--border` | Ordinary borders and dividers | `#e2e2ea` | `#363640` |
| `--border-strong` | Input and control borders | `#81818f` | `#858594` |
| `--text` | Body text | `#23232e` | `#ececf2` |
| `--muted` | Secondary text, icons | `#5c5c6d` | `#b8b8c7` |
| `--faint` | Placeholders, least important text | `#696979` | `#aaaaba` |
| `--accent` | Primary buttons, selection, the active tab | `#6741c4` | `#b59aee` |
| `--accent-hover` | Primary button hover | `#5432a5` | `#ccb8fa` |
| `--accent-bg` | Selected and highlighted row fill | `#eeebf8` | `#332b47` |
| `--on-accent` | Text on an accent or status fill | `#ffffff` | `#20182d` |
| `--ok` | Success text and marks | `#17753a` | `#34d399` |
| `--ok-bg` | Success fill | `#e3f4e9` | `#0f2a20` |
| `--warn` | Warning text and marks | `#8a5a00` | `#fbbf24` |
| `--warn-bg` | Warning fill | `#fcf0d3` | `#2b2210` |
| `--fail` | Error text, danger buttons | `#c4202c` | `#f87171` |
| `--fail-hover` | Danger button hover | `color-mix(in srgb, var(--fail) 85%, black)` | same |
| `--fail-bg` | Error fill | `#fde6e8` | `#2d1416` |
| `--add-strong` | Diff: added word | `#a8e0bb` | `#1d6b49` |
| `--del-strong` | Diff: removed word | `#f5b3b9` | `#7f2a2f` |
| `--hunk-bg` | Diff: hunk header | `#f3efff` | `#16162b` |
| `--link` | Links, focus ring | `#5936ad` | `#c9b4f6` |
| `--s1` | Chart series 1 | `#2f64d0` | `#c4b5fd` |
| `--s2` | Chart series 2 | `#b45309` | `#fbbf24` |
| `--s3` | Chart series 3 | `#0f766e` | `#34d399` |
| `--s4` | Chart series 4 | `#be185d` | `#f472b6` |
| `--s5` | Chart series 5 | `#7c3aed` | `#60a5fa` |
| `--s6` | Chart series 6 | `#6b7280` | `#9a9aa6` |
| `--map-1` | Map: category 1 | `#cc7b01` | `#d55f00` |
| `--map-2` | Map: category 2 | `#8a7cff` | `#0174b2` |
| `--map-3` | Map: category 3 | `#059783` | `#0ddd60` |
| `--map-4` | Map: category 4 | `#8d9258` | `#f1ea3d` |
| `--map-5` | Map: category 5 | `#0245a0` | `#8b55f6` |
| `--map-6` | Map: category 6 | `#a13500` | `#b16d56` |
| `--map-7` | Map: category 7 | `#bc74c5` | `#795a69` |
| `--map-8` | Map: category 8, "Other" | `#383838` | `#a6a6a6` |
| `--map-highlight` | Map: highlighted assets | `#8c00ff` | `#cdffcd` |
| `--pulse-read` | Replay: a read | `#00000f` | `#00a5c3` |
| `--pulse-hit` | Replay: a search hit | `#e100e1` | `#f05aff` |
| `--pulse-up` | Replay: positive feedback | `#00782d` | `#e1ff69` |
| `--pulse-down` | Replay: negative feedback | `#f01e3c` | `#c60d29` |
| `--use-0` | Use colouring: never shown | `#cbcfd6` | `#3b404b` |
| `--use-1` | Use colouring, step 1 (least) | `#4588e4` | `#1c60c1` |
| `--use-2` | Use colouring, step 2 | `#1d65c9` | `#3d82e3` |
| `--use-3` | Use colouring, step 3 | `#154a93` | `#76a7eb` |
| `--use-4` | Use colouring, step 4 (most) | `#0e3161` | `#afccf4` |
| `--marker` | A reference marker on a chart, and its key | `#a16207` | `#fbbf24` |
| `--backdrop` | Behind a dialog | `rgb(0 0 0 / 0.4)` | same |
| `--target-min` | Smallest click target | `24px` | same |
| `--topbar-h` | Top bar height | `3.5rem`; `3rem` below 48rem | same |
| `--top-inset` | What the top bar covers, for sticky parts and scroll offsets | `var(--topbar-h)`; `0px` below 48rem | same |
| `--bottom-inset` | What the bar at the bottom of a phone covers | `0px`; `3.5rem` below 48rem | same |
| `--page-inset` | From the window to the left edge of every page | `var(--space-6)`; `var(--space-4)` below 48rem | same |
| `--frame-h` | Top bar, page header and page padding: a pane of a whole-window page is `calc(100dvh - var(--frame-h))` tall | `calc(var(--topbar-h) + var(--space-4) + 2 * var(--control-height) + var(--space-5))` | same |
| `--content-max` | Widest a page of tables, charts or panes grows | `100rem` | same |
| `--reading-max` | Widest a page of text, forms or settings grows | `60rem` | same |
| `--control-height` | Buttons, inputs, selects | `2.5rem`; `2.75rem` below 48rem | same |
| `--control-height-small` | Buttons and selects in tables and toolbars | `2rem` | same |
| `--space-1` | Spacing scale | `4px` | same |
| `--space-2` | Spacing scale | `8px` | same |
| `--space-3` | Spacing scale | `12px` | same |
| `--space-4` | Spacing scale | `16px` | same |
| `--space-5` | Spacing scale | `24px` | same |
| `--space-6` | Spacing scale | `32px` | same |
| `--space-7` | Spacing scale | `48px` | same |
| `--radius-xs` | Badges, chips, menu and tree rows | `4px` | same |
| `--radius-small` | Buttons, inputs, small panels | `6px` | same |
| `--radius` | Cards, panels, menus | `8px` | same |
| `--radius-large` | Dialogs | `12px` | same |
| `--radius-pill` | Counts | `999px` | same |
| `--text-xs` | Badges, table heads, the least important text | `0.75rem` | same |
| `--text-s` | Buttons, tables, field labels, notes | `0.875rem` | same |
| `--text-m` | Body text, inputs on phones | `1rem` | same |
| `--text-l` | Section headings (h2) | `1.125rem` | same |
| `--text-title` | Page titles (h1) | `1.5rem` | same |
| `--text-stat` | The one big number of a page | `2rem` | same |
| `--leading` | Line height of text | `1.5` | same |
| `--leading-tight` | Line height of headings | `1.25` | same |
| `--tracking-snug` | Letter spacing of headings | `-0.02em` | same |
| `--weight-medium` | Field labels, buttons, the names of things | `500` | same |
| `--weight-strong` | Headings and strong text | `600` | same |
| `--shadow-menu` | Menus and popovers | `0 8px 24px rgb(0 0 0 / 0.16)` | same |
| `--shadow-float` | Toasts and the unsaved-draft bar | `0 8px 28px rgb(24 24 40 / 0.12)` | same |
| `--shadow-sticky` | Edge of a sticky form footer | `0 -8px 8px -8px rgb(0 0 0 / 0.15)` | same |
| `--edge-accent` | Accent bar on a row's leading edge | `inset 3px 0 0 var(--accent)` | same |
| `--edge-ok` | Success bar on a row's leading edge | `inset 3px 0 0 var(--ok)` | same |
| `--edge-warn` | Warning bar on a row's leading edge | `inset 3px 0 0 var(--warn)` | same |
| `--edge-fail` | Error bar on a row's leading edge | `inset 3px 0 0 var(--fail)` | same |
| `--focus-ring` | Keyboard focus outline | `2px solid var(--link)` | same |
| `--focus-offset` | Gap between a control and its focus outline | `2px` | same |
| `--focus-halo` | Keyboard focus on text fields | `0 0 0 3px color-mix(in srgb, var(--link) 30%, transparent)` | same |
| `--font` | Interface font | `ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif` | same |
| `--mono` | Code, paths and IDs | `ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace` | same |
