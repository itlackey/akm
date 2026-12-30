# Theming

Every colour, font, type size, radius, shadow, focus ring, spacing step and page dimension the UI draws is a CSS custom
property on `#akm-web` (the UI's `html` element), defined once in [`src/lib/ui/tokens.css`](../src/lib/ui/tokens.css) inside `@layer tokens`.
Styles, components, charts and maps read these properties; the library maps read the computed value when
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
  --font: "Atkinson Hyperlegible", system-ui, sans-serif;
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

Six text sizes (12, 14, 16, 18, 22, 32), three weights (400, 500, 600), seven spaces (4, 8, 12, 16, 24, 32, 48), five
radii, two control heights and three breakpoints: 48rem, 64rem and 80rem. A media query cannot read a token, so the
breakpoints are written out. `tests/style-tokens.test.mjs` fails on any other text size, weight, breakpoint, margin,
padding, gap, inset or radius.

The sections stand in a column at the window's edge, `--sidebar` wide: names beside icons, the names under them in a
window narrower than 64rem, and a bar at the bottom of a phone. A page fills the rest, `--page-inset` from its edges. Tables,
lists and panes use all of it. An item that was opened from a list has the list beside it (`ui/Beside.svelte`). A form and a
page of facts stop at `--form-max` and a document's lines at `--text-max`.

A page lays itself out by the room it has, and not by the window: `main` is the container `page`, so
`@container page (width >= 60rem)` is true wherever two columns fit.

## What stays literal

A value is a token when an app would change it to match its own look. These stay literal on purpose:

- 1px and 2px: hairlines, and nudges that align one element to another.
- Column and panel widths (a 236px file tree): each view's own composition.
- `50%` on dots, and the `1em` sizes of inline code and icons, which follow the text around them.
- `z-index`: the order of the UI's own layers.
- The 3D map's point sprites are white alpha masks that take each point's token colour.

## Tokens

The defaults, from `tokens.css`. "same" means the token has one value for both schemes.

| Token | Styles | Light | Dark |
| --- | --- | --- | --- |
| `--bg` | Page background | `#ffffff` | `#171717` |
| `--surface` | Cards, panels, inputs, menus | `#ffffff` | `#1f1f1f` |
| `--surface-2` | Raised rows, table heads, hover fills | `#f3f3f1` | `#292928` |
| `--border` | Ordinary borders and dividers | `#e3e3df` | `#373735` |
| `--border-strong` | Input and control borders | `#92928c` | `#7c7c76` |
| `--text` | Body text | `#1c1c1a` | `#ededea` |
| `--muted` | Secondary text, icons | `#5c5c57` | `#b3b3ad` |
| `--faint` | Placeholders, least important text | `#686863` | `#a6a6a0` |
| `--accent` | Primary buttons, selection, the active tab | `#0b5cb5` | `#8cbcf8` |
| `--accent-hover` | Primary button hover | `#084a93` | `#abcefa` |
| `--accent-bg` | Selected and highlighted row fill | `#e6effa` | `#21344b` |
| `--on-accent` | Text on an accent or status fill | `#ffffff` | `#10233a` |
| `--ok` | Success text and marks | `#17753a` | `#34d399` |
| `--ok-bg` | Success fill | `#e3f4e9` | `#0f2a20` |
| `--warn` | Warning text and marks | `#8a5a00` | `#fbbf24` |
| `--warn-bg` | Warning fill | `#fcf0d3` | `#2b2210` |
| `--fail` | Error text, danger buttons | `#c4202c` | `#f87171` |
| `--fail-hover` | Danger button hover | `color-mix(in srgb, var(--fail) 85%, black)` | same |
| `--fail-bg` | Error fill | `#fde6e8` | `#2d1416` |
| `--add-strong` | Diff: added word | `#a8e0bb` | `#1d6b49` |
| `--del-strong` | Diff: removed word | `#f5b3b9` | `#7f2a2f` |
| `--hunk-bg` | Diff: hunk header | `#eef3f9` | `#1c2733` |
| `--link` | Links, focus ring | `#0b5cb5` | `#8cbcf8` |
| `--s1` | The columns of a chart | `#2f64d0` | `#7eaef0` |
| `--s4` | An Important callout in the editor | `#be185d` | `#f472b6` |
| `--map-1` | Map: category 1 | `#cc7b01` | `#ffae02` |
| `--map-2` | Map: category 2 | `#8a7cff` | `#8044f5` |
| `--map-3` | Map: category 3 | `#059783` | `#3fcca8` |
| `--map-4` | Map: category 4 | `#8d9258` | `#818456` |
| `--map-5` | Map: category 5 | `#0245a0` | `#4970ce` |
| `--map-6` | Map: category 6 | `#a13500` | `#ce6416` |
| `--map-7` | Map: category 7 | `#bc74c5` | `#94548a` |
| `--map-8` | Map: category 8, "Other" | `#383838` | `#f8f8ff` |
| `--map-highlight` | Map: highlighted assets | `#8c00ff` | `#dfacfe` |
| `--event-read` | Replay: a read | `#2371cc` | `#4ba0fd` |
| `--event-search` | Replay: a search, and an asset it returned | `#99398b` | `#c86bb9` |
| `--event-miss` | Replay: a search with no results | `#560040` | `#ffd9fc` |
| `--event-curate` | Replay: a curate | `#433925` | `#bca508` |
| `--event-helpful` | Replay: marked Helpful | `#01751e` | `#8fdf92` |
| `--event-not-right` | Replay: marked Not right | `#ef303b` | `#e62142` |
| `--event-other` | Replay: any other event | `#696969` | `#9c9c9c` |
| `--use-0` | Use colouring: not read | `#cbcfd6` | `#3b404b` |
| `--use-1` | Use colouring: read earlier | `#4588e4` | `#2064c6` |
| `--use-2` | Use colouring: read lately | `#0e3161` | `#afccf4` |
| `--backdrop` | Behind a dialog | `rgb(0 0 0 / 0.4)` | same |
| `--target-min` | Smallest click target | `24px` | same |
| `--sidebar` | Width of the column of sections; the pages start after it | `13rem`; `5rem` at 80rem and below; `0px` below 48rem | same |
| `--topbar-h` | Height of the bar at the top of a phone | `0px`; `3rem` below 48rem | same |
| `--tabs-h` | A section's bar: its tabs or its title, and its buttons | `3rem` | same |
| `--top-inset` | What stays over the top of the page, for sticky parts and scroll offsets | `0px` | same |
| `--bottom-inset` | What the bar at the bottom of a phone covers | `0px`; `3.5rem` below 48rem | same |
| `--page-inset` | From the window to the left edge of every page | `var(--space-6)`; `var(--space-5)` at 80rem and below; `var(--space-4)` below 48rem | same |
| `--frame-h` | What stands above a view: bar, tabs and page padding. A pane of a whole-window page is `calc(100dvh - var(--frame-h))` tall | `calc(var(--topbar-h) + var(--tabs-h) + var(--space-5))` | same |
| `--form-max` | Widest a form or a page of facts grows | `45rem` | same |
| `--text-max` | Widest the lines of a document grow | `38rem` | same |
| `--control-height` | Buttons, inputs, selects | `2.5rem`; `2.75rem` below 48rem | same |
| `--control-height-small` | Buttons and selects in tables and toolbars | `2rem`; `2.75rem` below 48rem | same |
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
| `--text-title` | Page titles (h1) | `1.375rem` | same |
| `--text-stat` | The one big number of a page | `2rem` | same |
| `--leading` | Line height of the interface | `1.5` | same |
| `--leading-text` | Line height of a document | `1.65` | same |
| `--leading-tight` | Line height of headings | `1.3` | same |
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
| `--font` | Interface font | `"Inter Variable", system-ui, sans-serif` | same |
| `--mono` | Code, paths and IDs | `"JetBrains Mono Variable", ui-monospace, monospace` | same |
