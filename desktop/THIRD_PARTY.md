# Third-party notices

`src/lib/ui/echarts.js` is the vendored Apache ECharts renderer (Apache 2.0 / BSD); its notices are embedded in the
file. It is the ECharts 6.1.0 bar, line and scatter subset with the SVG renderer, bundled once from the npm package
and checked in; to update it, bundle those parts again and keep the notices. The npm dependency graph retains each dependency's original license in `node_modules`.

## Markdown editor

The document editor is bundled into the web app from these npm packages, unmodified:

- [aragonite](https://github.com/voithos-labs/aragonite) and its admonitions, details, footnotes, highlight, mermaid and
  slash-commands plugins (`@voithos-labs/aragonite*`, MPL-2.0). The source of each version is in that repository and in
  the npm package. The notices for what aragonite includes, among them commonmark.js (BSD-2-Clause), mdurl (MIT) and
  Lucide (ISC), are in its
  [THIRD-PARTY-NOTICES.md](https://github.com/voithos-labs/aragonite/blob/main/THIRD-PARTY-NOTICES.md).
- [highlight.js](https://github.com/highlightjs/highlight.js) (BSD-3-Clause)
- [Mermaid](https://github.com/mermaid-js/mermaid) (MIT)

## Agent marks

The Claude Code and OpenCode marks in `src/lib/ui/AgentMark.svelte` are paths copied unchanged from
[Simple Icons](https://github.com/simple-icons/simple-icons) 16.41.0 (CC0-1.0). The marks are trademarks of their owners
and only name the program a row is about. Simple Icons has no mark for Codex, so Codex and any other agent show Desktop's
own terminal icon.

## fhold menu integration

`electron/menu-install.mjs` and its unit tests adapt the per-user AppImage menu
installation pattern from `fwdslsh/fhold`, `packages/electron/src/admin-desktop.ts`
and its tests, reviewed at `907ceb9427c1d1b5414870abf8d1b5132bc5facf`.
It uses Desktop's existing authenticated server/main-process bridge, not fhold's
instance management or IPC framework. The original MIT notice follows:

MIT License

Copyright (c) 2026 fwdslsh

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
